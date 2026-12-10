// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Outbound hosted connector for headless Blender on this machine. It registers
// a fixed catalog (toolset UEFNMCP.Blender) on the same hosted relay queue the
// editor connector uses, under its own machine id, so a UEFN or Unreal
// connector on the same PC keeps running beside it.
//
// There is no "run this Python" tool. A hosted caller can only start one of the
// bundled skills/blender-to-uefn scripts, or a script the machine owner placed
// in UEFN_BLENDER_SCRIPT_DIR. Inputs must sit inside an allowed root and outputs
// go to a per-call job folder. Each job is one background Blender process with
// factory settings, auto-run scripts off, and a private profile and temp folder.
import { readdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TIMEOUT_S, INPUT, createJobRelay, findExecutable, int, jobFolders, listOutputs, name, obj, refuse, runProcess, str, newestFirst,
} from './headless-job-relay.js';

export { runProcess };
export const BLENDER_TOOLSET = 'UEFNMCP.Blender';
const SCRIPTS = fileURLToPath(new URL('../skills/blender-to-uefn/scripts/', import.meta.url));
const DATA = fileURLToPath(new URL('../skills/blender-to-uefn/data/', import.meta.url));
const MAX_REPORT = 256 * 1024;

/** Fixed tools. `build` turns validated arguments into the Blender command line. */
const TOOLS = [
  { tool: 'blender_info', inputSchema: { type: 'object', additionalProperties: false, properties: {} } },
  { tool: 'export_static_fbx', script: 'export_uefn_fbx.py', open: 'blend',
    inputSchema: obj({ blend: str(`Source .blend. ${INPUT}`), collection: name('Only export assets in this collection.'), mirror_y: { type: 'boolean' }, auto_ucx: { type: 'boolean' }, max_tris: int('Triangle budget per asset.', 1, 5000000), strict: { type: 'boolean', description: 'Fail the job when the export report has an ERROR.' } }, ['blend']),
    build: (a, c) => ['--out', c.out, ...(a.collection ? ['--collection', a.collection] : []), ...(a.mirror_y ? ['--mirror-y'] : []), ...(a.auto_ucx ? ['--auto-ucx'] : []), ...(a.max_tris ? ['--max-tris', String(a.max_tris)] : []), ...(a.strict ? ['--strict'] : [])],
    report: 'export_report.json' },
  { tool: 'export_character', script: 'export_character.py',
    inputSchema: obj({ blend: str(`Source .blend. ${INPUT}`), rig: name('Armature object name.'), parts: { type: 'array', minItems: 1, maxItems: 64, items: name('Mesh bound to the rig.') }, action: name('Action bound to this armature. Give parts or action, not both.') }, ['blend', 'rig']),
    build: (a, c) => {
      if (Boolean(a.parts) === Boolean(a.action)) throw refuse('give_parts_or_action');
      return ['--blend', c.input(a.blend, ['.blend']), '--rig', a.rig, ...(a.parts ? ['--parts', ...a.parts] : ['--action', a.action]), '--out', c.out];
    } },
  { tool: 'inspect_fbx', script: 'inspect_fbx.py',
    inputSchema: obj({ files: { type: 'array', minItems: 1, maxItems: 32, items: str(`FBX file. ${INPUT}`) } }, ['files']),
    build: (a, c) => [...a.files.map(f => c.input(f, ['.fbx'])), '--json', join(c.out, 'inspect_fbx.json')], report: 'inspect_fbx.json' },
  { tool: 'inspect_character', script: 'inspect_character.py',
    inputSchema: obj({ fbx: str(`Character FBX. ${INPUT}`), face_map: str(`CSV with source_curve and target_morph columns, or "arkit" for the bundled ARKit table. ${INPUT}`), face_mesh: name('Exact mesh to check against the mapping.') }, ['fbx']),
    build: (a, c) => [c.input(a.fbx, ['.fbx']), '--json', join(c.out, 'inspect_character.json'), ...(a.face_map ? ['--face-map', a.face_map === 'arkit' ? join(DATA, 'arkit-map.csv') : c.input(a.face_map, ['.csv'])] : []), ...(a.face_mesh ? ['--face-mesh', a.face_mesh] : [])],
    report: 'inspect_character.json' },
  { tool: 'check_logo_uv', script: 'check_logo_uv.py',
    inputSchema: obj({ template: str(`Template .blend or .fbx. ${INPUT}`), template_object: name('Template mesh name.'), candidate: str(`Candidate .blend or .fbx. ${INPUT}`), candidate_object: name('Candidate mesh name.'), uv: name('UV layer. Default LogoUV.'), point_ids: name('Point id attribute.'), patch: name('Patch attribute.'), tolerance: { type: 'number', minimum: 0, maximum: 1 } }, ['template', 'template_object', 'candidate', 'candidate_object']),
    build: (a, c) => ['--template', c.input(a.template, ['.blend', '.fbx']), '--template-object', a.template_object, '--candidate', c.input(a.candidate, ['.blend', '.fbx']), '--candidate-object', a.candidate_object, ...(a.uv ? ['--uv', a.uv] : []), ...(a.point_ids ? ['--point-ids', a.point_ids] : []), ...(a.patch ? ['--patch', a.patch] : []), ...(a.tolerance !== undefined ? ['--tolerance', String(a.tolerance)] : [])] },
  { tool: 'export_parts', script: 'export_parts.py',
    inputSchema: obj({
      blend: str(`Source .blend. ${INPUT}`),
      parts: { type: 'array', minItems: 1, maxItems: 128, description: 'One FBX per part. Each source object must have an identity transform.', items: { type: 'object', additionalProperties: false, required: ['name', 'slots'], properties: {
        name: name('Mesh object to export. The FBX, its Model and its Geometry get this name.'),
        slots: { type: 'array', minItems: 1, maxItems: 32, items: name('Material slot name.'), description: 'Material slot names in order. Face material indices are kept.' },
        ucx_objects: { type: 'array', maxItems: 64, items: name('Collision hull object.'), description: 'Default: every object named UCX_<name>_*.' } } } },
    }, ['blend', 'parts']),
    build: (a, c) => { const file = join(c.out, 'PARTS.json'); writeFileSync(file, JSON.stringify({ parts: a.parts }, null, 2)); return ['--blend', c.input(a.blend, ['.blend']), '--parts', file, '--out', c.out]; },
    report: 'EXPORTS.json' },
  { tool: 'verify_exports', script: 'verify_exports.py',
    inputSchema: obj({
      exports: str(`EXPORTS.json from export_parts, for example jobs/<call id>/out/EXPORTS.json. ${INPUT}`),
      tolerance: { type: 'number', minimum: 0, maximum: 10, description: 'Bounds tolerance in the .blend units. Default 0.001.' },
      uv_channels: int('Require exactly this many UV channels. Off unless set.', 0, 8),
      onehot_mask: { type: 'boolean', description: 'Require a one-hot RGB colour mask with alpha 0. Off unless set; for kits that use mask materials.' },
    }, ['exports']),
    build: (a, c) => ['--exports', c.input(a.exports, ['.json']), '--json', join(c.out, 'FBX_ROUNDTRIP.json'), ...(a.tolerance !== undefined ? ['--tolerance', String(a.tolerance)] : []), ...(a.uv_channels !== undefined ? ['--uv-channels', String(a.uv_channels)] : []), ...(a.onehot_mask ? ['--onehot-mask'] : [])],
    report: 'FBX_ROUNDTRIP.json' },
  { tool: 'audit_fbx_names', script: 'audit_fbx_names.py',
    inputSchema: obj({ files: { type: 'array', minItems: 1, maxItems: 64, items: str(`FBX file. ${INPUT}`) } }, ['files']),
    build: (a, c) => ['--json', join(c.out, 'fbx_names.json'), ...a.files.map(f => c.input(f, ['.fbx']))], report: 'fbx_names.json' },
  { tool: 'render_preview', script: 'render_preview.py',
    inputSchema: obj({ model: str(`Source .blend or .fbx. ${INPUT}`), collection: name('Limit meshes to this collection and its children.'), title: name('Sheet heading.'), size: int('Square view size in pixels.', 64, 2048), video: { type: 'boolean', description: 'Also write a turntable MP4 (needs ffmpeg on the machine).' }, fps: int('Video frames per second.', 1, 60), seconds: int('Video length.', 1, 30), frame: int('Source pose frame.', -1000000, 1000000) }, ['model']),
    build: (a, c) => [c.input(a.model, ['.blend', '.fbx']), '--sheet', join(c.out, 'preview.png'), ...(a.video ? ['--video', join(c.out, 'preview.mp4')] : []), ...(a.collection ? ['--collection', a.collection] : []), ...(a.title ? ['--title', a.title] : []), ...(a.size ? ['--size', String(a.size)] : []), ...(a.fps ? ['--fps', String(a.fps)] : []), ...(a.seconds ? ['--seconds', String(a.seconds)] : []), ...(a.frame !== undefined ? ['--frame', String(a.frame)] : [])] },
];

/**
 * Where Blender installs itself when it is not on PATH. The Windows installer
 * does not add it to PATH, so this is the normal case there. On Linux it covers
 * packages, snap, unpacked tarballs and flatpak; on macOS the app bundle.
 */
export function blenderInstallCandidates(env = process.env, platform = process.platform, list = dir => { try { return readdirSync(dir); } catch { return []; } }) {
  if (platform === 'darwin') return ['/Applications/Blender.app/Contents/MacOS/Blender', ...(env.HOME ? [posix.join(env.HOME, 'Applications', 'Blender.app', 'Contents', 'MacOS', 'Blender')] : [])];
  if (platform !== 'win32') {
    // Linux: a service or scheduled job often runs with a short PATH, so look where Blender is usually put.
    // Tarball folders (blender-5.1.2-linux-x64) under /opt or the home folder come newest first.
    const home = env.HOME || '';
    const unpacked = base => newestFirst(list(base).filter(entry => /^blender/i.test(entry))).map(folder => posix.join(base, folder, 'blender'));
    return [
      '/usr/local/bin/blender', '/usr/bin/blender', '/snap/bin/blender',
      ...unpacked('/opt'),
      ...(home ? [posix.join(home, '.local', 'bin', 'blender'), ...unpacked(home), ...unpacked(posix.join(home, 'Applications'))] : []),
      // Flatpak launchers last: the sandbox must be able to read the work folder.
      '/var/lib/flatpak/exports/bin/org.blender.Blender',
      ...(home ? [posix.join(home, '.local', 'share', 'flatpak', 'exports', 'bin', 'org.blender.Blender')] : []),
    ];
  }
  const found = [];
  for (const base of [env.ProgramFiles, env.ProgramW6432, 'C:\\Program Files'].filter((v, i, all) => v && all.indexOf(v) === i)) {
    const root = win32.join(base, 'Blender Foundation');
    for (const folder of newestFirst(list(root).filter(entry => /^Blender\b/i.test(entry)))) found.push(win32.join(root, folder, 'blender.exe'));
  }
  for (const base of [env['ProgramFiles(x86)'], 'C:\\Program Files (x86)'].filter((v, i, all) => v && all.indexOf(v) === i)) found.push(win32.join(base, 'Steam', 'steamapps', 'common', 'Blender', 'blender.exe'));
  return found;
}

/** Blender executable: argument, UEFN_BLENDER_PATH, BLENDER_PATH, PATH, then the usual install folders. */
export function findBlender(explicit, env = process.env, platform = process.platform) {
  return findExecutable({ explicit, env, platform, envNames: ['UEFN_BLENDER_PATH', 'BLENDER_PATH'], pathNames: platform === 'win32' ? ['blender.exe'] : ['blender'], fallbacks: blenderInstallCandidates(env, platform), missing: 'blender' });
}

async function detect(args, env, deps) {
  const path = (deps.findBlender || findBlender)(args.blender_path, env);
  const run = await (deps.runProcess || runProcess)(path, ['--version'], { timeoutMs: 60000, spawn: deps.spawn });
  const version = /Blender\s+(\d+\.\d+(?:\.\d+)?)/.exec(run.tail || '')?.[1];
  if (run.exit !== 0 || !version) throw new Error('blender_version_check_failed');
  return { path, version };
}

export function blenderCatalog(scripts = []) {
  const catalog = TOOLS.map(({ tool, inputSchema }) => ({ toolset: BLENDER_TOOLSET, tool, inputSchema }));
  if (scripts.length) catalog.push({ toolset: BLENDER_TOOLSET, tool: 'run_owner_script', inputSchema: obj({
    script: { type: 'string', enum: scripts, description: 'A script the machine owner placed in the opt-in script folder.' },
    blend: str(`Optional .blend to open first. ${INPUT}`),
    args: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 1024 }, description: 'Passed to the script after "--". The token {out} becomes the job output folder and {in:PATH} an allowed input path.' },
  }, ['script']) });
  return catalog;
}

async function runTool(r, command, parsed, deps) {
  if (command.tool === 'blender_info') return { blender_version: r.tool.version, tools: r.catalog.map(t => t.tool), owner_scripts: r.ownerScripts, allowed_roots: r.roots.length, note: 'Inputs must be inside an allowed root. Outputs stay in the job folder on this machine; paths in results are relative to the work folder.' };
  const spec = TOOLS.find(t => t.tool === command.tool);
  if (!spec && !(command.tool === 'run_owner_script' && r.ownerScripts.includes(parsed.script))) throw refuse('unsupported_blender_tool');
  const job = await jobFolders(r, command.call_id, ['tmp', 'profile']);
  const context = { out: job.out, input: r.input };
  let script, open, args;
  if (spec) { script = join(SCRIPTS, spec.script); open = spec.open ? r.input(parsed[spec.open], ['.blend']) : undefined; args = spec.build(parsed, context); }
  else {
    script = join(r.scriptDir, parsed.script); open = parsed.blend ? r.input(parsed.blend, ['.blend']) : undefined;
    args = (parsed.args || []).map(arg => arg === '{out}' ? job.out : arg.startsWith('{in:') && arg.endsWith('}') ? r.input(arg.slice(4, -1)) : arg);
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BLENDER_USER_')));
  Object.assign(env, { BLENDER_USER_RESOURCES: join(job.dir, 'profile'), TMP: join(job.dir, 'tmp'), TEMP: join(job.dir, 'tmp'), TMPDIR: join(job.dir, 'tmp') });
  const argv = ['-b', '--factory-startup', '--disable-autoexec', ...(open ? [open] : []), '--python-exit-code', '17', '--python', script, '--', ...args];
  const started = Date.now();
  const run = await (deps.runProcess || runProcess)(r.tool.path, argv, { cwd: job.dir, env, timeoutMs: (parsed.timeout_s || DEFAULT_TIMEOUT_S) * 1000, spawn: deps.spawn });
  const outputs = await listOutputs(job.out);
  // The report is read even when a strict run exits non-zero: single assets can have succeeded.
  let report;
  const reportFile = spec?.report && outputs.find(o => o.name === spec.report);
  if (reportFile && reportFile.bytes <= MAX_REPORT) try { report = JSON.parse(await readFile(join(job.out, spec.report), 'utf8')); } catch { /* the file list still names it */ }
  const ok = run.exit === 0 && !run.timed_out;
  return { isError: !ok, tool: command.tool, exit: run.exit, ...(run.timed_out ? { timed_out: true } : {}), ...(run.launch_error ? { launch_error: run.launch_error } : {}),
    seconds: Math.round((Date.now() - started) / 100) / 10, blender_version: r.tool.version, job_folder: job.rel, output_folder: job.relOut, outputs,
    ...(report !== undefined ? { report } : {}), log_tail: run.tail, proof: 'Process exit and files on the Blender machine. Not an import or validation result in an editor.' };
}

const relay = createJobRelay({
  engine: 'blender', toolset: BLENDER_TOOLSET, machineSuffix: 'blender', machineEnv: 'UEFN_HOSTED_BLENDER_MACHINE_ID', envPrefix: 'UEFN_BLENDER',
  detect, catalog: r => blenderCatalog(r.ownerScripts), runTool, summary: r => ({ blender_version: r.tool.version }),
  privatePaths: () => [[SCRIPTS, '<bundled-scripts>/'], [DATA, '<bundled-data>/']],
});
export const startBlenderRelay = relay.start;
export const blenderRelayStatus = relay.status;
export const stopBlenderRelay = relay.stop;

/** Opt-in: UEFN_HOSTED_BLENDER_RELAY=1 plus a project id starts the connector with the stdio process. */
export async function autoStartBlenderRelay(env = process.env) {
  if (env.UEFN_HOSTED_BLENDER_RELAY !== '1') return { state: 'disabled' };
  const project_id = env.UEFN_HOSTED_BLENDER_PROJECT_ID || env.UEFN_HOSTED_PROJECT_ID;
  if (!project_id) return { state: 'disabled', reason: 'no_project_id' };
  return startBlenderRelay({ project_id, org_id: env.UEFN_HOSTED_ORG_ID });
}

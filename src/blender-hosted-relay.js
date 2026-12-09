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
import { spawn as nodeSpawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentCaller } from './request-context.js';
import { PlaytestHostedClient, redactEvidence } from './playtest-hosted.js';
import { nativeInputSchema, schemaSha256 } from './epic-native-tools.js';

export const BLENDER_TOOLSET = 'UEFNMCP.Blender';
const SCRIPTS = fileURLToPath(new URL('../skills/blender-to-uefn/scripts/', import.meta.url));
const DATA = fileURLToPath(new URL('../skills/blender-to-uefn/data/', import.meta.url));
const DEFAULT_TIMEOUT_S = 600, MAX_TIMEOUT_S = 3600, LOG_TAIL = 4000, MAX_REPORT = 256 * 1024;
const str = (description, extra = {}) => ({ type: 'string', minLength: 1, maxLength: 1024, description, ...extra });
const name = description => str(description, { maxLength: 128 });
const int = (description, minimum, maximum) => ({ type: 'integer', minimum, maximum, description });
const timeout = int('Seconds before the Blender process is ended. Default 600.', 10, MAX_TIMEOUT_S);
const obj = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties: { ...properties, timeout_s: timeout }, required });
const INPUT = 'Path inside an allowed root on the Blender machine; relative paths start at the work folder.';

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
  { tool: 'render_preview', script: 'render_preview.py',
    inputSchema: obj({ model: str(`Source .blend or .fbx. ${INPUT}`), collection: name('Limit meshes to this collection and its children.'), title: name('Sheet heading.'), size: int('Square view size in pixels.', 64, 2048), video: { type: 'boolean', description: 'Also write a turntable MP4 (needs ffmpeg on the machine).' }, fps: int('Video frames per second.', 1, 60), seconds: int('Video length.', 1, 30), frame: int('Source pose frame.', -1000000, 1000000) }, ['model']),
    build: (a, c) => [c.input(a.model, ['.blend', '.fbx']), '--sheet', join(c.out, 'preview.png'), ...(a.video ? ['--video', join(c.out, 'preview.mp4')] : []), ...(a.collection ? ['--collection', a.collection] : []), ...(a.title ? ['--title', a.title] : []), ...(a.size ? ['--size', String(a.size)] : []), ...(a.fps ? ['--fps', String(a.fps)] : []), ...(a.seconds ? ['--seconds', String(a.seconds)] : []), ...(a.frame !== undefined ? ['--frame', String(a.frame)] : [])] },
];

function refuse(code) { const error = new Error(code); error.refusedBeforeEffect = true; return error; }
const owner = () => currentCaller()?.uid || 'local-stdio';
const pause = ms => new Promise(r => setTimeout(r, ms));
const inside = (root, path) => { const rel = relative(root, path); return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel)); };
let active, starting = false;
const summary = r => r ? { state: r.state, engine: 'blender', project_id: r.scope.project_id, org_id: r.scope.org_id, machine_id: r.machine_id, blender_version: r.blender.version, catalog_sha256: r.catalog_sha256, tools: r.catalog.length, owner_scripts: r.ownerScripts.length, completed: r.completed, active_call: r.activeCall || null, error: r.error, stop_requested: r.stop } : { state: 'stopped' };

export function blenderRelayStatus() { if (active && active.owner !== owner()) throw new Error('relay_caller_mismatch'); return summary(active); }
export function stopBlenderRelay() { if (active && active.owner !== owner()) throw new Error('relay_caller_mismatch'); if (active) active.stop = true; return summary(active); }

/** Blender executable: argument, UEFN_BLENDER_PATH, BLENDER_PATH, then PATH. */
export function findBlender(explicit, env = process.env) {
  for (const candidate of [explicit, env.UEFN_BLENDER_PATH, env.BLENDER_PATH]) {
    if (!candidate) continue;
    if (!isAbsolute(candidate) || !existsSync(candidate) || !statSync(candidate).isFile()) throw new Error('blender_path_not_found');
    return candidate;
  }
  for (const dir of String(env.PATH || env.Path || '').split(delimiter)) for (const exe of process.platform === 'win32' ? ['blender.exe'] : ['blender']) {
    const candidate = dir && join(dir, exe);
    if (candidate && existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error('blender_not_found');
}

/** Run a process with no shell and a hard deadline. Output is kept as a bounded tail. */
export function runProcess(command, args, { cwd, env, timeoutMs, spawn = nodeSpawn } = {}) {
  return new Promise(done => {
    let tail = '', timedOut = false, child;
    try { child = spawn(command, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) { done({ exit: null, launch_error: error.message, tail: '' }); return; }
    const keep = chunk => { tail = (tail + chunk.toString('utf8')).slice(-LOG_TAIL); };
    child.stdout?.on('data', keep); child.stderr?.on('data', keep);
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', error => { clearTimeout(timer); done({ exit: null, launch_error: error.message, tail }); });
    child.on('close', code => { clearTimeout(timer); done({ exit: code, timed_out: timedOut, tail }); });
  });
}

async function blenderVersion(blender, deps) {
  const run = await (deps.runProcess || runProcess)(blender, ['--version'], { timeoutMs: 60000, spawn: deps.spawn });
  const version = /Blender\s+(\d+\.\d+(?:\.\d+)?)/.exec(run.tail || '')?.[1];
  if (run.exit !== 0 || !version) throw new Error('blender_version_check_failed');
  return version;
}

/** Scripts the machine owner opted in, by file name. Nothing here comes from the hosted side. */
function ownerScripts(dir) {
  if (!dir) return [];
  if (!isAbsolute(dir) || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error('blender_script_dir_not_found');
  return readdirSync(dir).filter(file => /^[A-Za-z0-9_-]{1,64}\.py$/.test(file) && statSync(join(dir, file)).isFile()).sort().slice(0, 256);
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

function pathContext(r, out) {
  return { out, input(raw, extensions) {
    const wanted = resolve(r.workDir, String(raw));
    let real; try { real = realpathSync(wanted); } catch { throw refuse('input_not_found'); }
    if (!r.roots.some(root => inside(root, real))) throw refuse('input_outside_allowed_roots');
    if (!statSync(real).isFile() || (extensions && !extensions.some(ext => real.toLowerCase().endsWith(ext)))) throw refuse('input_type_not_allowed');
    return real;
  } };
}

async function listOutputs(out) {
  const rows = [];
  for (const file of (await readdir(out, { recursive: true })).sort()) {
    const path = join(out, file), info = await stat(path);
    if (!info.isFile() || rows.length >= 200) continue;
    rows.push({ name: file.split(sep).join('/'), bytes: info.size, ...(info.size <= 64 * 1024 * 1024 ? { sha256: createHash('sha256').update(await readFile(path)).digest('hex') } : {}) });
  }
  return rows;
}

async function runTool(r, command, parsed, deps) {
  if (command.tool === 'blender_info') return { blender_version: r.blender.version, tools: r.catalog.map(t => t.tool), owner_scripts: r.ownerScripts, allowed_roots: r.roots.length, work_folder_set: true, note: 'Inputs must be inside an allowed root. Outputs stay in the job folder on this machine.' };
  const spec = TOOLS.find(t => t.tool === command.tool);
  const jobDir = join(r.workDir, 'jobs', command.call_id), out = join(jobDir, 'out');
  const context = pathContext(r, out);
  let script, open, args;
  if (spec) { script = join(SCRIPTS, spec.script); open = spec.open ? context.input(parsed[spec.open], ['.blend']) : undefined; args = spec.build(parsed, context); }
  else if (command.tool === 'run_owner_script' && r.ownerScripts.includes(parsed.script)) {
    script = join(r.scriptDir, parsed.script); open = parsed.blend ? context.input(parsed.blend, ['.blend']) : undefined;
    args = (parsed.args || []).map(arg => arg === '{out}' ? out : arg.startsWith('{in:') && arg.endsWith('}') ? context.input(arg.slice(4, -1)) : arg);
  } else throw refuse('unsupported_blender_tool');
  if (existsSync(jobDir)) throw refuse('job_folder_exists');
  for (const dir of [out, join(jobDir, 'tmp'), join(jobDir, 'profile')]) await mkdir(dir, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BLENDER_USER_')));
  Object.assign(env, { BLENDER_USER_RESOURCES: join(jobDir, 'profile'), TMP: join(jobDir, 'tmp'), TEMP: join(jobDir, 'tmp'), TMPDIR: join(jobDir, 'tmp') });
  const argv = ['-b', '--factory-startup', '--disable-autoexec', ...(open ? [open] : []), '--python-exit-code', '17', '--python', script, '--', ...args];
  const started = Date.now();
  const run = await (deps.runProcess || runProcess)(r.blender.path, argv, { cwd: jobDir, env, timeoutMs: (parsed.timeout_s || DEFAULT_TIMEOUT_S) * 1000, spawn: deps.spawn });
  const outputs = await listOutputs(out);
  let report;
  const reportFile = spec?.report && outputs.find(o => o.name === spec.report);
  if (reportFile && reportFile.bytes <= MAX_REPORT) try { report = JSON.parse(await readFile(join(out, spec.report), 'utf8')); } catch { /* the file list still names it */ }
  const ok = run.exit === 0 && !run.timed_out;
  return { isError: !ok, tool: command.tool, exit: run.exit, ...(run.timed_out ? { timed_out: true } : {}), ...(run.launch_error ? { launch_error: run.launch_error } : {}),
    seconds: Math.round((Date.now() - started) / 100) / 10, blender_version: r.blender.version, job_folder: jobDir, output_folder: out, outputs,
    ...(report !== undefined ? { report } : {}), log_tail: run.tail, proof: 'Process exit and files on the Blender machine. Not an import or validation result in an editor.' };
}

export async function startBlenderRelay(args = {}, deps = {}) {
  if (starting || active?.state === 'running') throw new Error('blender_relay_already_running');
  if (!args.project_id) throw new Error('project_id_required');
  starting = true;
  try {
    const env = deps.env || process.env;
    const path = (deps.findBlender || findBlender)(args.blender_path, env);
    const blender = { path, version: await blenderVersion(path, deps) };
    const workDir = resolve(args.work_dir || env.UEFN_BLENDER_WORK_DIR || join(homedir(), '.uefn-mcp', 'blender-work'));
    await mkdir(join(workDir, 'jobs'), { recursive: true });
    const roots = [workDir, ...String(env.UEFN_BLENDER_ROOTS || '').split(delimiter).filter(Boolean)].map(root => {
      if (!isAbsolute(root) || !existsSync(root)) throw new Error('blender_root_not_found');
      return realpathSync(root);
    });
    const scriptDir = env.UEFN_BLENDER_SCRIPT_DIR || '';
    const scripts = ownerScripts(scriptDir);
    const catalog = blenderCatalog(scripts);
    const machine_id = args.machine_id || env.UEFN_HOSTED_BLENDER_MACHINE_ID || `${hostname()}:blender`;
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(machine_id)) throw new Error('invalid_machine_id');
    const hosted = deps.hosted || new PlaytestHostedClient();
    const scope = { project_id: args.project_id, ...(args.org_id ? { org_id: args.org_id } : {}) };
    const session_nonce = randomUUID();
    const registered = await hosted.call('editor_relay_register', { ...scope, machine_id, session_nonce, catalog });
    const r = { scope, hosted, blender, workDir: realpathSync(workDir), roots, scriptDir, ownerScripts: scripts, catalog, machine_id, session_nonce, catalog_sha256: registered.catalog_sha256, owner: owner(), state: 'running', completed: 0, stop: false };
    active = r;
    r.task = runRelay(r, deps).catch(error => { r.state = 'failed'; r.error = redactEvidence(error.message); });
    return summary(r);
  } finally { starting = false; }
}

async function runRelay(r, deps) {
  const scope = { ...r.scope, machine_id: r.machine_id, session_nonce: r.session_nonce };
  while (!r.stop) {
    const command = (await r.hosted.call('editor_relay_poll', scope)).command;
    if (!command) { await (deps.pause || pause)(1500); continue; }
    r.activeCall = command.call_id;
    let status = 'error', result, heartbeat, dispatched = false;
    try {
      if (r.stop) throw new Error('connector_stopped_before_dispatch');
      const registered = r.catalog.find(tool => tool.toolset === command.toolset && tool.tool === command.tool);
      if (!registered || command.catalog_sha256 !== r.catalog_sha256) throw new Error('live_catalog_mismatch');
      if (schemaSha256(registered.inputSchema) !== command.schema_sha256) throw new Error('blender_capability_schema_changed');
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(command.call_id))) throw new Error('invalid_call_id');
      if (!command.arguments || typeof command.arguments !== 'object' || Array.isArray(command.arguments)) throw new Error('invalid_arguments');
      const parsed = nativeInputSchema(registered.inputSchema).parse(command.arguments);
      // Heartbeat never claims work while a job is running.
      heartbeat = setInterval(() => { void r.hosted.call('editor_relay_poll', { ...scope, heartbeat_only: true }).catch(() => { r.stop = true; }); }, 20000);
      dispatched = command.tool !== 'blender_info';
      const raw = await runTool(r, command, parsed, deps);
      status = raw.isError ? 'error' : 'completed';
      result = redactEvidence(raw);
    } catch (error) {
      // Refusals happen before any process starts, so the connector stays up for the next call.
      status = dispatched && !error.refusedBeforeEffect ? 'uncertain' : 'error';
      result = { error: redactEvidence(error.message), automatic_retry_allowed: false };
      if (!error.refusedBeforeEffect && error?.name !== 'ZodError') r.stop = true;
    } finally { if (heartbeat) clearInterval(heartbeat); }
    // One completion attempt. The server keeps the running claim if this fails.
    await r.hosted.call('editor_relay_complete', { ...scope, call_id: command.call_id, dispatch_token: command.dispatch_token, status, result });
    r.completed++; r.activeCall = null;
  }
  r.state = 'stopped';
}

/** Opt-in: UEFN_HOSTED_BLENDER_RELAY=1 plus a project id starts the connector with the stdio process. */
export async function autoStartBlenderRelay(env = process.env) {
  if (env.UEFN_HOSTED_BLENDER_RELAY !== '1') return { state: 'disabled' };
  const project_id = env.UEFN_HOSTED_BLENDER_PROJECT_ID || env.UEFN_HOSTED_PROJECT_ID;
  if (!project_id) return { state: 'disabled', reason: 'no_project_id' };
  return startBlenderRelay({ project_id, org_id: env.UEFN_HOSTED_ORG_ID });
}

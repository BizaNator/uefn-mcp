// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Outbound hosted connector for headless stock Unreal on this machine: the
// UnrealEditor-Cmd pythonscript commandlet, no editor window and no editor MCP.
// It is separate from start_editor_relay engine "unreal", which forwards to a
// running editor's own MCP.
//
// The machine owner chooses the engine and the project (UEFN_UNREAL_CMD,
// UEFN_UNREAL_UPROJECT), so a port can be pinned to the engine version the
// destination loads. A hosted caller can check package headers, migrate
// packages to a staging folder inside the job, or start a script the owner
// placed in UEFN_UNREAL_SCRIPT_DIR. No tool runs Python sent from the hosted side.
//
// A job counts as done only when its marker line is in this run's log. The
// editor can exit non-zero or crash on quit after the work is saved, and can
// exit zero without having run the script, so the exit code alone proves nothing.
import { closeSync, existsSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { copyFile, mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INPUT, createJobRelay, findExecutable, jobFolders, listOutputs, newestFirst, obj, refuse, runProcess, str } from './headless-job-relay.js';
import { checkPackageHeader, parsePackageHeader, versionLimits } from './uasset-header.js';

export const UNREAL_HEADLESS_TOOLSET = 'UEFNMCP.UnrealHeadless';
const SCRIPTS = fileURLToPath(new URL('../client/unreal_headless/', import.meta.url));
const DEFAULT_TIMEOUT_S = 1800, LOG_READ = 2 * 1024 * 1024;
const SAVE_ALL = /save_directory\(.*(only_if_is_dirty\s*=\s*(False|0)|,\s*(False|0)\s*[,)])/;
const limitsSchema = { type: 'object', additionalProperties: { type: 'integer', minimum: 0, maximum: 1000000 }, description: 'Highest version the destination loads, by stream name (FortniteMain, UE5MainStream, ue5, ue4) or GUID. Overrides the reference.' };
const headerProps = {
  reference: str(`A package the destination project already loads. Its versions become the limits. ${INPUT}`),
  max_versions: limitsSchema,
  require_private: { type: 'boolean', description: 'Fail a package that is not saved Private.' },
  expect_root: str('Mount root every package name must start with, for example /MyProject.', { maxLength: 128, pattern: '^/[A-Za-z0-9_]+/?$' }),
};

export function unrealHeadlessCatalog(scripts = []) {
  const tool = (toolName, inputSchema) => ({ toolset: UNREAL_HEADLESS_TOOLSET, tool: toolName, inputSchema });
  const catalog = [
    tool('unreal_info', { type: 'object', additionalProperties: false, properties: {} }),
    tool('check_package_headers', { type: 'object', additionalProperties: false, required: ['files'], properties: { files: { type: 'array', minItems: 1, maxItems: 256, items: str(`A .uasset or .umap. ${INPUT}`) }, ...headerProps } }),
    tool('migrate_to_staging', obj({
      packages: { type: 'array', minItems: 1, maxItems: 256, items: str('Package path in the source project, for example /Game/Props/SM_Crate.', { maxLength: 512, pattern: '^/[A-Za-z0-9_]+(/[A-Za-z0-9_.-]+)+$' }) },
      ignore_dependencies: { type: 'boolean', description: 'Migrate only the named packages. Default false: dependencies come along.' },
      ...headerProps,
    }, ['packages'], DEFAULT_TIMEOUT_S)),
  ];
  if (scripts.length) catalog.push(tool('run_owner_script', obj({
    script: { type: 'string', enum: scripts, description: 'A script the machine owner placed in the opt-in script folder.' },
    expect: str('Marker the script prints only on success. The job fails unless this text is in this run\'s log.', { minLength: 4, maxLength: 200 }),
    args: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 1024 }, description: 'Given to the script as "args" in the job file named by UEFNMCP_JOB_JSON. The token {out} becomes the job output folder and {in:PATH} an allowed input path.' },
  }, ['script', 'expect'], DEFAULT_TIMEOUT_S)));
  return catalog;
}

/**
 * Engine version: the owner's own setting for the owner's command
 * (UEFN_UNREAL_ENGINE_VERSION applies only to UEFN_UNREAL_CMD), then Build.version
 * under the engine root (engine_root or UEFN_UNREAL_ENGINE_ROOT, needed when the
 * command is a wrapper script), then beside the binary. "unknown" is reported,
 * never guessed, and an unknown engine cannot migrate.
 */
function engineVersion(cmd, env = {}, { ownerCmd = true, root } = {}) {
  if (ownerCmd && env.UEFN_UNREAL_ENGINE_VERSION) return String(env.UEFN_UNREAL_ENGINE_VERSION);
  const engineRoot = root || env.UEFN_UNREAL_ENGINE_ROOT;
  const files = [
    ...(engineRoot ? [join(engineRoot, 'Engine', 'Build', 'Build.version'), join(engineRoot, 'Build', 'Build.version')] : []),
    join(dirname(cmd), '..', '..', 'Build', 'Build.version'),
  ];
  for (const file of files) {
    try { const v = JSON.parse(readFileSync(file, 'utf8')); return `${v.MajorVersion}.${v.MinorVersion}.${v.PatchVersion}`; } catch { /* next */ }
  }
  return 'unknown';
}

/**
 * Stock Unreal installs on Windows: the Epic launcher's own list, then the
 * default install folder. Each row is { version: "5.8", cmd }.
 */
export function findUnrealInstalls(env = process.env, platform = process.platform, fsx = {}) {
  if (platform !== 'win32') return [];
  const read = fsx.read || (path => readFileSync(path, 'utf8')), list = fsx.list || (dir => readdirSync(dir)), exists = fsx.exists || existsSync;
  const roots = new Map();
  const add = (label, root) => { const version = /(\d+\.\d+)/.exec(label)?.[1]; if (version && root && !roots.has(version)) roots.set(version, root); };
  try {
    const data = JSON.parse(read(win32.join(env.ProgramData || 'C:\\ProgramData', 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat')));
    for (const row of data.InstallationList || []) if (/^UE_\d+\.\d+$/.test(String(row.AppName))) add(row.AppName, row.InstallLocation);
  } catch { /* no launcher list: the default folder below still counts */ }
  for (const base of [env.ProgramFiles, env.ProgramW6432, 'C:\\Program Files'].filter((v, i, all) => v && all.indexOf(v) === i)) {
    const dir = win32.join(base, 'Epic Games');
    let names = []; try { names = list(dir); } catch { /* not installed here */ }
    for (const folder of names.filter(entry => /^UE_\d+\.\d+$/.test(entry))) add(folder, win32.join(dir, folder));
  }
  return newestFirst([...roots.keys()]).map(version => ({ version, cmd: win32.join(roots.get(version), 'Engine', 'Binaries', 'Win64', 'UnrealEditor-Cmd.exe') })).filter(row => exists(row.cmd));
}

/**
 * The engine to run. An explicit path wins. Otherwise Windows installs are
 * searched, and when more than one is present the owner must name the version:
 * a port saved by the wrong engine is exactly the failure this tool exists to stop.
 */
function unrealCmd(args, env, deps) {
  const platform = deps.platform || process.platform;
  const explicit = args.unreal_cmd || env.UEFN_UNREAL_CMD;
  if (explicit) return findExecutable({ explicit, env, platform, missing: 'unreal_cmd' });
  const installs = (deps.findUnrealInstalls || findUnrealInstalls)(env, platform);
  const wanted = args.unreal_version || env.UEFN_UNREAL_VERSION;
  if (wanted) {
    const match = installs.find(row => row.version === String(wanted));
    if (!match) throw new Error(`unreal_version_not_installed: found ${installs.map(row => row.version).join(', ') || 'none'}`);
    return match.cmd;
  }
  if (installs.length === 1) return installs[0].cmd;
  if (installs.length > 1) throw new Error(`unreal_version_required: found ${installs.map(row => row.version).join(', ')}; pass unreal_version or set UEFN_UNREAL_VERSION`);
  throw new Error('unreal_cmd_required');
}

async function detect(args, env, deps = {}) {
  const path = unrealCmd(args, env, deps);
  if (args.engine_root && (!isAbsolute(args.engine_root) || !existsSync(args.engine_root))) throw new Error('unreal_engine_root_not_found');
  // The owner's version setting describes the owner's command only, not an engine picked per connector.
  const ownerCmd = !args.unreal_cmd && !args.unreal_version && Boolean(env.UEFN_UNREAL_CMD);
  const uproject = args.uproject || env.UEFN_UNREAL_UPROJECT;
  if (!uproject) throw new Error('unreal_uproject_required');
  if (!isAbsolute(uproject) || !/\.uproject$/i.test(uproject) || !existsSync(uproject)) throw new Error('unreal_uproject_not_found');
  const extraArgs = String(env.UEFN_UNREAL_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
  const plugins = String(env.UEFN_UNREAL_DISABLE_PLUGINS || '').split(/[,;\s]+/).filter(Boolean);
  if (plugins.some(name => !/^[A-Za-z0-9_]{1,64}$/.test(name))) throw new Error('unreal_disable_plugins_invalid');
  if (plugins.length) extraArgs.push(`-DisablePlugins=${plugins.join(',')}`);
  if (extraArgs.some(arg => !arg.startsWith('-') || /^-(run|script|abslog)=/i.test(arg))) throw new Error('unreal_extra_args_invalid');
  const reference = env.UEFN_UNREAL_REFERENCE_PACKAGE || '';
  if (reference && (!isAbsolute(reference) || !/\.(uasset|umap)$/i.test(reference) || !existsSync(reference))) throw new Error('unreal_reference_package_not_found');
  const lockFile = env.UEFN_UNREAL_LOCK_FILE || '';
  if (lockFile && (!isAbsolute(lockFile) || !existsSync(dirname(lockFile)))) throw new Error('unreal_lock_folder_not_found');
  return { path, uproject, version: engineVersion(path, env, { ownerCmd, root: args.engine_root }), extraArgs, reference, lockFile, allowSaveAll: env.UEFN_UNREAL_ALLOW_SAVE_ALL === '1' };
}

async function headerLimits(r, parsed) {
  // A caller's reference must be inside the allowed roots. The owner's default reference is trusted as set.
  const referencePath = parsed.reference ? r.input(parsed.reference, ['.uasset', '.umap']) : r.tool.reference;
  const reference = referencePath ? parsePackageHeader(await readFile(referencePath)) : null;
  if (!reference && !parsed.max_versions && !parsed.require_private && !parsed.expect_root) return null;
  return { limits: versionLimits(reference, parsed.max_versions || {}), requirePrivate: parsed.require_private === true, expectRoot: parsed.expect_root };
}

async function checkFiles(files, options) {
  const rows = [];
  for (const [label, path] of files) rows.push({ file: label, ...checkPackageHeader(await readFile(path), options || {}) });
  return { ok: rows.every(row => row.ok), checked: rows.length, failed: rows.filter(row => !row.ok).length, files: rows };
}

/** One Unreal per connector work folder. The lock names the pid so a dead holder can be told apart. */
function takeLock(r) {
  // UEFN_UNREAL_LOCK_FILE lets the owner share one lock with other tools that start Unreal on the same project.
  const path = r.tool.lockFile || join(r.workDir, 'unreal.lock');
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, 'utf8'));
    let alive = false; try { process.kill(pid, 0); alive = true; } catch (error) { alive = error.code === 'EPERM'; }
    if (alive) throw refuse('unreal_busy');
    unlinkSync(path);
  }
  const fd = openSync(path, 'wx'); writeSync(fd, String(process.pid)); closeSync(fd);
  return () => { try { unlinkSync(path); } catch { /* already gone */ } };
}

async function logText(path, tail) {
  let text = tail || '';
  try {
    const file = await open(path, 'r');
    try { const { size } = await file.stat(); const length = Math.min(size, LOG_READ); const buffer = Buffer.alloc(length); await file.read(buffer, 0, length, size - length); text += '\n' + buffer.toString('utf8'); }
    finally { await file.close(); }
  } catch { /* no log file: only the process output counts */ }
  return text;
}

async function runUnreal(r, job, script, payload, marker, timeoutS, deps) {
  if (/\s/.test(script)) throw refuse('script_path_has_whitespace');
  const jobFile = join(job.dir, 'job.json'), log = join(job.dir, 'unreal.log');
  await writeFile(jobFile, JSON.stringify(payload), { mode: 0o600 });
  const release = (deps.takeLock || takeLock)(r);
  const started = Date.now();
  let run;
  try {
    run = await (deps.runProcess || runProcess)(r.tool.path, [r.tool.uproject, '-run=pythonscript', `-script=${script}`, '-unattended', '-nosplash', '-nullrhi', '-nop4', '-NoSound', '-stdout', '-FullStdOutLogOutput', `-abslog=${log}`, ...r.tool.extraArgs],
      { cwd: job.dir, env: { ...process.env, UEFNMCP_JOB_JSON: jobFile }, timeoutMs: (timeoutS || DEFAULT_TIMEOUT_S) * 1000, spawn: deps.spawn });
  } finally { release(); }
  const marker_found = (await logText(log, run.tail)).includes(marker);
  const crashed_on_exit = Boolean(run.signal) || (typeof run.exit === 'number' && run.exit > 128);
  // The commandlet can exit 1 after the script finished because of an unrelated logged error, or crash on quit.
  // The marker, written by the script only at the end, decides; a non-zero exit after it is reported.
  const ok = marker_found && !run.timed_out && !run.launch_error;
  return { ok, row: { exit: run.exit, ...(run.signal ? { signal: run.signal } : {}), ...(run.timed_out ? { timed_out: true } : {}), ...(run.launch_error ? { launch_error: run.launch_error } : {}),
    marker_found, ...(marker_found && crashed_on_exit ? { note: 'The editor crashed on exit after the marker was written. Check the outputs.' } : marker_found && run.exit !== 0 ? { note: `The commandlet exited ${run.exit} after the marker was written. Read the log for errors before trusting the outputs.` } : {}),
    seconds: Math.round((Date.now() - started) / 100) / 10, engine_version: r.tool.version, log: `${job.rel}/unreal.log`, log_tail: run.tail } };
}

async function runTool(r, command, parsed, deps) {
  if (command.tool === 'unreal_info') return { engine_version: r.tool.version, default_reference: Boolean(r.tool.reference), shared_lock: Boolean(r.tool.lockFile), project_set: true, tools: r.catalog.map(t => t.tool), owner_scripts: r.ownerScripts, allowed_roots: r.roots.length, extra_args: r.tool.extraArgs.length, note: 'Headless pythonscript commandlet. Paths in results are relative to the work folder.' };
  if (command.tool === 'check_package_headers') {
    const options = await headerLimits(r, parsed);
    const result = await checkFiles(parsed.files.map(file => [file, r.input(file, ['.uasset', '.umap'])]), options);
    return { isError: !result.ok, tool: command.tool, ...result, compared_against: parsed.reference ? 'reference package' : parsed.max_versions ? 'explicit limits' : 'nothing: versions are listed, not judged', proof: 'Package summary bytes only. Not a load, cook or validation result.' };
  }
  if (command.tool === 'migrate_to_staging') {
    // Migrate re-saves every package with this engine, so only an engine whose version is known, checked
    // against a package the destination is known to load, may migrate. No version limit is guessed or typed in.
    if (!/^\d+\.\d+/.test(String(r.tool.version))) throw refuse('unreal_engine_version_unverified: set engine_root or UEFN_UNREAL_ENGINE_ROOT so Build.version can be read');
    if (parsed.max_versions) throw refuse('migrate_max_versions_not_accepted: migration is judged only against a reference package the destination loads');
    if (!parsed.reference && !r.tool.reference) throw refuse('migrate_reference_required: pass reference or set UEFN_UNREAL_REFERENCE_PACKAGE to a package the destination loads');
    const options = await headerLimits(r, parsed);
    const job = await jobFolders(r, command.call_id);
    // Unreal migrates only into a Content folder that has a project file beside it, so the job gets a stub project.
    const stage = join(job.out, 'Staging');
    const dest = join(stage, 'Content');
    await mkdir(dest, { recursive: true });
    await writeFile(join(stage, 'Staging.uproject'), JSON.stringify({ FileVersion: 3, EngineAssociation: '', Category: '', Description: 'UEFNMCP migrate staging. Not a working project.' }, null, 2));
    // Run a copy inside the work folder: the client may be installed under a path with spaces, and the commandlet splits there.
    const script = join(r.workDir, 'scripts', 'migrate_to_staging.py');
    await mkdir(dirname(script), { recursive: true });
    await copyFile(join(SCRIPTS, 'migrate_to_staging.py'), script);
    const { ok, row } = await runUnreal(r, job, script, { packages: parsed.packages, dest, ignore_dependencies: parsed.ignore_dependencies === true }, 'UEFNMCP_MIGRATE_OK', parsed.timeout_s, deps);
    const outputs = await listOutputs(job.out);
    const packages = outputs.filter(o => /^Staging\/Content\/.+\.(uasset|umap)$/i.test(o.name));
    const headers = await checkFiles(packages.map(o => [o.name, join(job.out, o.name)]), options);
    const done = ok && packages.length > 0 && headers.ok;
    return { isError: !done, tool: command.tool, ...row, job_folder: job.rel, output_folder: job.relOut, outputs, headers,
      ...(ok && !headers.ok ? { next: 'The staged packages failed the header check. Do not land them; rebuild in the engine version the destination loads, or save them Private, then migrate again.' } : {}),
      engine_note: `Migrate re-saves every package with the engine that ran it (${r.tool.version}). The destination must load that engine's packages; the header check against a reference package is what proves it.`,
      proof: 'Editor Migrate into a staging folder plus a header readback. Nothing was written into another project.' };
  }
  if (command.tool === 'run_owner_script' && r.ownerScripts.includes(parsed.script)) {
    const script = join(r.scriptDir, parsed.script);
    if (!r.tool.allowSaveAll && SAVE_ALL.test(await readFile(script, 'utf8'))) throw refuse('script_resaves_every_package');
    const job = await jobFolders(r, command.call_id);
    const args = (parsed.args || []).map(arg => arg === '{out}' ? job.out : arg.startsWith('{in:') && arg.endsWith('}') ? r.input(arg.slice(4, -1)) : arg);
    const { ok, row } = await runUnreal(r, job, script, { args, out: job.out }, parsed.expect, parsed.timeout_s, deps);
    return { isError: !ok, tool: command.tool, script: parsed.script, ...row, job_folder: job.rel, output_folder: job.relOut, outputs: await listOutputs(job.out), proof: 'Marker line in this run\'s log plus the files listed. What the script changed in its project is the script owner\'s to verify.' };
  }
  throw refuse('unsupported_unreal_tool');
}

const relay = createJobRelay({
  engine: 'unreal-headless', noWhitespace: true, toolset: UNREAL_HEADLESS_TOOLSET, machineSuffix: 'unreal-headless', machineEnv: 'UEFN_HOSTED_UNREAL_HEADLESS_MACHINE_ID', envPrefix: 'UEFN_UNREAL',
  detect, catalog: r => unrealHeadlessCatalog(r.ownerScripts), runTool, summary: r => ({ engine_version: r.tool.version }),
  // Each engine registers under its own label, for example <host>:unreal-headless-5.8, so two engines on one host are two connectors.
  label: tool => (String(tool.version).match(/^(\d+\.\d+)/) || [])[1] || '',
  target: tool => `${resolve(tool.path).toLowerCase()}|${resolve(tool.uproject).toLowerCase()}`,
  privatePaths: r => [[SCRIPTS, '<bundled-scripts>/'], [dirname(r.tool.uproject), '<project>'], [resolve(dirname(r.tool.path), '..', '..', '..'), '<engine>']],
});
export const startUnrealHeadlessRelay = relay.start;
export const unrealHeadlessRelayStatus = relay.status;
export const stopUnrealHeadlessRelay = relay.stop;

/** Local form of the header check for an agent on this machine: plain paths, no relay. */
export async function checkPackageHeaders(args = {}) {
  if (!Array.isArray(args.files) || !args.files.length || args.files.length > 256) throw new Error('files_required');
  const reference = args.reference ? parsePackageHeader(await readFile(args.reference)) : null;
  const options = { limits: versionLimits(reference, args.max_versions || {}), requirePrivate: args.require_private === true, expectRoot: args.expect_root };
  return { ...(await checkFiles(args.files.map(file => [file, file]), options)), compared_against: reference ? 'reference package' : args.max_versions ? 'explicit limits' : 'nothing: versions are listed, not judged', proof: 'Package summary bytes only. Not a load, cook or validation result.' };
}

/** Opt-in: UEFN_HOSTED_UNREAL_HEADLESS_RELAY=1 plus a project id starts the connector with the stdio process. */
export async function autoStartUnrealHeadlessRelay(env = process.env) {
  if (env.UEFN_HOSTED_UNREAL_HEADLESS_RELAY !== '1') return { state: 'disabled' };
  const project_id = env.UEFN_HOSTED_UNREAL_HEADLESS_PROJECT_ID || env.UEFN_HOSTED_PROJECT_ID;
  if (!project_id) return { state: 'disabled', reason: 'no_project_id' };
  return startUnrealHeadlessRelay({ project_id, org_id: env.UEFN_HOSTED_ORG_ID });
}

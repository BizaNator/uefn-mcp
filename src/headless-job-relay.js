// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Shared outbound connector for headless tools on this machine (Blender, stock
// Unreal). Each engine registers a fixed catalog on the hosted relay queue the
// editor connector uses, under its own machine id, and runs one job at a time.
//
// Rules every engine inherits:
// - no tool runs code sent from the hosted side;
// - inputs must sit inside an allowed root (checked before the file is looked
//   up, so a caller cannot probe which outside paths exist);
// - outputs go to a per-call job folder under the work folder;
// - results name paths relative to the work folder, never absolute ones;
// - a job is never replayed.
import { spawn as nodeSpawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { currentCaller } from './request-context.js';
import { PlaytestHostedClient, redactEvidence } from './playtest-hosted.js';
import { nativeInputSchema, schemaSha256 } from './epic-native-tools.js';

export const DEFAULT_TIMEOUT_S = 600;
export const MAX_TIMEOUT_S = 3600;
const LOG_TAIL = 4000;

export function refuse(code) { const error = new Error(code); error.refusedBeforeEffect = true; return error; }
const owner = () => currentCaller()?.uid || 'local-stdio';
const pause = ms => new Promise(r => setTimeout(r, ms));
const inside = (root, path) => { const rel = relative(root, path); return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)); };
const slash = path => path.split(sep).join('/');

// JSON Schema helpers shared by the engine catalogs.
export const str = (description, extra = {}) => ({ type: 'string', minLength: 1, maxLength: 1024, description, ...extra });
export const name = description => str(description, { maxLength: 128 });
export const int = (description, minimum, maximum) => ({ type: 'integer', minimum, maximum, description });
export const obj = (properties, required = [], defaultTimeout = DEFAULT_TIMEOUT_S) => ({ type: 'object', additionalProperties: false, properties: { ...properties, timeout_s: int(`Seconds before the process is ended. Default ${defaultTimeout}.`, 10, MAX_TIMEOUT_S) }, required });
export const INPUT = 'Path inside an allowed root on that machine; relative paths start at the work folder.';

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
    child.on('close', (code, signal) => { clearTimeout(timer); done({ exit: code, ...(signal ? { signal } : {}), timed_out: timedOut, tail }); });
  });
}

/** An executable from an explicit path, env names in order, then PATH. */
export function findExecutable({ explicit, env = process.env, envNames = [], pathNames = [], fallbacks = [], missing, platform = process.platform }) {
  for (const candidate of [explicit, ...envNames.map(key => env[key])]) {
    if (!candidate) continue;
    // Node starts a .cmd or .bat only through a shell, and this connector never uses one.
    if (platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(candidate)) throw new Error(`${missing}_must_be_exe`);
    if (!isAbsolute(candidate) || !existsSync(candidate) || !statSync(candidate).isFile()) throw new Error(`${missing}_path_not_found`);
    return candidate;
  }
  for (const dir of String(env.PATH || env.Path || '').split(delimiter)) for (const exe of pathNames) {
    const candidate = dir && join(dir, exe);
    if (candidate && existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  for (const candidate of fallbacks) if (candidate && existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  throw new Error(`${missing}_not_found`);
}

/** Version-like folder names, newest first: "Blender 5.1" before "Blender 4.5", "UE_5.10" before "UE_5.8". */
export function newestFirst(names) {
  const key = text => (String(text).match(/\d+/g) || []).map(Number);
  return [...names].sort((a, b) => { const x = key(a), y = key(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (y[i] || 0) - (x[i] || 0); if (d) return d; } return 0; });
}

/** Scripts the machine owner opted in, by file name. Nothing here comes from the hosted side. */
export function ownerScripts(dir) {
  if (!dir) return [];
  if (!isAbsolute(dir) || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error('owner_script_dir_not_found');
  return readdirSync(dir).filter(file => /^[A-Za-z0-9_-]{1,64}\.py$/.test(file) && statSync(join(dir, file)).isFile()).sort().slice(0, 256);
}

/** Files under a job output folder with size and hash. */
export async function listOutputs(out) {
  const rows = [];
  for (const file of (await readdir(out, { recursive: true })).sort()) {
    const path = join(out, file), info = await stat(path);
    if (!info.isFile() || rows.length >= 200) continue;
    rows.push({ name: slash(file), bytes: info.size, ...(info.size <= 64 * 1024 * 1024 ? { sha256: createHash('sha256').update(await readFile(path)).digest('hex') } : {}) });
  }
  return rows;
}

/** Resolves a caller path to a real file inside an allowed root, or refuses before any effect. */
export function inputResolver(r) {
  return function input(raw, extensions) {
    const wanted = resolve(r.workDir, String(raw));
    // Root first, on the path as written: an outside path gets the same answer whether or not it exists.
    if (!r.lexicalRoots.some(root => inside(root, wanted))) throw refuse('input_outside_allowed_roots');
    let real; try { real = realpathSync(wanted); } catch { throw refuse('input_not_found'); }
    if (!r.roots.some(root => inside(root, real))) throw refuse('input_outside_allowed_roots');
    if (!statSync(real).isFile() || (extensions && !extensions.some(ext => real.toLowerCase().endsWith(ext)))) throw refuse('input_type_not_allowed');
    return real;
  };
}

/**
 * Replaces absolute folders in one string. On Windows the same folder shows up
 * with either slash, with doubled backslashes (JSON, Python repr), and in any
 * letter case, so every form is matched.
 */
export function scrubText(text, swaps, windows = sep === '\\') {
  const literal = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [path, label] of swaps) {
    const forms = new Set([path, path.split(sep).join('/')]);
    if (windows) { forms.add(path.split('/').join('\\')); forms.add(path.split('\\').join('/')); forms.add(path.split('\\').join('\\\\')); }
    for (const form of [...forms].sort((a, b) => b.length - a.length)) text = text.replace(new RegExp(literal(form), windows ? 'gi' : 'g'), () => label);
  }
  return text;
}

/** Replaces this machine's absolute folders in text a hosted caller will read. */
export function scrubPaths(r, value) {
  const swaps = [[r.workDir, '<work>'], ...r.roots.slice(1).map((root, i) => [root, `<root${i + 1}>`]), ...r.lexicalRoots.map((root, i) => [root, i ? `<root${i}>` : '<work>']), ...(r.private || []).map(([path, label]) => [path, label]), [homedir(), '<home>']]
    .filter(([path]) => path && path.length > 3).sort((a, b) => b[0].length - a[0].length);
  const walk = v => {
    if (typeof v === 'string') return scrubText(v, swaps);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

/** Job folders for one call. Refuses a reused call id. */
export async function jobFolders(r, callId, extra = []) {
  const dir = join(r.workDir, 'jobs', callId), out = join(dir, 'out');
  if (existsSync(dir)) throw refuse('job_folder_exists');
  for (const folder of [out, ...extra.map(part => join(dir, part))]) await mkdir(folder, { recursive: true });
  return { dir, out, rel: `jobs/${callId}`, relOut: `jobs/${callId}/out` };
}

/**
 * engine: { engine, toolset, machineSuffix, envPrefix, detect(args, env, deps) -> tool info,
 *           catalog(r) -> [{toolset, tool, inputSchema}], runTool(r, command, parsed, deps), summary(r) }
 */
export function createJobRelay(spec) {
  let active, starting = false;
  const summary = r => r ? { state: r.state, engine: spec.engine, project_id: r.scope.project_id, org_id: r.scope.org_id, machine_id: r.machine_id, ...spec.summary(r), catalog_sha256: r.catalog_sha256, tools: r.catalog.length, owner_scripts: r.ownerScripts.length, completed: r.completed, active_call: r.activeCall || null, error: r.error, stop_requested: r.stop } : { state: 'stopped' };
  const mine = () => { if (active && active.owner !== owner()) throw new Error('relay_caller_mismatch'); return active; };

  async function start(args = {}, deps = {}) {
    if (starting || active?.state === 'running') throw new Error(`${spec.engine}_relay_already_running`);
    if (!args.project_id) throw new Error('project_id_required');
    starting = true;
    try {
      const env = deps.env || process.env, P = spec.envPrefix;
      const tool = await spec.detect(args, env, deps);
      const given = resolve(args.work_dir || env[`${P}_WORK_DIR`] || join(homedir(), '.uefn-mcp', `${spec.engine}-work`));
      // The Unreal commandlet splits -script= and -abslog= at a space, so that engine's folders may not hold one.
      if (spec.noWhitespace && /\s/.test(given)) throw new Error(`${spec.engine}_work_dir_has_whitespace: pass work_dir or set ${P}_WORK_DIR to a folder with no spaces, for example ${sep === '\\' ? 'C:\\uefn-work' : '/srv/uefn-work'}`);
      await mkdir(join(given, 'jobs'), { recursive: true });
      const lexicalRoots = [given, ...String(env[`${P}_ROOTS`] || '').split(delimiter).filter(Boolean)];
      const roots = lexicalRoots.map(root => { if (!isAbsolute(root) || !existsSync(root)) throw new Error(`${spec.engine}_root_not_found`); return realpathSync(root); });
      const scriptDir = env[`${P}_SCRIPT_DIR`] || '';
      if (spec.noWhitespace && /\s/.test(scriptDir)) throw new Error(`${spec.engine}_script_dir_has_whitespace: move the owner scripts to a folder with no spaces`);
      const scripts = ownerScripts(scriptDir);
      const machine_id = args.machine_id || env[spec.machineEnv] || `${hostname()}:${spec.machineSuffix}`;
      if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(machine_id)) throw new Error('invalid_machine_id');
      if (spec.noWhitespace && /\s/.test(roots[0])) throw new Error(`${spec.engine}_work_dir_has_whitespace: the work folder resolves to a path with spaces`);
      const r = { tool, env, workDir: roots[0], roots, lexicalRoots, scriptDir, ownerScripts: scripts, machine_id, owner: owner(), state: 'running', completed: 0, stop: false };
      r.private = [[scriptDir, '<owner-scripts>'], ...(spec.privatePaths ? spec.privatePaths(r) : [])];
      r.input = inputResolver(r);
      r.catalog = spec.catalog(r);
      const hosted = deps.hosted || new PlaytestHostedClient();
      r.hosted = hosted;
      r.scope = { project_id: args.project_id, ...(args.org_id ? { org_id: args.org_id } : {}) };
      r.session_nonce = randomUUID();
      const registered = await hosted.call('editor_relay_register', { ...r.scope, machine_id, session_nonce: r.session_nonce, catalog: r.catalog });
      r.catalog_sha256 = registered.catalog_sha256;
      active = r;
      r.task = loop(r, deps).catch(error => { r.state = 'failed'; r.error = redactEvidence(error.message); });
      return summary(r);
    } finally { starting = false; }
  }

  async function loop(r, deps) {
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
        if (schemaSha256(registered.inputSchema) !== command.schema_sha256) throw new Error('capability_schema_changed');
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(command.call_id))) throw new Error('invalid_call_id');
        if (!command.arguments || typeof command.arguments !== 'object' || Array.isArray(command.arguments)) throw new Error('invalid_arguments');
        const parsed = nativeInputSchema(registered.inputSchema).parse(command.arguments);
        // Heartbeat never claims work while a job is running.
        heartbeat = setInterval(() => { void r.hosted.call('editor_relay_poll', { ...scope, heartbeat_only: true }).catch(() => { r.stop = true; }); }, 20000);
        dispatched = true;
        const raw = await spec.runTool(r, command, parsed, deps);
        status = raw.isError ? 'error' : 'completed';
        result = redactEvidence(scrubPaths(r, raw));
      } catch (error) {
        // Refusals happen before any process starts, so the connector stays up for the next call.
        const harmless = error.refusedBeforeEffect || error?.name === 'ZodError';
        status = dispatched && !harmless ? 'uncertain' : 'error';
        result = { error: redactEvidence(scrubPaths(r, error?.name === 'ZodError' ? 'invalid_arguments' : error.message)), automatic_retry_allowed: false };
        if (!harmless) r.stop = true;
      } finally { if (heartbeat) clearInterval(heartbeat); }
      // One completion attempt. The server keeps the running claim if this fails.
      await r.hosted.call('editor_relay_complete', { ...scope, call_id: command.call_id, dispatch_token: command.dispatch_token, status, result });
      r.completed++; r.activeCall = null;
    }
    r.state = 'stopped';
  }

  return {
    start,
    status: () => summary(mine()),
    stop: () => { const r = mine(); if (r) r.stop = true; return summary(r); },
  };
}

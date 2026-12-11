import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import { canonicalJson, nativeInputSchema, schemaSha256 } from './epic-native-tools.js';
import { describeEditorToolset, editorDescribeTool, editorDiscoveryPayload, editorDiscoveryRows } from './editor-capabilities.js';
import { detectProjectIdentity } from './project-identity.js';
import { editorLogCandidates } from './log-identity.js';
import { powershellExe, windowsPowerShellEnv } from './epic-update-state.js';

// [2026.12.09-19.28.33:541][485]LogValkyrie: Opening project 'C:/Projects/Island/Island.uefnproject'
const OPENING_PROJECT_RE = /LogValkyrie: Opening project '([^'\r\n]+\.uefnproject)'/g;
// UEFN writes the line while the editor starts, so the head of a log is enough. A log can run to hundreds of MB.
const LOG_HEAD_BYTES = 8 * 1024 * 1024;
// A log is counted as written by this editor when it changed after the editor started (file times are coarse).
const START_SLACK_MS = 2000;

/** The first bytes of a log, read without blocking the server. */
export async function readLogHead(path, bytes = LOG_HEAD_BYTES) {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await file.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally { await file.close(); }
}

/** Each live UEFN log that names an opened island, newest first: { path, mtime, island }. */
export async function islandsFromEditorLogs({ candidates = editorLogCandidates, read = readLogHead } = {}) {
  const found = [];
  for (const { path, mtime } of candidates()) {
    let text = '';
    try { text = await read(path); } catch { continue; }
    let last = '';
    for (const m of text.matchAll(OPENING_PROJECT_RE)) last = m[1];
    if (last) found.push({ path, mtime: Number(mtime) || 0, island: last });
  }
  return found;
}

/** The island the newest UEFN log says was opened last, or ''. A hint for which project to ask for, never proof. */
export async function islandFromEditorLogs(options) {
  return (await islandsFromEditorLogs(options))[0]?.island || '';
}

const sameIsland = (a, b) => String(a || '').replace(/\\/g, '/').toLowerCase() === String(b || '').replace(/\\/g, '/').toLowerCase();

/** When the editor process started, in ms since 1970, or null when Windows does not say. */
export async function processStartedAt(pid, { platform = process.platform, run = promisify(execFile) } = {}) {
  if (platform !== 'win32' || !Number.isInteger(pid)) return null;
  try {
    const { stdout } = await run(powershellExe(), ['-NoProfile', '-NonInteractive', '-Command',
      '([DateTimeOffset](Get-Process -Id ([int]$env:UEFN_EDITOR_PID)).StartTime).ToUnixTimeMilliseconds()'],
    { env: windowsPowerShellEnv(process.env, { UEFN_EDITOR_PID: String(pid) }), windowsHide: true, timeout: 15_000 });
    const ms = Number.parseInt(String(stdout).trim(), 10);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  } catch { return null; }
}

/**
 * The island a base-game UEFN editor has open, proven from its log. Only logs written
 * since this editor started count. When two of them name different islands, two editors
 * are open and the base-game answer cannot say which one this is, so nothing is bound.
 * UEFN_PROJECT_PATH is a claim, not proof: it must name the same island.
 */
export async function provenEditorIsland(instance, { env = process.env, islands = islandsFromEditorLogs, started = processStartedAt } = {}) {
  const logs = await islands();
  const since = await started(instance?.processId);
  const own = since === null ? logs : logs.filter(log => log.mtime >= since - START_SLACK_MS);
  const newest = own[0];
  if (!newest) throw new Error('live_editor_project_identity_required');
  if (own.some(log => !sameIsland(log.island, newest.island))) throw new Error('live_editor_project_ambiguous');
  if (env.UEFN_PROJECT_PATH && !sameIsland(env.UEFN_PROJECT_PATH, newest.island)) throw new Error('selected_project_does_not_match_live_editor');
  return newest.island;
}

/** UEFN's MCP names the engine project (FortniteGame) as its instance, not the island. */
export function namesBaseGame(instance) {
  return /(?:^|[\\/])FortniteGame(?:\.uproject)?[\\/]?$/i.test(String(instance?.projectFile || instance?.projectDirectory || ''))
    || /^FortniteGame$/i.test(String(instance?.projectName || ''));
}

export function editorIdentity(client) {
  const instance = client.instance;
  if (!instance || !instance.processId || !(instance.projectName || instance.projectFile || instance.projectDirectory)) throw new Error('live_editor_project_identity_required');
  return canonicalJson({ serverInfo: client.serverInfo || null, instance });
}
export async function assertFreshEditor(client, expected) {
  client.connected = false; // Same MCP session; never discard it and retry against a new editor.
  await client.connect();
  if (editorIdentity(client) !== expected) throw new Error('native_editor_identity_changed');
}
export async function bindEditorProject(client, hosted, requested, { env = process.env, islands = islandsFromEditorLogs, started = processStartedAt } = {}) {
  editorIdentity(client);
  const i = client.instance;
  const baseGame = namesBaseGame(i);
  const projectPath = baseGame ? await provenEditorIsland(i, { env, islands, started }) : (i.projectFile || i.projectDirectory || '');
  const claim = detectProjectIdentity({ env: { UEFN_PROJECT_PATH: projectPath }, editor: baseGame ? null : { project_dir: i.projectDirectory, project_name: i.projectName } });
  if (!claim) throw new Error('live_editor_project_identity_required');
  const { detected_from: _local, ...project } = claim;
  const identified = await hosted.call('project_identify', { ...(requested.org_id ? { org_id: requested.org_id } : {}), project: { ...project, source: 'editor' } });
  const actual = identified.project;
  if (identified.found !== true || !actual?.canonical_id || !identified.org_id) throw new Error('live_editor_project_resolution_failed');
  const normalized = value => String(value || '').toLowerCase().replace(/[{}\s-]/g, '');
  const allowed = [actual.canonical_id, claim.uefn_project_id, claim.island_code, claim.name].filter(Boolean).map(normalized);
  if (!allowed.includes(normalized(requested.project_id)) || (requested.org_id && identified.org_id !== requested.org_id)) throw new Error('selected_project_does_not_match_live_editor');
  return { project_id: actual.canonical_id, org_id: identified.org_id };
}
export async function validateLiveNativeTool(client, command, registeredSchema) {
  if (schemaSha256(registeredSchema) !== command.schema_sha256) throw new Error('native_capability_schema_changed');
  let tools = [], cursor;
  for (let page = 0; page < 8; page++) {
    const listed = await client.request('tools/list', cursor ? { cursor } : {});
    tools.push(...editorDiscoveryRows(listed, 'tools')); cursor = listed.nextCursor;
    if (!cursor) break;
  }
  const describeTool = editorDescribeTool(tools);
  if (cursor || !describeTool || !tools.some(t => t.name === 'call_tool')) throw new Error('native_catalog_unavailable');
  const live = (await describeEditorToolset((m, p) => client.request(m, p), describeTool, command.toolset)).find(tool => tool.name === command.tool || tool.name === `${command.toolset}.${command.tool}`);
  if (!live || schemaSha256(live.inputSchema) !== command.schema_sha256) throw new Error('native_capability_schema_changed');
  nativeInputSchema(live.inputSchema).parse(command.arguments);
}

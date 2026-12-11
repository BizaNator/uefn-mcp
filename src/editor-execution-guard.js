import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import { canonicalJson, nativeInputSchema, schemaSha256 } from './epic-native-tools.js';
import { describeEditorToolset, editorDescribeTool, editorDiscoveryPayload, editorDiscoveryRows } from './editor-capabilities.js';
import { detectProjectIdentity } from './project-identity.js';
import { editorLogCandidates } from './log-identity.js';
import { decodePowerShellOutput, powershellExe, windowsPowerShellEnv } from './epic-update-state.js';
import { assertLoopbackEpicMcpUrl } from './epic-mcp-client.js';
import { activeEditorRuntime, editorRequestSignal, withEditorRuntimeLock } from './editor-runtime-lock.js';
import { EDITOR_PROCESS_NAME } from './editor-dialogs.js';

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

// Verify that the OS listener belongs to the MCP-advertised editor, retaining the
// process handle while checking listener ownership to detect an exit or PID reuse.
const READ_EDITOR_RUNTIME = String.raw`
$ErrorActionPreference = 'Stop'
$port = [int]$env:UEFN_RELAY_PORT
$target = [int]$env:UEFN_RELAY_PID
if ($target -eq 0) {
    $owners = @(Get-NetTCPConnection -State Listen -LocalPort $port | Select-Object -ExpandProperty OwningProcess -Unique)
    if ($owners.Count -ne 1) { exit 1 }
    $target = [int]$owners[0]
}
$observed = Get-Process -Id $target
if ($observed.ProcessName -ne '${EDITOR_PROCESS_NAME}' -or $observed.SessionId -le 0) { exit 1 }
$null = $observed.Handle
$ticks = $observed.StartTime.ToUniversalTime().Ticks
$listeners = @(Get-NetTCPConnection -State Listen -LocalPort $port)
$observed.Refresh()
if ($observed.HasExited -or $listeners.Count -eq 0 -or @($listeners | Where-Object OwningProcess -ne $observed.Id).Count -ne 0) { exit 1 }
$registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64)
$key = $registry.OpenSubKey('SOFTWARE\Microsoft\Cryptography')
@{pid = $target; start_ticks = $ticks.ToString(); host_key = [string]$key.GetValue('MachineGuid')} | ConvertTo-Json -Compress
`;
const HOST_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Return derived identity only for a proven Windows UEFN listener. */
export async function readEditorRuntime(client, engine, options) {
  const pid = client.instance?.processId;
  if (engine !== 'uefn' || !Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return null;
  try {
    const url = new URL(assertLoopbackEpicMcpUrl(client.url));
    return await readEditorPortRuntime(url.hostname, Number(url.port || (url.protocol === 'https:' ? '443' : '80')),
      { ...options, expectedPid: pid });
  } catch { return null; }
}

/** Borrow the same identity for the editor's own Python and Verse listeners. */
export async function readEditorPortRuntime(host, port, {
  expectedPid, platform = process.platform, run = promisify(execFile),
} = {}) {
  if (platform !== 'win32' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  try {
    // Reuse the URL loopback policy. A forwarded listener is still refused by
    // the OS process-name/ownership check below.
    const endpoint = host === '::1' ? '[::1]' : host;
    if (typeof endpoint !== 'string' || !/^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(endpoint)) return null;
    assertLoopbackEpicMcpUrl('http://' + endpoint + ':' + port);
    const { stdout } = await run(powershellExe(process.env, platform), [
      '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(READ_EDITOR_RUNTIME, 'utf16le').toString('base64'),
    ], { env: windowsPowerShellEnv(process.env, { UEFN_RELAY_PID: String(expectedPid || 0), UEFN_RELAY_PORT: String(port) }),
      encoding: 'buffer', timeout: 10_000, maxBuffer: 2048, windowsHide: true });
    const { pid, start_ticks, host_key } = JSON.parse(decodePowerShellOutput(stdout));
    const owner = pid ?? expectedPid;
    if (!Number.isInteger(owner) || owner <= 0 || owner > 0x7fffffff ||
        (expectedPid !== undefined && owner !== expectedPid) ||
        typeof start_ticks !== 'string' || !/^[1-9][0-9]{17}$/.test(start_ticks) ||
        typeof host_key !== 'string' || !HOST_KEY.test(host_key) || host_key === '00000000-0000-0000-0000-000000000000') return null;

    // Registry identity is a private local key. The digest is scoped to this process
    // creation, so it is shared across connectors without disclosing a host identifier.
    const id = createHmac('sha256', Buffer.from(host_key.replaceAll('-', ''), 'hex'))
      .update(`uefn-editor-relay-runtime/v1\0${owner}\0${start_ticks}`).digest('hex');
    const ticks = BigInt(start_ticks);
    const startedAt = Number((ticks - 621355968000000000n) / 10_000n);
    const fileTime = String(ticks - 504911232000000000n);
    return startedAt > 0 ? { id, pid: owner, startedAt, fileTime } : null;
  } catch { return null; }
}

/** Recheck the transport after waiting so a replacement editor never inherits a call. */
export async function withVerifiedEditorRuntime(read, operation, { signal = editorRequestSignal(), expectedRuntimeId, lock = withEditorRuntimeLock } = {}) {
  const runtime = await read();
  signal?.throwIfAborted();
  if (expectedRuntimeId && runtime?.id !== expectedRuntimeId) throw new Error('native_editor_identity_changed');
  const held = activeEditorRuntime();
  if (held) {
    if (runtime?.id !== held) throw new Error('native_editor_identity_changed');
    return operation();
  }
  if (!runtime) return operation();
  return lock(runtime.id, async () => {
    if ((await read())?.id !== runtime.id) throw new Error('native_editor_identity_changed');
    signal?.throwIfAborted();
    return operation();
  }, { signal });
}

export async function withEpicEditorRuntime(client, operation) {
  const signal = editorRequestSignal();
  const runtime = await readEditorRuntime(client, 'uefn');
  const held = activeEditorRuntime();
  if (held) {
    if (runtime?.id !== held) throw new Error('native_editor_identity_changed');
    return operation();
  }
  if (!runtime) return operation();
  const { projectName, projectFile, projectDirectory } = client.instance;
  const fingerprint = projectName || projectFile || projectDirectory ? editorIdentity(client) : null;
  return withEditorRuntimeLock(runtime.id, async () => {
    if (fingerprint) await assertFreshEditor(client, fingerprint);
    else {
      client.connected = false;
      await client.connect();
    }
    if ((await readEditorRuntime(client, 'uefn'))?.id !== runtime.id) throw new Error('native_editor_identity_changed');
    signal?.throwIfAborted();
    return operation();
  });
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
export async function verifiedEditorProjectPath(client, { env = process.env, islands = islandsFromEditorLogs, started = processStartedAt } = {}) {
  editorIdentity(client);
  const i = client.instance;
  return namesBaseGame(i) ? provenEditorIsland(i, { env, islands, started }) : (i.projectFile || i.projectDirectory || '');
}

export async function bindEditorProject(client, hosted, requested, { env = process.env, islands = islandsFromEditorLogs,
  started = processStartedAt, onVerifiedPath } = {}) {
  editorIdentity(client);
  const i = client.instance;
  const baseGame = namesBaseGame(i);
  const projectPath = await verifiedEditorProjectPath(client, { env, islands, started });
  const claim = detectProjectIdentity({ env: { UEFN_PROJECT_PATH: projectPath }, editor: baseGame ? null : { project_dir: i.projectDirectory, project_name: i.projectName } });
  if (!claim) throw new Error('live_editor_project_identity_required');
  const { detected_from: _local, ...project } = claim;
  const identified = await hosted.call('project_identify', { ...(requested.org_id ? { org_id: requested.org_id } : {}), project: { ...project, source: 'editor' } });
  const actual = identified.project;
  if (identified.found !== true || !actual?.canonical_id || !identified.org_id) throw new Error('live_editor_project_resolution_failed');
  const normalized = value => String(value || '').toLowerCase().replace(/[{}\s-]/g, '');
  const allowed = [actual.canonical_id, claim.uefn_project_id, claim.island_code, claim.name].filter(Boolean).map(normalized);
  if (!allowed.includes(normalized(requested.project_id)) || (requested.org_id && identified.org_id !== requested.org_id)) throw new Error('selected_project_does_not_match_live_editor');
  onVerifiedPath?.(projectPath);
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

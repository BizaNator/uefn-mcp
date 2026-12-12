import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import { canonicalJson, nativeInputSchema, schemaSha256 } from './epic-native-tools.js';
import { describeEditorToolset, editorDescribeTool, editorDiscoveryPayload, editorDiscoveryRows } from './editor-capabilities.js';
import { detectProjectIdentity } from './project-identity.js';
import { editorLogCandidates, EDITOR_LOG_OPENING_PROJECT } from './log-identity.js';
import { decodePowerShellOutput, powershellExe, windowsPowerShellEnv } from './epic-update-state.js';
import { assertLoopbackEpicMcpUrl } from './epic-mcp-client.js';
import { activeEditorRuntime, editorRequestSignal, withEditorRuntimeLock } from './editor-runtime-lock.js';
import { EDITOR_PROCESS_NAME } from './editor-dialogs.js';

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
    for (const m of text.matchAll(EDITOR_LOG_OPENING_PROJECT)) last = m[1];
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
const HOST_KEY_PATTERN = String.raw`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`;
const EMPTY_HOST_KEY = '00000000-0000-0000-0000-000000000000';
const READ_EDITOR_RUNTIME = String.raw`
$ErrorActionPreference = 'Stop'
$diagnostic = $env:UEFN_RELAY_DIAG -eq '1'
function Stage([string]$name) {
    if ($diagnostic) { Write-Output "stage:$name" }
}
function Refuse([string]$name) {
    if ($diagnostic) { Write-Output "refused:$name" }
    exit 1
}
$port = [int]$env:UEFN_RELAY_PORT
$target = [int]$env:UEFN_RELAY_PID
if ($target -eq 0) {
    Stage 'listener_lookup'
    $owners = @(Get-NetTCPConnection -State Listen -LocalPort $port | Select-Object -ExpandProperty OwningProcess -Unique)
    if ($owners.Count -ne 1) { Refuse 'listener_owner_unverified' }
    $target = [int]$owners[0]
}
Stage 'process_lookup'
$observed = Get-Process -Id $target
if ($observed.ProcessName -ne '${EDITOR_PROCESS_NAME}') { Refuse 'unexpected_process' }
if ($observed.SessionId -le 0) { Refuse 'noninteractive_session' }
Stage 'process_identity'
$null = $observed.Handle
$ticks = $observed.StartTime.ToUniversalTime().Ticks
Stage 'listener_lookup'
$listeners = @(Get-NetTCPConnection -State Listen -LocalPort $port)
Stage 'listener_owner'
$observed.Refresh()
if ($observed.HasExited) { Refuse 'process_exited' }
if ($listeners.Count -eq 0 -or @($listeners | Where-Object OwningProcess -ne $observed.Id).Count -ne 0) { Refuse 'listener_owner_unverified' }
Stage 'local_host_identity'
$registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64)
$key = $registry.OpenSubKey('SOFTWARE\Microsoft\Cryptography')
$hostKey = [string]$key.GetValue('MachineGuid')
if ($diagnostic) {
    if ($ticks -lt 621355968000010000 -or $ticks.ToString() -notmatch '^[1-9][0-9]{17}$') { Refuse 'process_start_unverified' }
    if ($hostKey -notmatch '${HOST_KEY_PATTERN}' -or $hostKey -eq '${EMPTY_HOST_KEY}') { Refuse 'host_identity_unverified' }
    Write-Output 'result:verified'
    exit 0
}
@{pid = $target; start_ticks = $ticks.ToString(); host_key = $hostKey} | ConvertTo-Json -Compress
`;
const HOST_KEY = new RegExp(HOST_KEY_PATTERN, 'i');

const PROBE_STAGES = new Set(['process_lookup', 'process_identity', 'listener_lookup', 'listener_owner', 'local_host_identity']);
const PROBE_REFUSALS = new Set(['unexpected_process', 'noninteractive_session', 'process_exited', 'listener_owner_unverified', 'process_start_unverified', 'host_identity_unverified']);

function probeFailure(error) {
  const output = error?.stdout === undefined ? '' : decodePowerShellOutput(error.stdout);
  const marks = output.split(/\r?\n/);
  const refusal = marks.findLast(line => line.startsWith('refused:'))?.slice(8);
  if (PROBE_REFUSALS.has(refusal)) return { status: refusal };
  const seen = marks.findLast(line => line.startsWith('stage:'))?.slice(6);
  const stage = PROBE_STAGES.has(seen) ? seen : 'windows_probe';
  const status = error?.code === 'ENOENT' ? 'probe_unavailable'
    : error?.killed === true && error?.signal === 'SIGTERM' ? 'probe_timed_out' : 'probe_read_failed';
  return { status, stage };
}

/** Return derived identity only for a proven Windows UEFN listener. */
export async function readEditorRuntime(client, engine, options) {
  return editorRuntime(client, engine, options, false);
}

/** Report the exact guard's result without deriving or returning an editor identity. */
export async function checkEditorRuntimeProof(client, options) {
  return editorRuntime(client, 'uefn', options, true);
}

async function editorRuntime(client, engine, options, diagnostic) {
  const fail = status => diagnostic ? { status } : null;
  const pid = client.instance?.processId;
  if (engine !== 'uefn' || !Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return fail('editor_pid_unavailable');
  try {
    const url = new URL(assertLoopbackEpicMcpUrl(client.url));
    return await editorPortRuntime(url.hostname, Number(url.port || (url.protocol === 'https:' ? '443' : '80')),
      { ...options, expectedPid: pid }, diagnostic);
  } catch { return fail('invalid_loopback_endpoint'); }
}

/** Borrow the same identity for the editor's own Python and Verse listeners. */
export async function readEditorPortRuntime(host, port, options) {
  return editorPortRuntime(host, port, options, false);
}

async function editorPortRuntime(host, port, {
  expectedPid, platform = process.platform, run = promisify(execFile),
} = {}, diagnostic = false) {
  const fail = status => diagnostic ? { status } : null;
  if (platform !== 'win32') return fail('unsupported_platform');
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fail('invalid_loopback_endpoint');
  try {
    // Reuse the URL loopback policy. A forwarded listener is still refused by
    // the OS process-name/ownership check below.
    const endpoint = host === '::1' ? '[::1]' : host;
    if (typeof endpoint !== 'string' || !/^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(endpoint)) return fail('invalid_loopback_endpoint');
    assertLoopbackEpicMcpUrl('http://' + endpoint + ':' + port);
    const { stdout } = await run(powershellExe(process.env, platform), [
      '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(READ_EDITOR_RUNTIME, 'utf16le').toString('base64'),
    ], { env: windowsPowerShellEnv(process.env, {
      UEFN_RELAY_PID: String(expectedPid || 0), UEFN_RELAY_PORT: String(port), UEFN_RELAY_DIAG: diagnostic ? '1' : '0',
    }), encoding: 'buffer', timeout: 10_000, maxBuffer: 2048, windowsHide: true });
    const output = decodePowerShellOutput(stdout).trim();
    if (diagnostic) {
      return output.split(/\r?\n/).at(-1) === 'result:verified'
        ? { status: 'verified' } : { status: 'probe_output_unverified' };
    }
    const { pid, start_ticks, host_key } = JSON.parse(output);
    const owner = pid ?? expectedPid;
    if (!Number.isInteger(owner) || owner <= 0 || owner > 0x7fffffff ||
        (expectedPid !== undefined && owner !== expectedPid)) return fail('listener_owner_unverified');
    if (typeof start_ticks !== 'string' || !/^[1-9][0-9]{17}$/.test(start_ticks)) return fail('process_start_unverified');
    if (typeof host_key !== 'string' || !HOST_KEY.test(host_key) || host_key === EMPTY_HOST_KEY) return fail('host_identity_unverified');
    const ticks = BigInt(start_ticks);
    const startedAt = Number((ticks - 621355968000000000n) / 10_000n);
    if (startedAt <= 0) return fail('process_start_unverified');

    // Registry identity is a private local key. The digest is scoped to this process
    // creation, so it is shared across connectors without disclosing a host identifier.
    const id = createHmac('sha256', Buffer.from(host_key.replaceAll('-', ''), 'hex'))
      .update(`uefn-editor-relay-runtime/v1\0${owner}\0${start_ticks}`).digest('hex');
    const fileTime = String(ticks - 504911232000000000n);
    return { id, pid: owner, startedAt, fileTime };
  } catch (error) { return diagnostic ? probeFailure(error) : null; }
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

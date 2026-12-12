import { readFileSync } from 'node:fs';
import { runPlaytest, playtestStatus, stopPlaytest, reviewScene } from './playtest-runner.js';
import { placementProbe, reviewPlacement } from './placement-review.js';
import { projectPreflight } from './project-preflight.js';
// Outbound authenticated relay. No inbound port, provider secret or desktop sharing.
import { randomUUID, createHash } from 'node:crypto';
import { hostname, homedir } from 'node:os';
import { join, normalize } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { currentCaller } from './request-context.js';
import { currentProjectIdentity, detectProjectIdentity, findProjectFile, normalizeGuid } from './project-identity.js';
import { PlaytestHostedClient, redactEvidence } from './playtest-hosted.js';
import { editorRelayTransport } from './editor-relay-hints.js';
import { createAuthoredVerseSync } from './authored-verse-sync.js';
import { discoverEditorCapabilities, withEditorCapabilityLock } from './editor-capabilities.js';
import { EpicMcpClient } from './epic-mcp-client.js';
import { UnrealMcpClient } from './unreal-mcp-client.js';
import { editorIdentity, assertFreshEditor, bindEditorProject, islandFromEditorLogs, readEditorRuntime, validateLiveNativeTool, verifiedEditorProjectPath } from './editor-execution-guard.js';
import { nativeInputSchema, schemaSha256 } from './epic-native-tools.js';
import { withEditorRuntimeLock } from './editor-runtime-lock.js';
import { capturePlaytestFrame } from './playtest-capture.js';
import { rememberStagedEditorFrame, selectStagedEditorFrame } from './editor-frame-history.js';
import {
  assertBoundCapture, assertClientToolSupported, boundPreflightPath, clientToolsForEngine,
  editorBindingFrom, projectCaptureWindow, refusal,
} from './editor-instance-binding.js';

const remoteClientCatalog = JSON.parse(readFileSync(new URL('./data/remote-client-catalog.json', import.meta.url), 'utf8'));
const clientTools = { run_playtest: runPlaytest, playtest_status: playtestStatus, stop_playtest: stopPlaytest, review_scene: reviewScene, placement_probe: placementProbe, review_placement: reviewPlacement, project_preflight: projectPreflight, triage_project: async args => (await import('./playtest-tools.js')).triageProject(args) };
let active, starting = false;
// Set when someone stops the connector on purpose: the presence supervisor then leaves it stopped.
let stoppedByOperator = false;
const owner = () => currentCaller()?.uid || 'local-stdio';
const key = (set, tool) => `${set}\0${tool}`;
const summary = r => r ? {
  state: r.state, project_id: r.scope.project_id, org_id: r.scope.org_id, machine_id: r.machine_id,
  engine: r.engine, catalog_sha256: r.catalog_sha256, tools: r.catalog.length,
  completed: r.completed, active_call: r.activeCall || null, error: r.error, stop_requested: r.stop,
  ...(r.authoredVerseStatus ? { authored_verse_sync: r.authoredVerseStatus } : {}),
  ...(r.coordinated ? { editor_dispatch_coordinated: true } : {}),
} : { state: 'stopped' };

export function localEditorAlertTarget() {
  if (currentCaller() || active?.owner !== owner() || active.state !== 'running'
    || active.engine !== 'uefn' || active.stop || !active.localProjectPath) return null;
  return { scope: active.scope, projectPath: active.localProjectPath };
}

/** Local log delivery borrows the registered editor, machine and signed caller. */
export async function localEditorLogAuthority(routing, matchesRegistration) {
  const r = active;
  const current = () => active === r && r?.state === 'running' && !r.stop;
  if (currentCaller() || !current() || r.owner !== owner() || r.engine !== 'uefn'
      || !r.runtime || !r.localProjectPath || !r.matchesRegistration
      || r.machine_id !== routing.machine_id || r.scope.org_id !== routing.org_id
      || r.scope.project_id !== routing.project_id) return null;
  const projectFile = findProjectFile(r.localProjectPath);
  if (!projectFile) return null;
  return { ...r.scope, session: r.session_nonce, projectFile, startedAt: r.runtime.startedAt, verify: async () => {
    if (!current() || !await matchesRegistration(r.matchesRegistration) || !current()) return false;
    await assertDispatchRuntime(r, r.runDeps.runtimeProbe);
    return current();
  } };
}

export function editorRelayStatus() { if (active && active.owner !== owner()) throw new Error('relay_caller_mismatch'); return summary(active); }
export function relayIdleForPresenceUpdate() {
  return !starting && (!active || (active.state === 'stopped' || active.state === 'failed')
    && !active.activeCall && !active.authoredVerseWorking);
}

// Desktop maintenance only drains the resident's own supervised connector.
export function parkEditorRelayForDesktopMaintenance() {
  if (relayIdleForPresenceUpdate()) return true;
  if (starting || active?.state !== 'running' || active.stop || !active.runDeps.supervised ||
      active.owner !== owner() || active.activeCall || active.authoredVerseWorking ||
      !active.transport?.closeIfIdle()) return false;
  active.stop = true;
  return true;
}

/** A confirmed local UEFN exit may drain the idle supervised connector until the next open. */
export function retireClosedEditorRelay() {
  if (active?.engine === 'uefn') parkEditorRelayForDesktopMaintenance();
}

export function stopEditorRelay() {
  if (active && active.owner !== owner()) throw new Error('relay_caller_mismatch');
  if (active) {
    active.stop = true;
    active.transport?.close();
  }
  stoppedByOperator = true;
  return summary(active);
}

export function relayCatalog(discovery) {
  if (!discovery?.ok) throw new Error('complete_live_editor_catalog_required');
  // More toolsets than one read takes. Waiting does not change that, so it has its own code.
  if (discovery.catalog?.truncated) throw new Error('live_editor_catalog_truncated');
  const catalog = [];
  for (const set of discovery.catalog.toolsets || []) {
    if (!set.described) throw new Error('complete_live_editor_schemas_required');
    for (const tool of set.tools || []) {
      const name = tool.name.startsWith(`${set.name}.`) ? tool.name.slice(set.name.length + 1) : tool.name;
      if (!tool.inputSchema || tool.inputSchema.type !== 'object') throw new Error('native_tool_input_schema_required');
      catalog.push({ toolset: set.name, tool: name, inputSchema: tool.inputSchema });
    }
  }
  if (!catalog.length || catalog.length > 2048 || new Set(catalog.map(t => key(t.toolset,t.tool))).size !== catalog.length) throw new Error('invalid_editor_relay_catalog');
  return catalog;
}

export async function startEditorRelay(args = {}, deps = {}) {
  if (starting || active?.state === 'running') throw new Error('editor_relay_already_running');
  if (!args.project_id) throw new Error('project_id_required');
  starting = true;
  if (!deps.supervised) stoppedByOperator = false;
  try {
    const engine = args.engine || 'uefn';
    if (!['uefn','unreal'].includes(engine)) throw new Error('invalid_editor_engine');
    const client = deps.client || new (engine === 'uefn' ? EpicMcpClient : UnrealMcpClient)({ url: args.url, timeoutMs: 120000 });
    const discovery = await (deps.discover || discoverEditorCapabilities)({ engine, url: client.url, refresh: true, maxToolsets: 256 }, { clientFactory: () => client });
    const nativeCatalog = relayCatalog(discovery);
    const catalog = [...nativeCatalog, ...clientToolsForEngine(remoteClientCatalog.tools, engine).map(tool => ({ toolset: 'UEFNMCP.Client', tool: tool.name, inputSchema: tool.inputSchema }))];
    const machine_id = args.machine_id || hostname();
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(machine_id)) throw new Error('invalid_machine_id');
    const hosted = deps.hosted || new PlaytestHostedClient();
    await client.connect();
    const identity = editorIdentity(client);
    if (editorIdentity({ ...discovery.identity }) !== identity) throw new Error('editor_instance_changed_during_registration');
    const runtime = await readEditorRuntime(client, engine, deps.runtimeProbe);
    let localProjectPath;
    const pathProof = runtime ? { started: async () => runtime.startedAt } : {};
    const scope = await bindEditorProject(client, hosted, args, {
      ...pathProof, onVerifiedPath: path => { localProjectPath = path; },
    });
    const session_nonce = randomUUID();
    const registrationArgs = {
      ...scope, machine_id, session_nonce, catalog, ...(runtime ? { editor_runtime_id: runtime.id } : {}),
    };
    const { registered, matchesRegistration } = hosted.registerEditorRelay
      ? await hosted.registerEditorRelay(registrationArgs)
      : { registered: await hosted.call('editor_relay_register', registrationArgs) };
    const r = {
      requested: String(args.project_id), scope, hosted, client, identity, engine, catalog, machine_id, session_nonce,
      catalog_sha256: registered.catalog_sha256, owner: owner(), state: 'running', completed: 0, stop: false,
      allowed: new Set(catalog.map(t => key(t.toolset, t.tool))),
      runtime, localProjectPath, pathProof, matchesRegistration, runDeps: deps, coordinated: Boolean(runtime && registered.editor_dispatch_coordinated === true),
    };
    if (engine === 'uefn' && localProjectPath && secureVerseEndpoint(hosted.url)
        && typeof registered.actor_uid === 'string' && registered.actor_uid && registered.actor_uid !== 'beta') {
      const env = deps.env || process.env;
      r.authoredVerseTick = createAuthoredVerseSync({
        binding: { ...scope, machine_id, session_nonce, actor_uid: registered.actor_uid, projectPath: localProjectPath },
        hosted,
        cacheDir: join(env.LOCALAPPDATA || homedir(), 'uefn-mcp', 'authored-verse-sync'),
        onStatus: value => { r.authoredVerseStatus = value; },
        verify: () => withEditorCapabilityLock(client.url, () => lockDispatchRuntime(r, deps, async () => {
          if (active !== r || r.stop || r.state !== 'running'
              || env.UEFN_MACHINE_PRESENCE === '0' || env.UEFN_HOSTED_EDITOR_RELAY === '0') return false;
          await assertFreshEditor(client, identity);
          await assertDispatchRuntime(r, deps.runtimeProbe);
          const now = await verifiedEditorProjectPath(client, pathProof);
          const comparable = value => process.platform === 'win32' ? normalize(value).toLowerCase() : normalize(value);
          return now && comparable(now) === comparable(localProjectPath) && active === r && !r.stop;
        })),
      });
    }
    active = r;
    r.task = runRelay(r, deps).catch(error => { r.state = 'failed'; r.error = redactEvidence(error.message); })
      .finally(() => r.transport?.close());
    return summary(r);
  } finally { starting = false; }
}

function secureVerseEndpoint(url) {
  try {
    const endpoint = new URL(url);
    return endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password && /^\/mcp\/?$/.test(endpoint.pathname);
  } catch { return false; }
}

async function assertDispatchRuntime(r, probe) {
  if (!r.runtime) return;
  const runtime = await readEditorRuntime(r.client, r.engine, probe);
  if (runtime?.id !== r.runtime.id) throw new Error('native_editor_identity_changed');
}

function lockDispatchRuntime(r, deps, dispatch) {
  return r.runtime ? (deps.withRuntimeLock || withEditorRuntimeLock)(r.runtime.id, dispatch) : dispatch();
}

async function runRelay(r, deps) {
  const scope = { ...r.scope, machine_id: r.machine_id, session_nonce: r.session_nonce };
  const claimed = new Map();
  const transport = r.transport = editorRelayTransport({
    ...deps.transportClock,
    openSocket: () => r.hosted.openEditorRelayNotifications?.(scope),
    poll: () => r.hosted.call('editor_relay_poll', scope),
    complete: data => r.hosted.call('editor_relay_complete', { ...scope, ...data }),
  });
  transport.start();
  while (!r.stop) {
    const command = await transport.next();
    if (!command) break;
    if (typeof command.call_id !== 'string' || !command.call_id ||
        typeof command.dispatch_token !== 'string' || !command.dispatch_token) throw new Error('invalid_editor_relay_claim');
    if (claimed.has(command.call_id)) {
      if (claimed.get(command.call_id) !== command.dispatch_token) throw new Error('duplicate_editor_relay_claim');
      continue;
    }
    claimed.set(command.call_id, command.dispatch_token);
    r.activeCall = command.call_id;
    let status = 'error', result, heartbeat, dispatched = false;
    try {
      if (r.stop) throw new Error('connector_stopped_before_dispatch');
      if (!r.allowed.has(key(command.toolset,command.tool)) || command.catalog_sha256 !== r.catalog_sha256) throw new Error('live_catalog_mismatch');
      if (!command.arguments || typeof command.arguments !== 'object' || Array.isArray(command.arguments)) throw new Error('invalid_native_arguments');
      const registered = r.catalog.find(tool => key(tool.toolset, tool.tool) === key(command.toolset, command.tool));
      if (schemaSha256(registered.inputSchema) !== command.schema_sha256) throw new Error('native_capability_schema_changed');
      // Heartbeat never claims work while a bounded editor call is in progress.
      heartbeat = setInterval(() => {
        if (!transport.online) void r.hosted.call('editor_relay_poll', { ...scope, heartbeat_only: true }).catch(() => {});
      }, 20_000);
      let raw;
      if (command.toolset === 'UEFNMCP.Client') {
        await withEditorCapabilityLock(r.client.url, () => assertFreshEditor(r.client, r.identity));
        const parsed = nativeInputSchema(registered.inputSchema).parse(command.arguments);
        const binding = editorBindingFrom(r);
        assertClientToolSupported(r.engine, command.tool);
        const callDeps = { editorBinding: binding, runEditorPython: deps.runEditorPython, capture: deps.capturePlaytestFrame, hosted: deps.reviewHosted };
        if (command.tool === 'review_scene' || command.tool === 'run_playtest' || command.tool === 'review_placement') {
          if (parsed.source !== undefined && parsed.source !== 'uefn') throw refusal('capture_not_bound_to_editor');
          const frame = await (deps.capturePlaytestFrame || capturePlaytestFrame)({ source: 'uefn', window: projectCaptureWindow(parsed.window) });
          assertBoundCapture(frame, binding, 'uefn');
          callDeps.boundWindow = projectCaptureWindow(frame.out.window);
          parsed.source = 'uefn';
          if (command.tool === 'run_playtest') {
            callDeps.rememberEditorFrame = entry => rememberStagedEditorFrame(r, callDeps.boundWindow, entry);
          }
        }
        if (command.tool === 'project_preflight' || command.tool === 'triage_project') parsed.projectPath = boundPreflightPath(parsed.projectPath, binding);
        raw = await lockDispatchRuntime(r, deps, async () => {
          await assertDispatchRuntime(r, deps.runtimeProbe);
          if (r.stop) throw new Error('connector_stopped_before_dispatch');
          const fn = (deps.clientTools || clientTools)[command.tool];
          if (!fn) throw new Error('unsupported_client_tool');
          dispatched = true;
          return fn({ ...parsed, project_id: r.scope.project_id, ...(r.scope.org_id ? { org_id: r.scope.org_id } : {}) }, callDeps);
        });
      } else raw = await withEditorCapabilityLock(r.client.url, () => lockDispatchRuntime(r, deps, async () => {
        await assertFreshEditor(r.client, r.identity);
        await validateLiveNativeTool(r.client, command, registered.inputSchema);
        await assertDispatchRuntime(r, deps.runtimeProbe);
        if (r.stop) throw new Error('connector_stopped_before_dispatch');
        dispatched = true;
        return r.client.request('tools/call', { name: 'call_tool', arguments: { toolset_name: command.toolset, tool_name: command.tool, arguments: command.arguments } });
      }));
      status = raw?.isError ? 'error' : 'completed';
      result = redactEvidence(raw);
      const bytes = Buffer.from(JSON.stringify(result));
      if (bytes.length > 8 * 1024 * 1024) {
        const dir = join(process.env.UEFN_PLAYTEST_STATE_DIR || join(homedir(), '.uefn-mcp'), 'relay-results');
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(command.call_id)) throw new Error('invalid_call_id');
        await mkdir(dir, { recursive: true });
        const path = join(dir, `${command.call_id}.json`); await writeFile(path, bytes, { mode: 0o600 });
        result = { result_retained_locally: true, path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), note: 'Native reply exceeded hosted result cap; do not replay the operation.' };
      }
    } catch (error) {
      // A transport error may follow a successful native mutation. Preserve that ambiguity.
      status = dispatched && !error.refusedBeforeEffect ? 'uncertain' : 'error'; result = { error: redactEvidence(error.message), automatic_retry_allowed: false };
      r.stop = true; // Identity/schema/connection changes require a new explicit registration.
    } finally { if (heartbeat) clearInterval(heartbeat); }
    // Re-delivery sends only the identical receipt. The native action runs once.
    await transport.complete({ call_id: command.call_id, dispatch_token: command.dispatch_token, status, result }, () => r.stop);
    r.completed++; r.activeCall = null;
  }
  r.state = 'stopped';
}

/**
 * The project the editor has open, as the relay names it: the environment, then the
 * .uefnproject claim (GUID, island code or island name), then the island UEFN opened last.
 */
async function openProjectId({ env = process.env, identity = currentProjectIdentity, island = islandFromEditorLogs } = {}) {
  if (env.UEFN_HOSTED_PROJECT_ID) return env.UEFN_HOSTED_PROJECT_ID;
  let claim = identity();
  if (!claim) {
    const path = await island();
    claim = path ? detectProjectIdentity({ env: { UEFN_PROJECT_PATH: path }, editor: null }) : null;
  }
  return claim?.uefn_project_id || claim?.island_code || claim?.name || '';
}

const EDITOR_NOT_READY = /complete_live_editor_catalog_required|ECONNREFUSED|fetch failed|unreachable|timed? ?out/i;

/**
 * Start the hosted relay at boot. Most local islands have no GUID or island code
 * in their .uefnproject, so the island name is enough; with no identity in the
 * environment the island UEFN opened last (its log) is used. When the editor is
 * not up yet, try again every five minutes for an hour. Used only when machine
 * presence is off (UEFN_MACHINE_PRESENCE=0); presence supervises every minute instead.
 */
export async function autoStartEditorRelay({ env = process.env, identity = currentProjectIdentity, island = islandFromEditorLogs,
  start = startEditorRelay, wait = ms => new Promise(r => setTimeout(r, ms).unref?.()), retries = 12, delayMs = 300_000 } = {}) {
  if (env.UEFN_HOSTED_EDITOR_RELAY === '0') return { state: 'disabled' };
  const project_id = await openProjectId({ env, identity, island });
  if (!project_id) return { state: 'disabled', reason: 'no_project_identity' };
  for (let attempt = 0; ; attempt++) {
    try {
      return await start({ project_id, org_id: env.UEFN_HOSTED_ORG_ID, machine_id: env.UEFN_HOSTED_MACHINE_ID || hostname() }, { supervised: true });
    } catch (err) {
      if (attempt >= retries || !EDITOR_NOT_READY.test(String(err?.message || err))) throw err;
      await wait(delayMs);
    }
  }
}

/**
 * Called by machine presence every minute. Connects as soon as a UEFN project is open,
 * reconnects after the connector stopped (UEFN restarted, editor identity changed, a
 * transport failure), and reconnects when a different project is open. A connector an
 * operator stopped with stop_editor_relay stays stopped until started again by hand.
 */
export async function superviseEditorRelay(deps = {}) {
  const env = deps.env || process.env;
  if (env.UEFN_HOSTED_EDITOR_RELAY === '0') return { state: 'disabled' };
  if (stoppedByOperator) return { state: 'stopped_by_operator' };
  if (starting) return { state: 'starting' };
  // Read the open project afresh each minute: the cached claim never notices a project opened later.
  const project_id = await openProjectId({ env, identity: deps.identity || (() => currentProjectIdentity({})), island: deps.island || islandFromEditorLogs });
  if (active?.requested === project_id && active.error === 'editor_relay_session_replaced') return summary(active);
  if (active?.state === 'running' && !active.stop) {
    if (!project_id || project_id === active.requested) {
      if (project_id && env.UEFN_MACHINE_PRESENCE !== '0' && active.owner === owner() && active.authoredVerseTick && !active.authoredVerseWorking) {
        const relay = active;
        relay.authoredVerseWorking = true;
        void relay.authoredVerseTick().catch(() => {}).finally(() => { relay.authoredVerseWorking = false; });
      }
      return summary(active);
    }
    // A different project is open now: end this connector; the next minute registers the new one.
    active.stop = true;
    active.transport?.close();
    return { ...summary(active), state: 'switching_project' };
  }
  if (!project_id) return { state: 'no_project_open' };
  return startEditorRelay({ project_id, org_id: env.UEFN_HOSTED_ORG_ID, machine_id: env.UEFN_HOSTED_MACHINE_ID || hostname() }, { ...deps, supervised: true });
}

/** A private, local-only capture admission for the exact project and check-in bearer. */
export async function withTimedEditor(routing, matchesRegistration, identifyStillProject, capture) {
  const r = active;
  const current = () => r && active === r && !r.stop && r.state === 'running';
  if (currentCaller() || !current() || r.owner !== owner() || r.engine !== 'uefn'
      || !r.runtime || !r.localProjectPath || !r.matchesRegistration
      || r.machine_id !== routing.machine_id || r.scope.org_id !== routing.org_id
      || r.scope.project_id !== routing.project_id) return null;

  const onDiskGuid = path => detectProjectIdentity({ env: { UEFN_PROJECT_PATH: path }, editor: null })?.uefn_project_id;
  const guid = onDiskGuid(r.localProjectPath);
  if (!guid) return null;
  const verify = async () => {
    if (!current()) return false;
    await assertFreshEditor(r.client, r.identity);
    await assertDispatchRuntime(r, r.runDeps.runtimeProbe);
    const path = await verifiedEditorProjectPath(r.client, r.pathProof);
    const comparable = value => process.platform === 'win32' ? normalize(value).toLowerCase() : normalize(value);
    return current() && path && comparable(path) === comparable(r.localProjectPath) && onDiskGuid(path) === guid;
  };
  // Refuse closed/replaced listeners before hosted work, without refreshing the
  // shared native MCP session outside its capability lock.
  await assertDispatchRuntime(r, r.runDeps.runtimeProbe);
  if (!current() || !await matchesRegistration(r.matchesRegistration)) return null;
  const resolved = await identifyStillProject({ org_id: routing.org_id, project_id: routing.project_id });
  if (!current() || resolved?.found !== true || resolved.org_id !== routing.org_id
      || resolved.project?.canonical_id !== routing.project_id || resolved.project.merged_into
      || normalizeGuid(resolved.project.uefn_project_id) !== guid) return null;
  return withEditorCapabilityLock(r.client.url, () => lockDispatchRuntime(r, r.runDeps, async () => {
    if (!await verify()) return null;
    const frame = await capture({ pid: r.client.instance.processId, process_started: r.runtime.fileTime });
    return await verify() ? { ...frame, current } : null;
  }));
}

export async function linkEditorFrame(args) {
  if (currentCaller()) throw new Error('editor_frame_link_requires_local_stdio');
  if (args.consent !== true) throw new Error('editor_frame_link_requires_explicit_consent');
  const relay = active;
  if (!relay || relay.owner !== owner() || relay.engine !== 'uefn' || relay.stop || relay.state !== 'running') {
    throw new Error('editor_frame_link_requires_active_uefn_relay');
  }
  const { captured_at, ...selection } = selectStagedEditorFrame(relay, args);
  await withEditorCapabilityLock(relay.client.url, () => assertFreshEditor(relay.client, relay.identity));
  if (active !== relay || relay.stop || relay.state !== 'running') throw new Error('editor_frame_relay_changed');
  const { scope, machine_id, session_nonce } = relay;
  // An unconfirmed request may have committed. The operator can read the
  // private history to reconcile it. Do not forward a raw session error.
  const result = await relay.hosted.call('editor_relay_frame_link', { ...scope, ...selection, machine_id, session_nonce, consent: true })
    .catch(() => { throw new Error('editor_frame_link_unconfirmed_check_hosted_frame_list'); });
  const frame = result.frame;
  const selected = {
    ...scope, machine_id, run_id: selection.run_id, evidence_id: selection.evidence_id,
    sha256: selection.sha256, captured_at, source: 'connector-attested-playtest-evidence',
  };
  if (!frame || Object.entries(selected).some(([field, value]) => frame[field] !== value)) throw new Error('editor_frame_link_receipt_mismatch');
  const query = new URLSearchParams({ ...scope, run_id: selection.run_id });
  return {
    frame: { ...selected, evidence_path: '/portal/playtests/evidence/' + encodeURIComponent(selection.evidence_id) + '?' + query },
    replayed: result.replayed === true,
  };
}

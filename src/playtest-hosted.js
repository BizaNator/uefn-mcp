// One authenticated MCP session per run. No provider keys, no automatic replay.
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { createRequire } from 'node:module';
import { MCP_ACCEPT, MCP_PROTOCOL_VERSION, parseMcpHttpBody, pickJsonRpcResponse, resolveHostedAccessToken, resolveHostedMcpUrl } from './hosted-mcp-client.js';
import { fetchWhoami, whoamiUrlFor } from './lan-auth.js';
import { currentCaller } from './request-context.js';
import { MAX_PLAYTEST_VIDEO_BYTES, readCheckedPlaytestVideo } from './check-clip.js';
import { CLIENT_VERSION } from './client-version.js';
import { cleanHealth } from './machine-health.js';

const require = createRequire(import.meta.url);
const BASE_MACHINE_HEALTH = ['cpu_pct', 'ram_pct', 'gpu_pct', 'disk_free_gb', 'disk_total_gb', 'temp_c'];

function checkinHasScope(current, last) {
  return Boolean(current && last && current.endpoint === last.endpoint
    && current.credentialKey === last.credentialKey && current.machineId === last.machineId);
}

function healthValidationFailure(error, message) {
  return (/\bhealth\b/.test(message) && /-32602|invalid (?:arguments|params)|input validation error/i.test(message))
    || (error?.hosted?.code === 'bad_request' && message === 'Invalid PC health snapshot.');
}
function openWebSocket(url, options) {
  // Keep the existing HTTPS session usable if a client has not installed the socket dependency yet.
  const WebSocket = require('ws');
  return new WebSocket(url, options);
}

export function redactEvidence(value) {
  if (typeof value === 'string') return value
    .replace(/\bBearer\s+[^\s"'<>]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:uefn_sk_|sk-proj-|sk-)[A-Za-z0-9_-]{12,}/g, '[REDACTED]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|authorization|cookie|secret)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]');
  if (Array.isArray(value)) return value.map(redactEvidence);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, /^(?:.*[_-])?(?:token|password|secret|authorization|cookie|api[_-]?key)$/i.test(k) ? '[REDACTED]' : redactEvidence(v)]));
  return value;
}

// The structured hosted error (redacted), kept on the thrown Error as `.hosted` so callers can act
// on a code (e.g. VISL-568 identity_selection_required with candidates) instead of parsing text.
function hostedError(value) {
  let error = value?.error;
  if (error === undefined && Array.isArray(value?.content)) {
    const text = value.content.find(x => x?.type === 'text')?.text;
    if (text) { try { const parsed = JSON.parse(text); error = parsed?.error ?? parsed; } catch { error = undefined; } }
  }
  return error && typeof error === 'object' && !Array.isArray(error) ? redactEvidence(error) : undefined;
}
function hostedFailure(value) {
  const hosted = hostedError(value);
  return Object.assign(new Error(`hosted_tool_failed: ${JSON.stringify(redactEvidence(value?.error || value?.content || value)).slice(0, 500)}`), hosted ? { hosted } : {});
}

export function unwrapHostedResult(result, { preserveResultField = false } = {}) {
  if (result?.isError || result?.ok === false) throw hostedFailure(result);
  let data = result?.structuredContent;
  if (!data) {
    const text = result?.content?.find(x => x.type === 'text')?.text;
    if (text) { try { data = JSON.parse(text); } catch { throw new Error('hosted_response_not_json'); } }
  }
  data ??= result;
  if (data?.error) throw hostedFailure(data);
  return preserveResultField ? data : data?.result ?? data;
}

async function evidenceAdmissionDiagnostic(response) {
  const unknown = { message: 'Hosted evidence admission limit unavailable.' };
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json' || !response.body) {
    void response.body?.cancel().catch(() => {});
    return unknown;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4096) {
        void reader.cancel().catch(() => {});
        return unknown;
      }
      json += decoder.decode(value, { stream: true });
    }
    const { error } = JSON.parse(json + decoder.decode());
    if (error?.code !== 'payload_too_large') return unknown;
    const limit = Number.isSafeInteger(error.limit) && error.limit > 0 ? error.limit : undefined;
    const count = error.reason === 'run_evidence_count_limit' ||
      (error.reason === undefined && error.message === 'Run evidence limit reached.');
    const byteLimit = error.reason === 'run_evidence_byte_limit';
    if (!count && !byteLimit) return unknown;
    const reason = count ? 'run_evidence_count_limit' : 'run_evidence_byte_limit';
    const units = count ? 'items per run' : 'bytes per run';
    const title = count ? 'Run evidence limit reached' : 'Run evidence byte budget reached';
    const message = limit === undefined ? title + '.' : title + ' (' + limit + ' ' + units + ').';
    return { message, reason, code: 'payload_too_large', ...(limit === undefined ? {} : { limit }) };
  } catch { /* A broken diagnostic body leaves the original status authoritative. */ }
  finally { reader.releaseLock(); }
  return unknown;
}

export class PlaytestHostedClient {
  #token;
  #caller;
  #authenticatedUrl;
  #createWebSocket;
  #interactive;
  constructor({ url, fetchImpl = globalThis.fetch, auth = resolveHostedAccessToken, timeoutMs = 30_000, interactive = true, createWebSocket = openWebSocket } = {}) {
    this.#createWebSocket = createWebSocket;
    this.#interactive = interactive;
    this.url = resolveHostedMcpUrl(url); this.fetch = fetchImpl; this.auth = auth; this.timeoutMs = timeoutMs;
    this.session = undefined; this.protocol = MCP_PROTOCOL_VERSION; this.id = 1; this.ready = false;
  }
  async #authorize(interactive = false) {
    const caller = currentCaller();
    if (this.#caller) {
      // An expired or missing delegated bearer cannot borrow the owner's sign-in.
      if (!caller?.uid || caller.uid !== this.#caller.uid || !caller.token) throw new Error('hosted_caller_authentication_required');
      this.#token = caller.token;
      return;
    }
    if (caller) throw new Error('hosted_caller_mismatch');
    const auth = await this.auth({ url: this.url, oauth: { interactive } });
    if (!auth?.ok || !auth.token) throw new Error('hosted_authentication_required');
    this.#token = auth.token;
  }
  async #post(message, { refreshAuth = true, credential } = {}) {
    if (refreshAuth && !credential) await this.#authorize();
    const token = credential ? credential.token : this.#token;
    const session = credential ? credential.session : this.session;
    const response = await this.fetch(credential?.url ?? this.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: MCP_ACCEPT,
        'MCP-Protocol-Version': this.protocol, ...(session ? { 'Mcp-Session-Id': session } : {}) }, body: JSON.stringify(message) });
    if (!response.ok) throw new Error(`hosted_http_${response.status}`);
    if (!credential) this.session = response.headers.get('mcp-session-id') || this.session;
    if (message.id === undefined) { await response.body?.cancel(); return null; }
    const parsed = parseMcpHttpBody(await response.text(), response.headers.get('content-type') || '');
    const rpc = pickJsonRpcResponse(parsed, message.id);
    if (rpc?.error || !rpc || !Object.hasOwn(rpc, 'result')) throw new Error(`hosted_rpc_failed: ${JSON.stringify(redactEvidence(rpc?.error || 'missing_response')).slice(0, 300)}`);
    return rpc.result;
  }
  /** Drop the MCP session so the next call starts a new one. */
  resetSession() { this.session = undefined; this.ready = false; }
  async connect() {
    if (this.ready) return;
    this.#caller = currentCaller();
    await this.#authorize(this.#interactive);
    this.#authenticatedUrl = this.url instanceof URL ? this.url.href : String(this.url);
    const result = await this.#post({ jsonrpc: '2.0', id: this.id++, method: 'initialize', params: { protocolVersion: this.protocol, capabilities: {}, clientInfo: { name: 'uefn-mcp-playtest', version: CLIENT_VERSION } } }, { refreshAuth: false });
    this.protocol = result.protocolVersion || this.protocol;
    await this.#post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { refreshAuth: false });
    this.ready = true;
  }
  /** A hosted tool's advertised inputSchema from tools/list (cached per client), or null. */
  async toolInputSchema(name) {
    await this.connect();
    this.toolSchemas ||= new Map();
    if (this.toolSchemas.has(name)) return this.toolSchemas.get(name);
    let cursor, found = null;
    for (let page = 0; page < 10 && !found; page++) {
      const response = await this.#post({ jsonrpc: '2.0', id: this.id++, method: 'tools/list', params: cursor ? { cursor } : {} });
      const listed = response?.result ?? response;
      const tools = Array.isArray(listed?.tools) ? listed.tools : [];
      found = tools.find(tool => tool?.name === name) || null;
      cursor = listed?.nextCursor;
      if (!cursor) break;
    }
    const schema = found?.inputSchema && typeof found.inputSchema === 'object' ? found.inputSchema : null;
    this.toolSchemas.set(name, schema);
    return schema;
  }
  async call(name, args, resultOptions) {
    await this.connect();
    return unwrapHostedResult(await this.#post({ jsonrpc: '2.0', id: this.id++, method: 'tools/call', params: { name, arguments: args } }), resultOptions);
  }
  /** Bind private automatic uploads to the credential that registered this exact relay. */
  async registerEditorRelay(args) {
    await this.connect();
    await this.#authorize();
    const credential = { token: this.#token, session: this.session, url: String(this.url) };
    const registered = unwrapHostedResult(await this.#post({
      jsonrpc: '2.0', id: this.id++, method: 'tools/call', params: { name: 'editor_relay_register', arguments: args },
    }, { credential }));
    return { registered, matchesRegistration: async (url, token, identify) => {
      if (url !== credential.url) return false;
      if (token === credential.token) return true;
      return Boolean(registered.actor_uid && registered.actor_uid === await identify());
    } };
  }
  /** Use the exact check-in credential to identify and report any delivered command. */
  #checkinCompatibility;
  #expandedHealthScope;
  async checkInMachine(args, { replayPending = false, notifications, privacy, capabilityReport, editorLog, healthReport, liveView = false } = {}) {
    await this.connect();
    await this.#authorize();
    const credential = { token: this.#token, session: this.session, url: String(this.url) };
    const request = (name, fields) => this.#post({
      jsonrpc: '2.0', id: this.id++, method: 'tools/call', params: { name, arguments: fields },
    }, { credential }).then(unwrapHostedResult);
    const endpoint = new URL(credential.url);
    let account;
    const identify = async () => {
      account ??= fetchWhoami(whoamiUrlFor(credential.url), credential.token, this.fetch, this.timeoutMs);
      return (await account).uid;
    };
    const matchesRegistration = matches => matches(credential.url, credential.token, identify);
    const checkinScope = (notifications || privacy || capabilityReport || healthReport) && !this.#caller && endpoint.protocol === 'https:'
      && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash && /^\/mcp\/?$/.test(endpoint.pathname)
      ? { endpoint: credential.url, credentialKey: createHash('sha256').update(credential.token).digest('hex'), machineId: args.machine_id }
      : null;
    let acks;
    let privacyFields;
    try {
      if (checkinScope) acks = notifications?.prepare(checkinScope);
      else notifications?.stop();
    } catch { /* Keep presence independent of the local journal. */ }
    try {
      if (checkinScope) privacyFields = await privacy?.prepare(checkinScope);
      else privacy?.stop();
    } catch { /* Keep presence available if local privacy state is unavailable. */ }
    const compatibility = this.#checkinCompatibility?.endpoint === credential.url &&
      this.#checkinCompatibility.retryAt > Date.now() ? this.#checkinCompatibility : undefined;
    if (compatibility?.notices) acks = undefined;
    if (compatibility?.privacy) privacyFields = undefined;
    let inventory;
    try {
      if (checkinScope && capabilityReport && !compatibility?.inventory) {
        inventory = privacy?.allowed('capabilities') === false ? [] : capabilityReport();
      }
    } catch { /* Keep presence independent of local inventory probes. */ }
    const officialTelemetryEndpoint = !this.#caller && ['uefnmcp.com', 'verseisland.com'].includes(endpoint.hostname)
      && endpoint.protocol === 'https:' && !endpoint.port && !endpoint.username && !endpoint.password
      && !endpoint.search && !endpoint.hash && /^\/mcp\/?$/.test(endpoint.pathname);
    let logField;
    if (editorLog) {
      try {
        if (officialTelemetryEndpoint && !compatibility?.editorLog && privacy?.allowed('capabilities') !== false) {
          logField = await editorLog.prepare(matchesRegistration);
          if (privacy?.allowed('capabilities') === false) { editorLog.suspend(); logField = undefined; }
        } else editorLog.suspend();
      } catch { editorLog.suspend(); }
    }
    let health;
    let baseHealth;
    if (healthReport) {
      try {
        if (officialTelemetryEndpoint && !compatibility?.health && privacy?.allowed('capabilities') !== false) {
          const values = cleanHealth(await healthReport());
          if (privacy?.allowed('capabilities') === false) healthReport.suspend?.();
          else {
            const base = Object.fromEntries(BASE_MACHINE_HEALTH
              .filter(key => Object.hasOwn(values, key)).map(key => [key, values[key]]));
            baseHealth = Object.keys(base).length ? base : undefined;
            health = checkinHasScope(checkinScope, this.#expandedHealthScope) && Object.keys(values).length > Object.keys(base).length
              ? values : baseHealth;
          }
        } else healthReport.suspend?.();
      } catch { /* Leave a failed health sample out of the signed check-in. */ }
    }
    const { editor_log: _unscopedLog, health: _unscopedHealth, live_view: _unscopedLive, ...presenceFields } = args;
    // Live view: only the desktop app can stream, only to the official endpoint, never while this PC is paused.
    let live = Boolean(liveView) && officialTelemetryEndpoint && !compatibility?.liveView
      && privacy?.allowed('remote_commands') !== false && privacy?.allowed('stills') !== false;
    const fields = () => ({
      ...presenceFields, ...privacyFields, ...(acks === undefined ? {} : { notice_acks: acks }),
      ...(Array.isArray(inventory) ? { capabilities: inventory } : {}),
      ...(logField ? { editor_log: logField } : {}),
      ...(health ? { health } : {}),
      ...(live ? { live_view: true } : {}),
    });
    const retryLegacy = error => {
      // A strict legacy argument validator must explicitly reject the optional field before dispatch.
      const message = String(error?.hosted?.message || error?.message || '');
      const unsupportedNotices = acks !== undefined && /\bnotice_acks\b/.test(message);
      const unsupportedPrivacy = Boolean(privacyFields && /\bprivacy(?:_acks)?\b/.test(message));
      const unsupportedInventory = Array.isArray(inventory) && /\bcapabilities\b/.test(message);
      const unsupportedEditorLog = Boolean(logField) && /\beditor_log\b/.test(message)
        && /-32602|invalid (?:arguments|params)|input validation error/i.test(message);
      const unsupportedHealth = Boolean(health) && healthValidationFailure(error, message);
      const unsupportedLive = live && /\blive_view\b/.test(message);
      if (!(unsupportedNotices || unsupportedPrivacy || unsupportedInventory || unsupportedEditorLog || unsupportedHealth || unsupportedLive) ||
          !/unrecognized|unknown|unexpected|not allowed|additional propert/i.test(message)) throw error;
      this.#checkinCompatibility = { endpoint: credential.url, retryAt: Date.now() + 5 * 60_000,
        notices: Boolean(compatibility?.notices || unsupportedNotices),
        privacy: Boolean(compatibility?.privacy || unsupportedPrivacy),
        inventory: Boolean(compatibility?.inventory || unsupportedInventory),
        editorLog: Boolean(compatibility?.editorLog || unsupportedEditorLog),
        health: Boolean(compatibility?.health || unsupportedHealth),
        liveView: Boolean(compatibility?.liveView || unsupportedLive) };
      if (unsupportedLive) live = false;
      if (unsupportedNotices) acks = undefined;
      if (unsupportedPrivacy) privacyFields = undefined;
      if (unsupportedInventory) inventory = undefined;
      // Retry only a strict argument rejection that happened before dispatch.
      if (unsupportedEditorLog) { editorLog.suspend(); logField = undefined; }
      if (unsupportedHealth) { healthReport.suspend?.(); health = undefined; }
      return request('studio_machine_checkin_all', fields());
    };
    let checkin;
    try {
      checkin = await request('studio_machine_checkin_all', fields());
    } catch (error) {
      const message = String(error?.hosted?.message || error?.message || '');
      if (health && health !== baseHealth && healthValidationFailure(error, message)) {
        // A rollback can invalidate the previous check-in's explicit v2 capability. Keep the six
        // original scalars on the retry, dropping health only if the legacy tool rejects it too.
        this.#expandedHealthScope = undefined;
        health = baseHealth;
        checkin = await request('studio_machine_checkin_all', fields()).catch(retryLegacy);
      } else checkin = await retryLegacy(error);
    }
    if (healthReport && officialTelemetryEndpoint) {
      this.#expandedHealthScope = checkin?.machine_health_version === 2 ? checkinScope : undefined;
    }
    if (logField) {
      if (!checkin?.editor_log || checkin.editor_log.skipped === 'unsupported') {
        this.#checkinCompatibility = { ...this.#checkinCompatibility, endpoint: credential.url,
          retryAt: Date.now() + 5 * 60_000, editorLog: true };
        editorLog.suspend();
      } else editorLog.accept(logField, checkin.editor_log);
    }
    if (acks !== undefined) {
      void Promise.resolve().then(() => notifications.accept(checkin, checkinScope)).catch(() => {});
    }
    if (privacyFields) {
      try { await privacy.accept(checkin, checkinScope); } catch { /* Keep the check-in usable. */ }
    }
    const stillEndpoint = new URL(credential.url);
    const secureStills = !this.#caller && stillEndpoint.protocol === 'https:' && !stillEndpoint.username
      && !stillEndpoint.password && /^\/mcp\/?$/.test(stillEndpoint.pathname);
    const stillContext = !secureStills ? {} : {
      matchesRegistration,
      identifyStillProject: fields => request('project_identify', fields),
      sendStill: fields => request('studio_machine_still_upload', fields),
    };
    // A waiting live view session is for the desktop app alone; it never reaches a tool result.
    const liveSession = live && checkin?.live && typeof checkin.live === 'object' ? checkin.live : undefined;
    if (checkin && Object.hasOwn(checkin, 'live')) delete checkin.live;
    if (liveSession) stillContext.liveSession = { ...liveSession, origin: new URL(credential.url).origin };
    const ownerEndpoint = !this.#caller && checkin?.studios?.some(studio => typeof studio.operator_seat_managed === 'boolean')
      ? credential.url : undefined;
    if (!replayPending && !checkin?.studios?.some(studio => studio?.ok && studio.command?.command_id)) {
      return { checkin, ...stillContext, ...(ownerEndpoint ? { ownerEndpoint } : {}) };
    }
    try {
      const uid = await identify();
      return { checkin, ...stillContext, accountUid: uid, endpoint: credential.url, ...(ownerEndpoint ? { ownerEndpoint } : {}), report: fields => request('studio_machine_command_report', fields) };
    } catch {
      // Presence remains usable if the credential cannot authorize command execution.
      return { checkin, ...stillContext, ...(ownerEndpoint ? { ownerEndpoint } : {}) };
    }
  }
  async openEditorRelayNotifications({ org_id, project_id, machine_id, session_nonce }) {
    if (!this.ready || String(this.url) !== this.#authenticatedUrl || !this.#token) return null;
    const endpoint = new URL(this.#authenticatedUrl);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || !/^\/mcp\/?$/.test(endpoint.pathname)) return null;
    await this.#authorize();
    if (!this.ready || String(this.url) !== this.#authenticatedUrl) return null;
    const target = new URL('/mcp/editor-relay/notifications/v2', endpoint.origin);
    target.protocol = 'wss:';
    return this.#createWebSocket(target, {
      followRedirects: false, handshakeTimeout: 5000, maxPayload: 256 * 1024, perMessageDeflate: false,
      headers: {
        Authorization: `Bearer ${this.#token}`,
        'x-uefnmcp-org-id': org_id,
        'x-uefnmcp-project-id': project_id,
        'x-uefnmcp-machine-id': machine_id,
        'x-uefnmcp-session-nonce': session_nonce,
      },
    });
  }
  async upload(scope, { bytes, filename, kind = 'screenshot', contentType = 'application/octet-stream', signal }) {
    signal?.throwIfAborted();
    const video = kind === 'video';
    if (video !== (contentType === 'video/mp4')) throw new Error('evidence_video_type_mismatch');
    const maxBytes = video ? MAX_PLAYTEST_VIDEO_BYTES : 16 * 1024 * 1024;
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxBytes) throw new Error('evidence_size_invalid');
    await this.connect();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const url = new URL('/mcp-api/playtests/evidence', this.url);
    await this.#authorize();
    for (const [k, v] of Object.entries({ ...scope, filename: basename(filename), kind, sha256 })) if (v !== undefined) url.searchParams.set(k, String(v));
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const res = await this.fetch(url, { method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: { Authorization: `Bearer ${this.#token}`, 'Content-Type': contentType,
        ...(video ? { 'Content-Length': String(bytes.length) } : {}) }, body: bytes });
    if (res.status === 413) {
      const { message, ...receipt } = await evidenceAdmissionDiagnostic(res);
      throw Object.assign(new Error('evidence_upload_http_413: ' + message), { status: 413, ...receipt });
    }
    if (!res.ok) throw new Error(`evidence_upload_http_${res.status}`);
    const data = await res.json();
    if (data?.error) throw new Error('evidence_upload_failed');
    return evidenceUploadReceipt(data, sha256);
  }
}

export function evidenceUploadReceipt(body, sentSha256) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || body.result !== undefined || Object.hasOwn(body, 'r2_key')) throw new Error('evidence_upload_shape_invalid');
  const evidence = body.evidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) throw new Error('evidence_upload_shape_invalid');
  if (typeof evidence.id !== 'string' || !evidence.id) throw new Error('evidence_id_missing');
  if (typeof evidence.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(evidence.sha256)) throw new Error('evidence_sha256_missing');
  if (!Number.isInteger(body.revision)) throw new Error('evidence_revision_missing');
  if (sentSha256 && evidence.sha256 !== sentSha256) throw new Error('evidence_sha256_mismatch');
  return { ...body, revision: body.revision, evidence: { ...evidence } };
}

export async function uploadPlaytestEvidence({ project_id, org_id, run_id, client_id, path, kind = 'client_log', sha256 }, deps = {}) {
  if (!path || /(^|[\\/])\.(?:env|ssh|aws|brainmon|typesafe)|(?:token|credential|secret|password)/i.test(path)) throw new Error('private_credential_path_refused');
  const scope = { project_id, org_id, run_id, client_id };
  if (kind === 'video') {
    const clip = await readCheckedPlaytestVideo(path, sha256, { signal: deps.signal });
    return (deps.hosted || new PlaytestHostedClient()).upload(scope, {
      bytes: clip.bytes, filename: basename(path), kind, contentType: 'video/mp4', signal: deps.signal,
    });
  }
  const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.json': 'application/json', '.log': 'text/plain', '.jsonl': 'text/plain', '.txt': 'text/plain', '.csv': 'text/csv', '.utrace': 'application/octet-stream' };
  const contentType = types[extname(path).toLowerCase()];
  if (!contentType) throw new Error('unsupported_evidence_type');
  const info = await (deps.stat || stat)(path);
  if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('evidence_size_invalid');
  let bytes = await (deps.readFile || readFile)(path);
  if (contentType.startsWith('text/') || contentType === 'application/json') {
    if (contentType === 'application/json') bytes = Buffer.from(JSON.stringify(redactEvidence(JSON.parse(bytes.toString('utf8')))));
    else bytes = Buffer.from(redactEvidence(bytes.toString('utf8')));
    if (bytes.length > 256 * 1024) throw new Error('text_evidence_exceeds_256k');
  }
  return (deps.hosted || new PlaytestHostedClient()).upload(scope, { bytes, filename: basename(path), kind, contentType });
}

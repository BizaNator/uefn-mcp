// One authenticated MCP session per run. No provider keys, no automatic replay.
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { createRequire } from 'node:module';
import { MCP_ACCEPT, MCP_PROTOCOL_VERSION, parseMcpHttpBody, pickJsonRpcResponse, resolveHostedAccessToken, resolveHostedMcpUrl } from './hosted-mcp-client.js';
import { currentCaller } from './request-context.js';
import { MAX_PLAYTEST_VIDEO_BYTES, readCheckedPlaytestVideo } from './check-clip.js';

const require = createRequire(import.meta.url);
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

export function unwrapHostedResult(result) {
  if (result?.isError || result?.ok === false) throw new Error(`hosted_tool_failed: ${JSON.stringify(redactEvidence(result.error || result.content || result)).slice(0, 500)}`);
  let data = result?.structuredContent;
  if (!data) {
    const text = result?.content?.find(x => x.type === 'text')?.text;
    if (text) { try { data = JSON.parse(text); } catch { throw new Error('hosted_response_not_json'); } }
  }
  data ??= result;
  if (data?.error) throw new Error(`hosted_tool_failed: ${JSON.stringify(redactEvidence(data.error)).slice(0, 500)}`);
  return data?.result ?? data;
}

// 413 admission refusals (VISL-553, compatible with #264's message). The body is read only when it
// is small JSON; only the allowlisted quota reasons and codes are surfaced, anything else gets the
// generic message, so no server text reaches the error verbatim.
const EVIDENCE_QUOTA_REASONS = new Set(['run_evidence_count_limit', 'run_evidence_byte_limit']);
const EVIDENCE_ERROR_CODES = new Set(['payload_too_large']);
async function evidenceAdmission(response) {
  const unknown = { message: 'Hosted evidence admission limit unavailable.' };
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json' || !response.body) {
    void response.body?.cancel().catch(() => {});
    return unknown;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, json = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4096) { void reader.cancel().catch(() => {}); return unknown; }
      json += decoder.decode(value, { stream: true });
    }
    const { error } = JSON.parse(json + decoder.decode());
    const code = EVIDENCE_ERROR_CODES.has(error?.code) ? error.code : undefined;
    const reason = EVIDENCE_QUOTA_REASONS.has(error?.reason) ? error.reason : undefined;
    if (reason) return { message: reason === 'run_evidence_count_limit' ? 'Run evidence count limit reached.' : 'Run evidence byte limit reached.', reason, code };
    // The exact Studio receipt issued by the per-run RUN_MAX_EVIDENCE guard.
    if (code === 'payload_too_large' && error.message === 'Run evidence limit reached.') return { message: 'Run evidence limit reached (100 items per run).', reason: 'run_evidence_count_limit', code };
    return { ...unknown, ...(code ? { code } : {}) };
  } catch { return unknown; /* A broken diagnostic body leaves the status authoritative. */ }
  finally { reader.releaseLock(); }
}

export class PlaytestHostedClient {
  #token;
  #caller;
  #authenticatedUrl;
  #createWebSocket;
  constructor({ url, fetchImpl = globalThis.fetch, auth = resolveHostedAccessToken, timeoutMs = 30_000, createWebSocket = openWebSocket } = {}) {
    this.#createWebSocket = createWebSocket;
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
  async #post(message, { refreshAuth = true } = {}) {
    if (refreshAuth) await this.#authorize();
    const response = await this.fetch(this.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
      headers: { Authorization: `Bearer ${this.#token}`, 'Content-Type': 'application/json', Accept: MCP_ACCEPT,
        'MCP-Protocol-Version': this.protocol, ...(this.session ? { 'Mcp-Session-Id': this.session } : {}) }, body: JSON.stringify(message) });
    if (!response.ok) throw new Error(`hosted_http_${response.status}`);
    this.session = response.headers.get('mcp-session-id') || this.session;
    if (message.id === undefined) { await response.body?.cancel(); return null; }
    const parsed = parseMcpHttpBody(await response.text(), response.headers.get('content-type') || '');
    const rpc = pickJsonRpcResponse(parsed, message.id);
    if (rpc?.error || !rpc || !Object.hasOwn(rpc, 'result')) throw new Error(`hosted_rpc_failed: ${JSON.stringify(redactEvidence(rpc?.error || 'missing_response')).slice(0, 300)}`);
    return rpc.result;
  }
  async connect() {
    if (this.ready) return;
    this.#caller = currentCaller();
    await this.#authorize(true);
    this.#authenticatedUrl = this.url instanceof URL ? this.url.href : String(this.url);
    const result = await this.#post({ jsonrpc: '2.0', id: this.id++, method: 'initialize', params: { protocolVersion: this.protocol, capabilities: {}, clientInfo: { name: 'uefn-mcp-playtest', version: '1.0.0' } } }, { refreshAuth: false });
    this.protocol = result.protocolVersion || this.protocol;
    await this.#post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { refreshAuth: false });
    this.ready = true;
  }
  async call(name, args) {
    await this.connect();
    return unwrapHostedResult(await this.#post({ jsonrpc: '2.0', id: this.id++, method: 'tools/call', params: { name, arguments: args } }));
  }
  openEditorRelayNotifications({ org_id, project_id, machine_id, session_nonce }) {
    if (!this.ready || String(this.url) !== this.#authenticatedUrl || !this.#token) return null;
    const endpoint = new URL(this.#authenticatedUrl);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || !/^\/mcp\/?$/.test(endpoint.pathname)) return null;
    const target = new URL('/mcp/editor-relay/notifications', endpoint.origin);
    target.protocol = 'wss:';
    return this.#createWebSocket(target, {
      followRedirects: false, handshakeTimeout: 5000, maxPayload: 1024, perMessageDeflate: false,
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
      const { message, reason, code } = await evidenceAdmission(res);
      throw Object.assign(new Error(`evidence_upload_http_413: ${message}`), { status: 413, ...(reason ? { reason } : {}), ...(code ? { code } : {}) });
    }
    if (!res.ok) throw Object.assign(new Error(`evidence_upload_http_${res.status}`), { status: res.status });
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

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Thin Streamable HTTP MCP client for the hosted knowledge MCP (VISL-128 / VISL-432).
//
// This package is the on-machine build/compile tool. Semantic KB, corpus
// search, and metering live on the hosted /mcp — we do NOT import Vectorize
// or run a Worker here.
//
// One stdio install: HOSTED_MCP_URL defaults to https://uefnmcp.com/mcp so
// search_hosted_kb / call_hosted_mcp ride along with `node index.js`. First
// hosted call signs in via MCP OAuth 2.1 (system browser). HOSTED_MCP_KEY
// (uefn_sk_*) is a CI/override. Do not add a second mcpServers remote entry.
// Set HOSTED_MCP_URL to empty to disable.
//
// The hosted worker speaks Streamable HTTP MCP (JSON-RPC 2.0). Client-facing
// search_hosted_kb / legacy `search` map to the hosted tool search_verse_kb.
// call_hosted_mcp passes a hosted tool name through (aliases still remap).

import { CLIENT_VERSION } from './client-version.js';
import { PROJECT_HEADER, projectHeaderValue } from './project-identity.js';
import { currentCaller } from './request-context.js';
import {
  hostedMcpOauthHint,
  oauthTokenPresent,
  resolveOauthAccessToken,
  resolveOauthIssuer,
  defaultTokenStorePath,
} from './hosted-mcp-oauth.js';

export const DEFAULT_HOSTED_MCP_URL = 'https://uefnmcp.com/mcp';
export const MCP_ACCEPT = 'application/json, text/event-stream';
export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const HOSTED_SEARCH_TOOL = 'search_verse_kb';
export const STUDIO_UNREAD_ORG_ID = /^(personal_[A-Za-z0-9._-]+|org_[a-f0-9]{16,32})$/u;
const STUDIO_UNREAD_META = 'com.uefnmcp/studio-unread';

const HOSTED_TOOL_ALIASES = Object.freeze({
  search: HOSTED_SEARCH_TOOL,
  search_hosted_kb: HOSTED_SEARCH_TOOL,
});

function envOrDefault(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null) return fallback;
  return raw;
}

const DEFAULT_URL = envOrDefault('HOSTED_MCP_URL', DEFAULT_HOSTED_MCP_URL);
const DEFAULT_KEY = process.env.HOSTED_MCP_KEY || process.env.VERSE_CORTEX_KEY || '';

export function resolveHostedMcpUrl(url) {
  if (url !== undefined) return url;
  return DEFAULT_URL;
}

export function resolveHostedMcpKey(key) {
  if (key !== undefined) return key;
  return DEFAULT_KEY;
}

export function hostedMcpConfigured(url = DEFAULT_URL) {
  return Boolean(url && String(url).trim());
}

export function hostedMcpKeyPresent(key = DEFAULT_KEY) {
  return Boolean(key && String(key).trim());
}

/** Map client-facing / legacy names onto the hosted worker's tools/call name. */
export function resolveHostedToolName(tool) {
  const name = tool == null ? '' : String(tool).trim();
  if (!name) return '';
  return HOSTED_TOOL_ALIASES[name] || name;
}

export function hostedMcpHint() {
  return {
    ok: false,
    remote: true,
    configured: false,
    error: 'Hosted knowledge MCP is disabled in this client.',
    hint:
      'Set HOSTED_MCP_URL to a /mcp endpoint (default https://uefnmcp.com/mcp) ' +
      'in the same stdio MCP env as node index.js. First hosted call signs in ' +
      'via the system browser (Discord/OpenAuth). HOSTED_MCP_KEY is a CI/override. ' +
      'Do not add a second mcpServers remote entry. Local exact lookup is ' +
      'search_digest / get_symbol against the UEFN install.',
  };
}

/** @deprecated VISL-432 — default is sign-in, not paste-a-key. Kept as alias. */
export function hostedMcpKeyHint() {
  return hostedMcpOauthHint();
}

/** In-process only. No Cloudflare analytics, no disk. Resets on process exit. */
const hostedInvocations = {
  calls: 0,
  lastAt: null,
  lastTool: null,
  lastRequestedTool: null,
  lastOk: null,
  byTool: Object.create(null),
};

export function resetHostedInvocationStats() {
  hostedInvocations.calls = 0;
  hostedInvocations.lastAt = null;
  hostedInvocations.lastTool = null;
  hostedInvocations.lastRequestedTool = null;
  hostedInvocations.lastOk = null;
  hostedInvocations.byTool = Object.create(null);
}

export function recordHostedInvocation({ tool, requestedTool, ok, at } = {}) {
  const name = (tool || requestedTool || '').trim() || null;
  const requested = (requestedTool || '').trim() || name;
  hostedInvocations.calls += 1;
  hostedInvocations.lastAt = at != null ? at : Date.now();
  hostedInvocations.lastTool = name;
  hostedInvocations.lastRequestedTool = requested;
  hostedInvocations.lastOk = ok == null ? null : Boolean(ok);
  if (name) {
    hostedInvocations.byTool[name] = (hostedInvocations.byTool[name] || 0) + 1;
  }
}

export function getHostedInvocationStats(now = Date.now()) {
  const lastAt = hostedInvocations.lastAt;
  const byTool = { ...hostedInvocations.byTool };
  return {
    callsThisProcess: hostedInvocations.calls,
    lastCallAt: lastAt == null ? null : new Date(lastAt).toISOString(),
    lastCallAgeMs: lastAt == null ? null : Math.max(0, now - lastAt),
    lastTool: hostedInvocations.lastTool,
    lastRequestedTool: hostedInvocations.lastRequestedTool,
    lastOk: hostedInvocations.lastOk,
    listSkillsThisProcess: byTool.list_skills || 0,
    getSkillThisProcess: byTool.get_skill || 0,
    searchThisProcess: (byTool.search_verse_kb || 0) + (byTool.search_hosted_kb || 0) + (byTool.search || 0),
    byTool,
  };
}

const NO_HOSTED_CALLS_HINT =
  'no hosted calls this process yet — call list_skills / search_hosted_kb. Training memory is not a substitute for get_skill / search_hosted_kb. Hosted metering only moves when those tools are called.';

export function describeHostedStatus(opts = {}) {
  const stats = getHostedInvocationStats(opts.now);
  const configured = hostedMcpConfigured(opts.url);
  const keyPresent = hostedMcpKeyPresent(opts.key);
  const oauthPresent = oauthTokenPresent(opts.storePath);
  let hint;
  if (!configured) {
    hint = 'Hosted MCP is disabled. Set HOSTED_MCP_URL (default https://uefnmcp.com/mcp) then call list_skills / search_hosted_kb.';
  } else if (stats.callsThisProcess === 0) {
    hint = NO_HOSTED_CALLS_HINT;
  } else {
    hint =
      `Hosted called ${stats.callsThisProcess} time(s) this process` +
      (stats.lastTool ? ` (last ${stats.lastTool})` : '') +
      '. Prefer get_skill / search_hosted_kb over inventing playbooks. Hosted metering only moves when those tools are called.';
  }
  return {
    configured,
    oauthTokenPresent: oauthPresent,
    keyPresent,
    ...stats,
    hint,
    note:
      'In-process counters only — not Cloudflare analytics. Hosted metering only moves when list_skills / get_skill / search_hosted_kb are actually called. Training memory is not a substitute.',
  };
}

async function obtainBearer(key, {
  url,
  fetchImpl,
  oauth = {},
} = {}) {
  // LAN request: act as the caller only. Never fall back to the owner's
  // HOSTED_MCP_KEY or stored OAuth sign-in (a studio member must not act as
  // the editor owner on hosted data).
  const caller = currentCaller();
  if (caller) {
    if (caller.token) return { ok: true, token: caller.token, source: 'lan-caller' };
    return { ok: false, remote: true, error: 'LAN request carried no bearer; hosted calls need the caller\'s own uefnmcp token.' };
  }
  const resolvedKey = resolveHostedMcpKey(key);
  if (hostedMcpKeyPresent(resolvedKey)) {
    return { ok: true, token: resolvedKey, source: 'key' };
  }
  const resolve = oauth.resolveAccessToken || resolveOauthAccessToken;
  const result = await resolve({
    issuer: oauth.issuer || resolveOauthIssuer(url),
    hostedUrl: url,
    storePath: oauth.storePath,
    fetchImpl,
    interactive: oauth.interactive !== false,
    openBrowser: oauth.openBrowser,
    startLoopback: oauth.startLoopback,
    now: oauth.now,
    resource: oauth.resource || url,
  });
  if (!result?.ok) return result || hostedMcpOauthHint();
  const token = result.accessToken || result.token;
  if (!token || !String(token).trim()) return hostedMcpOauthHint();
  return { ok: true, token, source: result.source || 'oauth' };
}

/**
 * Bearer for hosted HTTP calls (shares API and /mcp).
 * HOSTED_MCP_KEY (uefn_sk_*) wins; otherwise the same OAuth 2.1 + PKCE
 * loopback path as search_hosted_kb / call_hosted_mcp. Never a Cloudflare
 * or R2 credential.
 */
export async function resolveHostedAccessToken({
  url,
  key,
  fetchImpl = globalThis.fetch,
  oauth = {},
} = {}) {
  const resolvedUrl = resolveHostedMcpUrl(url);
  if (!hostedMcpConfigured(resolvedUrl)) return hostedMcpHint();
  const auth = await obtainBearer(key, { url: resolvedUrl, fetchImpl, oauth });
  if (!auth?.ok) return auth || hostedMcpOauthHint();
  return { ...auth, url: resolvedUrl };
}

export function headerValue(headers, name) {
  if (!headers || !name) return undefined;
  if (typeof headers.get === 'function') {
    const v = headers.get(name);
    return v == null || v === '' ? undefined : String(v);
  }
  const want = String(name).toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === want && v != null && v !== '') return String(v);
  }
  return undefined;
}

export function parseSseJsonRpcMessages(text) {
  const messages = [];
  const flush = (dataLines) => {
    if (!dataLines.length) return;
    const data = dataLines.join('\n').trim();
    if (!data || data === '[DONE]') return;
    try { messages.push(JSON.parse(data)); } catch { /* ignore non-JSON SSE data */ }
  };
  let dataLines = [];
  for (const line of String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (line === '') {
      flush(dataLines);
      dataLines = [];
      continue;
    }
    if (line.startsWith(':')) continue;
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
    }
  }
  flush(dataLines);
  return messages;
}

export function parseMcpHttpBody(text, contentType = '') {
  const raw = String(text ?? '').replace(/^\uFEFF/, '');
  const trimmed = raw.trim();
  if (!trimmed) return { empty: true };
  const ct = String(contentType || '');
  const looksSse = /text\/event-stream/i.test(ct)
    || /^(?:event|data|id|retry)\s*:/m.test(trimmed);
  if (looksSse) {
    const messages = parseSseJsonRpcMessages(trimmed);
    if (messages.length) return { messages, sse: true };
  }
  try {
    return { json: JSON.parse(trimmed) };
  } catch {
    return { raw: trimmed.slice(0, 2000) };
  }
}

function idsEqual(a, b) {
  if (a === undefined || a === null || b === undefined || b === null) return false;
  return a === b || String(a) === String(b);
}

export function pickJsonRpcResponse(parsed, id) {
  const candidates = [];
  if (parsed?.json !== undefined) {
    if (Array.isArray(parsed.json)) candidates.push(...parsed.json);
    else if (parsed.json && typeof parsed.json === 'object') candidates.push(parsed.json);
  }
  if (Array.isArray(parsed?.messages)) candidates.push(...parsed.messages);

  if (id !== undefined && id !== null) {
    const match = candidates.find((m) => m && typeof m === 'object' && idsEqual(m.id, id));
    if (match) return match;
  }
  const rpc = [...candidates].reverse().find((m) => (
    m && typeof m === 'object' && (m.result !== undefined || m.error)
  ));
  return rpc || candidates[candidates.length - 1] || null;
}

function mcpHeaders({ token, sessionId, protocolVersion, url } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: MCP_ACCEPT,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (sessionId) headers['mcp-session-id'] = sessionId;
  if (protocolVersion) headers['mcp-protocol-version'] = protocolVersion;
  // Canonical project from the open .uefnproject. Never an agent-typed name.
  const project = projectHeaderValue();
  if (project) headers[PROJECT_HEADER] = project;
  // Deliberately no Origin header. This is a native stdio client, not a
  // browser, so it has no origin to declare, and the hosted worker's
  // DNS-rebinding guard rejects one: sending Origin: https://uefnmcp.com
  // gets 403 -32000 "Invalid Origin: uefnmcp.com". Omitting it returns 200.
  return headers;
}

function httpFailure(res, parsed, text, url, id) {
  const rpc = pickJsonRpcResponse(parsed, id);
  const rpcErr = rpc?.error;
  return {
    ok: false,
    remote: true,
    status: res.status,
    error: rpcErr?.message || `hosted MCP HTTP ${res.status}`,
    code: rpcErr?.code,
    body: rpc || parsed.json || parsed.raw || { raw: String(text || '').slice(0, 2000) },
    url,
  };
}

function rpcFailure(rpc, url, extra = {}) {
  const err = rpc?.error || {};
  return {
    ok: false,
    remote: true,
    error: err.message || 'hosted MCP JSON-RPC error',
    code: err.code,
    body: rpc,
    url,
    ...extra,
  };
}

function firstHostedText(result) {
  const content = result && Array.isArray(result.content) ? result.content : [];
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') return block.text;
  }
  return '';
}

/** Parse `{ error: { message, code } }` from a tool text block, or return null. */
function parseHostedErrorObject(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed.startsWith('{')) return null;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const err = parsed.error;
  if (!err || typeof err !== 'object' || Array.isArray(err)) return null;
  const message = typeof err.message === 'string' ? err.message.trim() : '';
  return {
    message: message || (err.code != null && String(err.code).trim() ? String(err.code).trim() : 'hosted MCP tool error'),
    code: err.code,
  };
}

const TRANSIENT_HOSTED_ERROR = /\b5\d\d\b|internal server error|bad gateway|gateway timeout|service unavailable/i;

function transientHostedHint(message, code) {
  const numeric = typeof code === 'number' && code >= 500 && code < 600;
  if (!numeric && !TRANSIENT_HOSTED_ERROR.test(`${message ?? ''} ${code ?? ''}`)) return undefined;
  return 'This looks like a transient hosted server error (5xx). Retry this call once.';
}

/**
 * A 200 tool result is still a failure when `isError` is set, or when its
 * first text block is JSON with an `error` object (often beside an empty
 * structuredContent). Either shape must come back as ok:false.
 */
function hostedToolResultFailure(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  const text = firstHostedText(result);
  const parsed = parseHostedErrorObject(text);
  if (result.isError !== true && !parsed) return null;
  const message = (parsed?.message || text.trim() || 'hosted MCP tool returned isError').slice(0, 2000);
  const failure = { error: message };
  if (parsed && parsed.code !== undefined && parsed.code !== null) failure.code = parsed.code;
  const hint = transientHostedHint(message, failure.code);
  if (hint) failure.hint = hint;
  return failure;
}

function isUnknownToolError(rpc) {
  const msg = rpc?.error?.message || '';
  const code = rpc?.error?.code;
  return code === -32601 || code === -32602 || /unknown tool|tool not found|not found/i.test(msg);
}

function pickHostedSearchTool(tools, exclude) {
  const names = (tools || []).map((t) => t && t.name).filter(Boolean);
  const preferred = [HOSTED_SEARCH_TOOL, 'search_hosted_kb', 'search'];
  for (const name of preferred) {
    if (names.includes(name) && name !== exclude) return name;
  }
  return names.find((n) => n !== exclude && /search.*(?:kb|verse)|verse_kb|hosted_kb/i.test(n)) || null;
}

function isSearchAlias(tool) {
  const name = tool == null ? '' : String(tool).trim();
  return Object.prototype.hasOwnProperty.call(HOSTED_TOOL_ALIASES, name);
}

function studioUnreadScope(orgId, args) {
  if (typeof orgId !== 'string' || orgId.length > 128 || !STUDIO_UNREAD_ORG_ID.test(orgId)) return;
  if (args?.org_id != null && args.org_id !== orgId) return;
  if (args?.into_org_id != null && args.into_org_id !== orgId) return;
  return orgId;
}

/** Keep the hosted result envelope while passing the unread bit as MCP metadata. */
export function formatHostedMcpToolResult(call, studioUnreadOrgId, args) {
  const upstream = call.result?._meta;
  let response = call;
  let metadata;
  if (studioUnreadOrgId && upstream && Object.hasOwn(upstream, STUDIO_UNREAD_META)) {
    const { [STUDIO_UNREAD_META]: unread, ...otherMetadata } = upstream;
    const result = { ...call.result };
    if (Object.keys(otherMetadata).length) result._meta = otherMetadata;
    else delete result._meta;
    response = { ...call, result };

    const orgId = studioUnreadScope(studioUnreadOrgId, args);
    if (call.ok && orgId && unread?.org_id === orgId && unread.unread === true) {
      metadata = { [STUDIO_UNREAD_META]: { org_id: orgId, unread: true } };
    }
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(response, null, 2) }],
    isError: !call.ok,
    ...(metadata ? { _meta: metadata } : {}),
  };
}

/**
 * POST a JSON-RPC MCP message to the hosted Streamable HTTP endpoint.
 * `fetchImpl` is injectable for tests. `oauth` injects the VISL-432 login path.
 */
export async function callHostedMcp(tool, args = {}, {
  url,
  key,
  studioUnreadOrgId,
  timeoutMs = 20_000,
  fetchImpl = globalThis.fetch,
  oauth = {},
} = {}) {
  const resolvedUrl = resolveHostedMcpUrl(url);
  if (!hostedMcpConfigured(resolvedUrl)) {
    return hostedMcpHint();
  }
  const auth = await obtainBearer(key, { url: resolvedUrl, fetchImpl, oauth });
  if (!auth.ok) return auth;
  if (!auth.token || !String(auth.token).trim()) {
    return hostedMcpOauthHint();
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, remote: true, error: 'fetch is not available in this runtime' };
  }

  const requestedTool = tool == null ? '' : String(tool).trim();
  let hostedTool = resolveHostedToolName(requestedTool);
  if (!hostedTool) {
    return { ok: false, remote: true, error: 'hosted MCP tool name is required', url: resolvedUrl };
  }

  const endpoint = String(resolvedUrl).replace(/\/$/, '');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let nextId = 1;
  let sessionId;
  let protocolVersion;
  let invocationOk = false;
  const unreadOrgId = studioUnreadScope(studioUnreadOrgId, args);

  const post = async (message, { withSession = true } = {}) => {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: mcpHeaders({
        token: auth.token,
        sessionId: withSession ? sessionId : undefined,
        protocolVersion,
        url: resolvedUrl,
      }),
      body: JSON.stringify(message),
      signal: ac.signal,
    });
    const text = await res.text();
    const contentType = headerValue(res.headers, 'content-type') || '';
    const parsed = parseMcpHttpBody(text, contentType);
    const returnedSession = headerValue(res.headers, 'mcp-session-id');
    if (returnedSession) sessionId = returnedSession;
    return { res, text, parsed, sessionId };
  };

  try {
    const initId = nextId++;
    const init = await post({
      jsonrpc: '2.0',
      id: initId,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'uefn-mcp', version: CLIENT_VERSION },
      },
    }, { withSession: false });

    if (!init.res.ok) return httpFailure(init.res, init.parsed, init.text, resolvedUrl, initId);
    const initRpc = pickJsonRpcResponse(init.parsed, initId);
    if (initRpc?.error) return rpcFailure(initRpc, resolvedUrl);
    if (initRpc?.result?.protocolVersion) {
      protocolVersion = String(initRpc.result.protocolVersion);
    } else {
      protocolVersion = MCP_PROTOCOL_VERSION;
    }

    try {
      const initialized = await post({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });
      if (initialized.res.status === 401 || initialized.res.status === 403) {
        return httpFailure(initialized.res, initialized.parsed, initialized.text, resolvedUrl);
      }
    } catch {
      // Notification is best-effort; tools/call may still succeed.
    }

    const callOnce = async (name) => {
      const callId = nextId++;
      const posted = await post({
        jsonrpc: '2.0',
        id: callId,
        method: 'tools/call',
        params: {
          name,
          arguments: args && typeof args === 'object' ? args : {},
          ...(unreadOrgId ? { _meta: { [STUDIO_UNREAD_META]: { org_id: unreadOrgId } } } : {}),
        },
      });
      return { callId, ...posted };
    };

    let call = await callOnce(hostedTool);

    if (call.res.status === 404 && sessionId) {
      sessionId = undefined;
      protocolVersion = undefined;
      const retryInitId = nextId++;
      const retryInit = await post({
        jsonrpc: '2.0',
        id: retryInitId,
        method: 'initialize',
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'uefn-mcp', version: CLIENT_VERSION },
        },
      }, { withSession: false });
      if (!retryInit.res.ok) return httpFailure(retryInit.res, retryInit.parsed, retryInit.text, resolvedUrl, retryInitId);
      const retryRpc = pickJsonRpcResponse(retryInit.parsed, retryInitId);
      if (retryRpc?.error) return rpcFailure(retryRpc, resolvedUrl);
      if (retryRpc?.result?.protocolVersion) protocolVersion = String(retryRpc.result.protocolVersion);
      else protocolVersion = MCP_PROTOCOL_VERSION;
      try {
        await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
      } catch { /* ignore */ }
      call = await callOnce(hostedTool);
    }

    if (!call.res.ok) {
      const rpc = pickJsonRpcResponse(call.parsed, call.callId);
      if (rpc && isUnknownToolError(rpc) && isSearchAlias(requestedTool)) {
        const listed = await tryResolveFromToolsList(post, nextId, resolvedUrl, hostedTool);
        nextId = listed.nextId;
        if (listed.tool && listed.tool !== hostedTool) {
          hostedTool = listed.tool;
          call = await callOnce(hostedTool);
        } else {
          return httpFailure(call.res, call.parsed, call.text, resolvedUrl, call.callId);
        }
      } else {
        return httpFailure(call.res, call.parsed, call.text, resolvedUrl, call.callId);
      }
    }

    let callRpc = pickJsonRpcResponse(call.parsed, call.callId);
    if (callRpc?.error && isUnknownToolError(callRpc) && isSearchAlias(requestedTool)) {
      const listed = await tryResolveFromToolsList(post, nextId, resolvedUrl, hostedTool);
      nextId = listed.nextId;
      if (listed.ok === false) {
        return { ok: false, remote: true, error: listed.error, url: resolvedUrl };
      }
      if (listed.tool && listed.tool !== hostedTool) {
        hostedTool = listed.tool;
        call = await callOnce(hostedTool);
        if (!call.res.ok) return httpFailure(call.res, call.parsed, call.text, resolvedUrl, call.callId);
        callRpc = pickJsonRpcResponse(call.parsed, call.callId);
      }
    }

    if (!call.res.ok) return httpFailure(call.res, call.parsed, call.text, resolvedUrl, call.callId);
    if (callRpc?.error) return rpcFailure(callRpc, resolvedUrl, { tool: hostedTool, requestedTool });
    const toolFailure = hostedToolResultFailure(callRpc?.result);
    if (toolFailure) {
      return {
        ok: false,
        remote: true,
        error: toolFailure.error,
        ...(toolFailure.code !== undefined ? { code: toolFailure.code } : {}),
        ...(toolFailure.hint ? { hint: toolFailure.hint } : {}),
        url: resolvedUrl,
        tool: hostedTool,
        requestedTool,
        authSource: auth.source,
        result: callRpc.result,
        sessionId,
      };
    }

    invocationOk = true;
    return {
      ok: true,
      remote: true,
      url: resolvedUrl,
      tool: hostedTool,
      requestedTool,
      result: callRpc?.result !== undefined ? callRpc.result : callRpc,
      authSource: auth.source,
      sessionId,
    };
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || /abort/i.test(err.message || ''));
    return {
      ok: false,
      remote: true,
      error: aborted ? `hosted MCP timed out after ${timeoutMs}ms` : (err.message || String(err)),
      url: resolvedUrl,
    };
  } finally {
    recordHostedInvocation({
      tool: hostedTool,
      requestedTool,
      ok: invocationOk,
    });
    clearTimeout(timer);
  }
}

async function tryResolveFromToolsList(post, nextId, resolvedUrl, exclude) {
  const listId = nextId++;
  try {
    const listed = await post({
      jsonrpc: '2.0',
      id: listId,
      method: 'tools/list',
      params: {},
    });
    if (!listed.res.ok) return { nextId };
    const rpc = pickJsonRpcResponse(listed.parsed, listId);
    if (rpc?.error) return { nextId };
    const tool = pickHostedSearchTool(rpc?.result?.tools, exclude);
    return { nextId, tool };
  } catch (err) {
    return {
      ok: false,
      remote: true,
      error: err.message || String(err),
      url: resolvedUrl,
      nextId,
    };
  }
}

/** Semantic / "how do I" search — always remote. Never hits local Vectorize. */
export function searchHostedKb(query, opts = {}) {
  return callHostedMcp('search_hosted_kb', { query, ...(opts.args || {}) }, opts);
}

/**
 * Optional compile-fix hint: if a key or a stored OAuth session exists, ask
 * the hosted MCP about unknown identifiers. Never opens a browser (compile
 * must stay non-interactive). Never blocks the local compile path on failure.
 */
export async function hostedHintsForCompileErrors(errors = [], opts = {}) {
  const url = resolveHostedMcpUrl(opts.url);
  const key = resolveHostedMcpKey(opts.key);
  if (!hostedMcpConfigured(url)) return null;
  if (!hostedMcpKeyPresent(key)) {
    const storePath = opts.oauth?.storePath || defaultTokenStorePath();
    if (!oauthTokenPresent(storePath)) return null;
  }
  const names = [];
  for (const e of errors) {
    const msg = (e && (e.message || e.text || e)) || '';
    const m = String(msg).match(/Unknown identifier [`']?([A-Za-z_][A-Za-z0-9_]*)/i)
      || String(msg).match(/Could not find.*?[`']([A-Za-z_][A-Za-z0-9_]*)/i);
    if (m) names.push(m[1]);
  }
  if (!names.length) return null;
  try {
    const oauth = { ...(opts.oauth || {}), interactive: false };
    return await searchHostedKb(names.slice(0, 5).join(' '), { ...opts, oauth });
  } catch {
    return null;
  }
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Minimal Streamable HTTP client for Epic's in-editor MCP (uefn-epic).
// Epic's documented default is http://127.0.0.1:8000/mcp; uefn-mcp setup
// configures the server to auto-start on http://127.0.0.1:8010/mcp.
// Same wire handling as the hosted client (src/hosted-mcp-client.js): JSON
// or SSE bodies, mcp-session-id carried after initialize. Loopback only
// (127.0.0.0/8, localhost, or [::1]), http(s) only, no auth, no redirects.
//
// Valkyrie is the internal name for Epic's UEFN MCP toolsets (Toolset Registry).
// Epic exposes those toolsets through one MCP tool, `call_tool`, with
// arguments {toolset_name, tool_name, arguments}. The reply content is JSON
// text whose `returnValue` is the toolset result. callToolset() unwraps it.

import { CLIENT_VERSION } from './client-version.js';
import { join } from 'path';
import {
  MCP_ACCEPT,
  MCP_PROTOCOL_VERSION,
  headerValue,
  parseMcpHttpBody,
  pickJsonRpcResponse,
} from './hosted-mcp-client.js';
import {
  DEFAULT_EPIC_MCP_URL,
  epicUrlFromMcpJson,
  parseEpicMcpUrl,
  resolveEpicMcpUrl,
} from './epic-mcp-settings.js';

/**
 * Host the URL parser will actually connect to. Node keeps brackets on IPv6
 * (`[::1]`) and normalizes alternate IPv4 spellings (hex, octal, 127.1) to
 * dotted decimal before this runs, so the check is the connection target.
 */
export function isLoopbackEpicHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  if (host === 'localhost') return true;
  if (host === '::1' || host === '[::1]') return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  return m.slice(1).every((oct) => {
    const n = Number(oct);
    return n >= 0 && n <= 255;
  });
}

/** Throw unless `raw` is an http(s) URL on 127.0.0.0/8, localhost, or [::1]. */
export function assertLoopbackEpicMcpUrl(raw) {
  const url = String(raw ?? '').trim();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Epic MCP URL must be loopback (127.0.0.1/localhost/::1); got ${url || '(empty)'}`);
  }
  const host = parsed.hostname || url;
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !isLoopbackEpicHost(host)) {
    throw new Error(`Epic MCP URL must be loopback (127.0.0.1/localhost/::1); got ${host}`);
  }
  return url;
}

/**
 * Resolve explicit > UEFN_EPIC_MCP_URL > island .mcp.json > default, then
 * refuse any non-loopback host. Used by every EpicMcpClient, so call_epic_mcp
 * and the other epic_url tools share one guard.
 */
export function resolveEpicClientUrl(explicit, env = process.env) {
  return assertLoopbackEpicMcpUrl(defaultEpicMcpUrl(explicit, env));
}

/** Connection failure: keep the reachability sentence and say how to turn Epic's server on. */
export function epicUnreachableMessage(url, why) {
  let port = '8010';
  let path = '/mcp';
  try {
    const parsed = parseEpicMcpUrl(url);
    port = String(parsed.port);
    path = parsed.path || '/mcp';
  } catch { /* keep the setup defaults */ }
  return `Cannot reach Epic MCP ${url} (${why}) — is UEFN open with the in-editor MCP server started? `
    + 'UEFN 43.00+: MCP settings live in Editor Settings (Start/Stop MCP controls; no per-project toggle). Current editor is 43.10. '
    + 'Before 43.00: enable "Python Editor Scripting" and "UEFN MCP Toolsets" (Project Settings > Beta Access), '
    + 'then Editor Preferences > Model Context Protocol > Auto Start Server (search "Model Context Protocol") '
    + `(setup writes this plus port ${port} / path ${path}: bAutoStartServer=True, ServerPortNumber=${port}, ServerUrlPath=${path}; relaunch UEFN after a change), `
    + `or run the console command \`ModelContextProtocol.StartServer ${port}\`. `
    + 'client_status compares Editor Preferences with island .mcp.json.';
}

/**
 * Which Epic MCP URL to talk to: explicit > UEFN_EPIC_MCP_URL > island
 * .mcp.json uefn-epic.url (UEFN_PROJECT_PATH) > http://127.0.0.1:8010/mcp.
 * Does not check loopback; EpicMcpClient does that after this resolves.
 */
export function defaultEpicMcpUrl(explicit, env = process.env) {
  if (explicit && String(explicit).trim()) return resolveEpicMcpUrl(explicit);
  if (env.UEFN_EPIC_MCP_URL && String(env.UEFN_EPIC_MCP_URL).trim()) {
    return resolveEpicMcpUrl(env.UEFN_EPIC_MCP_URL);
  }
  const island = env.UEFN_PROJECT_PATH;
  if (island) {
    try {
      const fromJson = epicUrlFromMcpJson(join(island, '.mcp.json'));
      if (fromJson) return resolveEpicMcpUrl(fromJson);
    } catch { /* fall through to the default */ }
  }
  return DEFAULT_EPIC_MCP_URL;
}

/**
 * Epic's call_tool wants toolset_name and tool_name as separate fields; a
 * fully dotted tool_name fails with a vague "not found". Epic staff moved the
 * PCG Toolset fix to v44.10 (December 17; forum 2876693). As of 4 December 2026
 * that date had not arrived. The split below is the client workaround when
 * toolset_name is absent. It is not the editor fix and was not re-tested on a
 * live UEFN editor.
 * Split "Toolset.Tool" / "ValkyrieToolset.X.Tool" on the last dot when
 * toolset_name is absent. An explicit toolset_name is left unchanged, including
 * when that name itself contains dots. A plain name, a leading or trailing dot,
 * or an empty segment is left unchanged. Whitespace around segments is trimmed.
 */
export function normalizeCallToolArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  if (typeof args.tool_name !== 'string') return args;
  const hasToolset = typeof args.toolset_name === 'string' && args.toolset_name.trim() !== '';
  if (hasToolset) return args;
  const tool = args.tool_name.trim();
  if (!tool.includes('.')) return args;
  const parts = tool.split('.').map((segment) => segment.trim());
  if (parts.some((segment) => segment === '')) return args;
  const name = parts.pop();
  const toolset = parts.join('.');
  if (!toolset || !name) return args;
  return { ...args, toolset_name: toolset, tool_name: name };
}

export class EpicMcpClient {
  /**
   * @param {{url?: string, timeoutMs?: number, fetchImpl?: Function, env?: NodeJS.ProcessEnv}} [opts]
   */
  constructor({ url, timeoutMs = 120_000, fetchImpl = globalThis.fetch, env } = {}) {
    // Loopback check covers the call arg, UEFN_EPIC_MCP_URL, and island .mcp.json.
    this.url = this.resolveUrl(url, env);
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
    this.sessionId = undefined;
    this.nextId = 1;
    this.connected = false;
  }

  /** Subclasses (UnrealMcpClient) swap the URL source; the loopback guard stays. */
  resolveUrl(explicit, env) {
    return resolveEpicClientUrl(explicit, env);
  }

  get editorRuntimeEngine() { return 'uefn'; }

  async _toolRequest(message) {
    if (message.method !== 'tools/call' || this.editorRuntimeEngine !== 'uefn' ||
        ['list_toolsets', 'describe_toolset', 'describe_toolsets'].includes(message.params?.name)) {
      return this._post(message);
    }
    // Keep the native capability lock outside this transport effect lock.
    const { withEpicEditorRuntime } = await import('./editor-execution-guard.js');
    return withEpicEditorRuntime(this, () => this._post(message));
  }

  unreachableMessage(url, why) {
    return epicUnreachableMessage(url, why);
  }

  async _post(message) {
    if (typeof this.fetchImpl !== 'function') throw new Error('fetch is not available in this runtime');
    const headers = { 'Content-Type': 'application/json', Accept: MCP_ACCEPT };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    let res;
    let text;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(message),
        signal: ac.signal,
        redirect: 'error',
      });
      text = await res.text();
    } catch (err) {
      const why = err?.name === 'AbortError' ? `timed out after ${this.timeoutMs}ms` : (err?.cause?.code || err?.message || String(err));
      throw new Error(this.unreachableMessage(this.url, why));
    } finally {
      clearTimeout(timer);
    }
    const returned = headerValue(res.headers, 'mcp-session-id');
    if (returned) this.sessionId = returned;
    const parsed = parseMcpHttpBody(text, headerValue(res.headers, 'content-type') || '');
    return { res, parsed, text };
  }

  async connect() {
    if (this.connected) return this;
    const id = this.nextId++;
    const init = await this._post({
      jsonrpc: '2.0',
      id,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'uefn-mcp', version: CLIENT_VERSION },
      },
    });
    if (!init.res.ok) throw new Error(`Epic MCP initialize HTTP ${init.res.status}: ${String(init.text || '').slice(0, 300)}`);
    const rpc = pickJsonRpcResponse(init.parsed, id);
    if (rpc?.error) throw new Error(`Epic MCP initialize: ${rpc.error.message || JSON.stringify(rpc.error)}`);
    // 43.00: Epic's server can return shared guidance in initialize.instructions.
    this.instructions = typeof rpc?.result?.instructions === 'string' ? rpc.result.instructions : '';
    this.serverInfo = rpc?.result?.serverInfo || null;
    this.protocolVersion = rpc?.result?.protocolVersion || null;
    this.serverMeta = rpc?.result?._meta || null;
    this.instance = this.serverMeta?.['com.epicgames.unrealengine/instance'] || null;
    try {
      await this._post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    } catch { /* best-effort notification */ }
    this.connected = true;
    return this;
  }

  /**
   * Call one Valkyrie toolset tool through Epic's `call_tool` and return its
   * `returnValue`. Throws on transport, JSON-RPC, isError, or a non-JSON reply.
   */
  async callToolset(toolsetName, toolName, args = {}, { raw = false } = {}) {
    await this.connect();
    const id = this.nextId++;
    const out = await this._toolRequest({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: {
        name: 'call_tool',
        arguments: { toolset_name: toolsetName, tool_name: toolName, arguments: args },
      },
    });
    const rpc = pickJsonRpcResponse(out.parsed, id);
    if (!out.res.ok && !rpc) throw new Error(`${toolName}: Epic MCP HTTP ${out.res.status}`);
    if (rpc?.error) throw new Error(`${toolName}: ${rpc.error.message || JSON.stringify(rpc.error)}`);
    const content = rpc?.result?.content || [];
    const text = content.map((c) => c?.text || '').join('');
    if (rpc?.result?.isError) throw new Error(`${toolName}: ${text.slice(0, 400)}`);
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`${toolName}: unexpected reply ${text.slice(0, 400)}`);
    }
    // raw: the parsed reply itself, for callers that must judge its exact shape.
    if (raw) return json;
    // Same contract as the proven Python client: json.loads(text).get('returnValue').
    return json && typeof json === 'object' && !Array.isArray(json) ? json.returnValue : undefined;
  }

  /** Raw MCP request to Epic (tools/list or tools/call). Returns the JSON-RPC result. */
  async request(method, params = {}) {
    await this.connect();
    const id = this.nextId++;
    const out = await this._toolRequest({ jsonrpc: '2.0', id, method, params });
    const rpc = pickJsonRpcResponse(out.parsed, id);
    if (!out.res.ok && !rpc) throw new Error(`${method}: Epic MCP HTTP ${out.res.status}`);
    if (rpc?.error) throw new Error(`${method}: ${rpc.error.message || JSON.stringify(rpc.error)}`);
    return rpc?.result;
  }
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Minimal Streamable HTTP client for Epic's in-editor MCP (uefn-epic,
// default http://127.0.0.1:8010/mcp). Same wire handling as the hosted
// client (src/hosted-mcp-client.js): JSON or SSE bodies, mcp-session-id
// carried after initialize. Loopback only, no auth.
//
// Epic exposes its Valkyrie toolsets through one MCP tool, `call_tool`, with
// arguments {toolset_name, tool_name, arguments}. The reply content is JSON
// text whose `returnValue` is the toolset result. callToolset() unwraps it.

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
  resolveEpicMcpUrl,
} from './epic-mcp-settings.js';

/**
 * Which Epic MCP URL to talk to: explicit > UEFN_EPIC_MCP_URL > island
 * .mcp.json uefn-epic.url (UEFN_PROJECT_PATH) > http://127.0.0.1:8010/mcp.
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

export class EpicMcpClient {
  /**
   * @param {{url?: string, timeoutMs?: number, fetchImpl?: Function}} [opts]
   */
  constructor({ url, timeoutMs = 120_000, fetchImpl = globalThis.fetch } = {}) {
    this.url = defaultEpicMcpUrl(url);
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
    this.sessionId = undefined;
    this.nextId = 1;
    this.connected = false;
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
      });
      text = await res.text();
    } catch (err) {
      const why = err?.name === 'AbortError' ? `timed out after ${this.timeoutMs}ms` : (err?.cause?.code || err?.message || String(err));
      throw new Error(`Cannot reach Epic MCP ${this.url} (${why}) — is UEFN open with the in-editor MCP server started?`);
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
        clientInfo: { name: 'uefn-mcp', version: '1.0.0' },
      },
    });
    if (!init.res.ok) throw new Error(`Epic MCP initialize HTTP ${init.res.status}: ${String(init.text || '').slice(0, 300)}`);
    const rpc = pickJsonRpcResponse(init.parsed, id);
    if (rpc?.error) throw new Error(`Epic MCP initialize: ${rpc.error.message || JSON.stringify(rpc.error)}`);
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
  async callToolset(toolsetName, toolName, args = {}) {
    await this.connect();
    const id = this.nextId++;
    const out = await this._post({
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
    // Same contract as the proven Python client: json.loads(text).get('returnValue').
    return json && typeof json === 'object' && !Array.isArray(json) ? json.returnValue : undefined;
  }

  /** Raw MCP request to Epic (tools/list or tools/call). Returns the JSON-RPC result. */
  async request(method, params = {}) {
    await this.connect();
    const id = this.nextId++;
    const out = await this._post({ jsonrpc: '2.0', id, method, params });
    const rpc = pickJsonRpcResponse(out.parsed, id);
    if (!out.res.ok && !rpc) throw new Error(`${method}: Epic MCP HTTP ${out.res.status}`);
    if (rpc?.error) throw new Error(`${method}: ${rpc.error.message || JSON.stringify(rpc.error)}`);
    return rpc?.result;
  }
}

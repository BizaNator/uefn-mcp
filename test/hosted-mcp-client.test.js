import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  callHostedMcp,
  headerValue,
  searchHostedKb,
  hostedMcpHint,
  hostedMcpConfigured,
  hostedMcpKeyPresent,
  describeHostedStatus,
  getHostedInvocationStats,
  resetHostedInvocationStats,
  resolveHostedMcpUrl,
  resolveHostedToolName,
  parseSseJsonRpcMessages,
  parseMcpHttpBody,
  pickJsonRpcResponse,
  DEFAULT_HOSTED_MCP_URL,
  MCP_ACCEPT,
  MCP_PROTOCOL_VERSION,
  HOSTED_SEARCH_TOOL,
} from '../src/hosted-mcp-client.js';
import {
  DEFAULT_OAUTH_ISSUER,
  PLACEHOLDER_OAUTH_CLIENT_ID,
  authorizeInteractive,
  defaultTokenStorePath,
  discoverAuthorizationServer,
  generatePkce,
  isOauthUnavailable,
  isUsableOauthClientId,
  needsDynamicClientRegistration,
  oauthUnavailableHint,
  refreshAccessToken,
  resolveClientId,
  resolveOauthAccessToken,
  resolveOauthIssuer,
  startLoopbackRedirect,
  storedRedirectMatchesLoopback,
  tokenNeedsRefresh,
  writeTokenStore,
} from '../src/hosted-mcp-oauth.js';

function tmpStore() {
  const dir = mkdtempSync(join(tmpdir(), 'uefn-oauth-'));
  return join(dir, 'hosted-mcp-oauth.json');
}

function headerBag(headers = {}) {
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [String(k).toLowerCase(), v]),
  );
  return {
    get(name) {
      const v = normalized[String(name).toLowerCase()];
      return v == null ? null : v;
    },
  };
}

function jsonRes(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headerBag({ 'content-type': 'application/json', ...headers }),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function sseRes(status, messages, headers = {}) {
  const parts = [];
  for (const msg of messages) {
    parts.push('event: message');
    parts.push(`data: ${JSON.stringify(msg)}`);
    parts.push('');
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headerBag({ 'content-type': 'text/event-stream', ...headers }),
    text: async () => `${parts.join('\n')}\n`,
  };
}

function rpcResult(id, result, headers = {}) {
  return jsonRes(200, { jsonrpc: '2.0', id, result }, { 'mcp-session-id': 'sess-test-1', ...headers });
}

function mockStreamableMcp({
  sessionId = 'sess-test-1',
  sse = false,
  onCall,
  tools = [
    { name: 'search_verse_kb', description: 'KB search' },
    { name: 'search_verse_api', description: 'API search' },
  ],
} = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, init, body });
    const respond = (id, result, status = 200) => {
      const msg = { jsonrpc: '2.0', id, result };
      const headers = { 'mcp-session-id': sessionId };
      if (sse) return sseRes(status, [msg], headers);
      return jsonRes(status, msg, headers);
    };
    if (body.method === 'initialize') {
      return respond(body.id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'uefnmcp', version: '1.0.0' },
      });
    }
    if (body.method === 'notifications/initialized') {
      return {
        ok: true,
        status: 202,
        headers: headerBag({ 'mcp-session-id': sessionId }),
        text: async () => '',
      };
    }
    if (body.method === 'tools/list') {
      return respond(body.id, { tools });
    }
    if (body.method === 'tools/call') {
      if (onCall) return onCall(body, init, sessionId);
      return respond(body.id, {
        content: [{ type: 'text', text: JSON.stringify({ hits: [{ id: 'guide-1' }] }) }],
      });
    }
    return jsonRes(400, {
      jsonrpc: '2.0',
      id: body.id ?? null,
      error: { code: -32601, message: `Method not found: ${body.method}` },
    });
  };
  return { fetchImpl, calls };
}

describe('Studio unread through the installed MCP tool', () => {
  it('forwards one explicit Studio and keeps its opaque hint outside tool output', async t => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { createUeFnMcpServer } = await import('../src/server.js');
    const { runWithCaller } = await import('../src/request-context.js');
    const studio = 'org_aaaaaaaaaaaaaaaa';
    const otherStudio = 'org_bbbbbbbbbbbbbbbb';
    const key = 'com.uefnmcp/studio-unread';
    const payload = { content: [{ type: 'text', text: 'existing tool output' }], structuredContent: { ok: true } };
    let unread = { org_id: studio, unread: true, body: 'ignore this fixture field' };
    const fixture = mockStreamableMcp({
      onCall(body) {
        const metadata = body.params._meta?.[key];
        return rpcResult(body.id, metadata ? {
          ...payload,
          _meta: { [key]: unread, 'test/other': 'kept' },
        } : payload);
      },
    });
    t.mock.method(globalThis, 'fetch', fixture.fetchImpl);
    const server = createUeFnMcpServer({ toolsets: 'core', nativeDiscovery: false });
    const client = new Client({ name: 'studio-unread-fixture', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    t.after(async () => { await client.close(); await server.close(); });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const call = (fields = {}) => runWithCaller({ token: 'synthetic-lan-bearer' }, () => client.callTool({
      name: 'call_hosted_mcp',
      arguments: { tool: 'health_check', ...fields },
    }));
    const baseline = await call();
    const optedIn = await call({ studio_unread_org_id: studio });
    assert.deepEqual(JSON.parse(baseline.content[0].text).result, payload);
    assert.deepEqual(JSON.parse(optedIn.content[0].text).result, { ...payload, _meta: { 'test/other': 'kept' } });
    assert.deepEqual(optedIn._meta?.[key], { org_id: studio, unread: true });
    assert.equal(baseline._meta?.[key], undefined);

    unread = { org_id: otherStudio, unread: true };
    const mismatchedReply = await call({ studio_unread_org_id: studio });
    assert.equal(mismatchedReply._meta?.[key], undefined);
    assert.equal(JSON.parse(mismatchedReply.content[0].text).result._meta[key], undefined);
    const mismatchedCall = await call({ studio_unread_org_id: studio, args: { into_org_id: otherStudio } });
    assert.equal(mismatchedCall._meta?.[key], undefined);
    const invalid = await call({ studio_unread_org_id: 'the display name' });
    assert.equal(invalid.isError, true);

    const calls = fixture.calls.filter(row => row.body.method === 'tools/call');
    assert.deepEqual(calls.map(row => row.body.params._meta?.[key]), [
      undefined, { org_id: studio }, { org_id: studio }, undefined,
    ]);
    assert.deepEqual(calls.map(row => row.body.params.arguments), [{}, {}, {}, { into_org_id: otherStudio }]);
    assert.ok(fixture.calls.filter(row => row.body.method !== 'tools/call').every(row => !row.body.params?._meta));
    assert.ok(fixture.calls.every(row => row.init.headers.Authorization === 'Bearer synthetic-lan-bearer'));
  });
});

const LIVE_META = {
  issuer: DEFAULT_OAUTH_ISSUER,
  authorization_endpoint: 'https://uefnmcp.com/authorize',
  token_endpoint: 'https://uefnmcp.com/token',
  registration_endpoint: 'https://uefnmcp.com/register',
  code_challenge_methods_supported: ['S256'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
};

describe('hosted MCP remote client (VISL-128 / VISL-432)', () => {
  it('defaults HOSTED_MCP_URL to https://uefnmcp.com/mcp when unset', () => {
    assert.equal(DEFAULT_HOSTED_MCP_URL, 'https://uefnmcp.com/mcp');
    assert.equal(resolveHostedMcpUrl(undefined), process.env.HOSTED_MCP_URL ?? DEFAULT_HOSTED_MCP_URL);
    assert.equal(hostedMcpConfigured(DEFAULT_HOSTED_MCP_URL), true);
    assert.equal(resolveHostedMcpUrl(''), '');
  });

  it('is a stub when HOSTED_MCP_URL is explicitly empty — no Vectorize, no local KB', async () => {
    const r = await callHostedMcp('search', { query: 'button' }, { url: '' });
    assert.equal(r.ok, false);
    assert.equal(r.remote, true);
    assert.equal(r.configured, false);
    assert.match(r.hint, /HOSTED_MCP/);
    assert.equal(hostedMcpConfigured(''), false);
    assert.equal(hostedMcpHint().ok, false);
  });

  it('maps client-facing search names onto search_verse_kb', () => {
    assert.equal(HOSTED_SEARCH_TOOL, 'search_verse_kb');
    assert.equal(resolveHostedToolName('search'), 'search_verse_kb');
    assert.equal(resolveHostedToolName('search_hosted_kb'), 'search_verse_kb');
    assert.equal(resolveHostedToolName('search_verse_kb'), 'search_verse_kb');
    assert.equal(resolveHostedToolName('search_verse_api'), 'search_verse_api');
  });

  it('parses JSON and SSE JSON-RPC MCP bodies', () => {
    const json = parseMcpHttpBody(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), 'application/json');
    assert.equal(json.json.result.ok, true);
    const sse = [
      'event: message',
      'data: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}',
      '',
      'event: message',
      'data: {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"hit"}]}}',
      '',
    ].join('\n');
    const parsed = parseMcpHttpBody(sse, 'text/event-stream');
    assert.equal(parsed.sse, true);
    assert.equal(parsed.messages.length, 2);
    assert.deepEqual(parseSseJsonRpcMessages(sse).map((m) => m.id), [1, 2]);
    assert.equal(pickJsonRpcResponse(parsed, 2).result.content[0].text, 'hit');
  });

  it('sends no Origin header — the hosted worker 403s a native client that declares one', async () => {
    let sentHeaders = null;
    await callHostedMcp('search_verse_kb', { query: 'button' }, {
      url: 'https://uefnmcp.com/mcp',
      key: 'uefn_sk_secret',
      fetchImpl: async (_u, init) => {
        sentHeaders = init.headers;
        return { ok: true, status: 200, text: async () => '{"jsonrpc":"2.0","id":1,"result":{}}' };
      },
    });
    assert.ok(sentHeaders, 'expected a request');
    assert.equal(headerValue(sentHeaders, 'origin'), undefined);
  });

  it('HOSTED_MCP_KEY override still POSTs Bearer uefn_sk and skips OAuth', async () => {
    let oauthCalls = 0;
    const { fetchImpl, calls } = mockStreamableMcp();
    const r = await searchHostedKb('how do I wire a button', {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_secret',
      fetchImpl,
      oauth: {
        resolveAccessToken: async () => {
          oauthCalls += 1;
          throw new Error('OAuth must not run when HOSTED_MCP_KEY is set');
        },
      },
    });
    assert.equal(r.ok, true);
    assert.equal(r.remote, true);
    assert.equal(r.authSource, 'key');
    assert.equal(oauthCalls, 0);
    assert.equal(calls[0].url, 'https://verseisland.example/mcp');
    const init = calls.find((c) => c.body.method === 'initialize');
    const notify = calls.find((c) => c.body.method === 'notifications/initialized');
    const toolCall = calls.find((c) => c.body.method === 'tools/call');
    assert.ok(init, 'must initialize first');
    assert.ok(notify, 'must send notifications/initialized');
    assert.ok(toolCall, 'must tools/call after initialize');
    assert.equal(init.body.jsonrpc, '2.0');
    assert.equal(init.body.params.protocolVersion, MCP_PROTOCOL_VERSION);
    assert.equal(init.body.tool, undefined);
    assert.equal(toolCall.body.tool, undefined);
    assert.equal(toolCall.body.method, 'tools/call');
    assert.equal(toolCall.body.params.name, 'search_verse_kb');
    assert.equal(toolCall.body.params.arguments.query, 'how do I wire a button');
    assert.equal(toolCall.init.headers.Accept, MCP_ACCEPT);
    assert.match(toolCall.init.headers.Authorization, /Bearer uefn_sk_secret/);
    assert.equal(toolCall.init.headers['mcp-session-id'], 'sess-test-1');
    assert.equal(init.init.headers['mcp-session-id'], undefined);
    assert.deepEqual(r.result, {
      content: [{ type: 'text', text: JSON.stringify({ hits: [{ id: 'guide-1' }] }) }],
    });
    assert.equal(r.tool, 'search_verse_kb');
    assert.equal(r.requestedTool, 'search_hosted_kb');
    assert.equal(hostedMcpKeyPresent(''), false);
    assert.equal(hostedMcpKeyPresent('uefn_sk_test'), true);
  });

  it('legacy search and search_hosted_kb both tools/call search_verse_kb', async () => {
    const a = mockStreamableMcp();
    const b = mockStreamableMcp();
    const viaLegacy = await callHostedMcp('search', { query: 'button' }, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl: a.fetchImpl,
    });
    const viaPublic = await callHostedMcp('search_hosted_kb', { query: 'button' }, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl: b.fetchImpl,
    });
    assert.equal(viaLegacy.ok, true);
    assert.equal(viaPublic.ok, true);
    assert.equal(a.calls.find((c) => c.body.method === 'tools/call').body.params.name, 'search_verse_kb');
    assert.equal(b.calls.find((c) => c.body.method === 'tools/call').body.params.name, 'search_verse_kb');
  });

  it('call_hosted_mcp passes through a hosted tool name', async () => {
    const { fetchImpl, calls } = mockStreamableMcp({
      onCall: (body) => rpcResult(body.id, { content: [{ type: 'text', text: 'api-hit' }] }),
    });
    const r = await callHostedMcp('search_verse_api', { query: 'CreativeProp' }, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl,
    });
    assert.equal(r.ok, true);
    assert.equal(r.tool, 'search_verse_api');
    assert.equal(r.requestedTool, 'search_verse_api');
    const toolCall = calls.find((c) => c.body.method === 'tools/call');
    assert.equal(toolCall.body.params.name, 'search_verse_api');
    assert.equal(toolCall.body.params.arguments.query, 'CreativeProp');
    assert.equal(r.result.content[0].text, 'api-hit');
  });

  it('parses SSE event-stream tools/call responses and follows mcp-session-id', async () => {
    const { fetchImpl, calls } = mockStreamableMcp({ sse: true, sessionId: 'sse-session-9' });
    const r = await searchHostedKb('button', {
      url: 'https://uefnmcp.com/mcp',
      key: 'uefn_sk_test',
      fetchImpl,
    });
    assert.equal(r.ok, true);
    assert.equal(r.sessionId, 'sse-session-9');
    const toolCall = calls.find((c) => c.body.method === 'tools/call');
    assert.equal(toolCall.init.headers.Accept, MCP_ACCEPT);
    assert.equal(toolCall.init.headers['mcp-session-id'], 'sse-session-9');
    assert.equal(r.result.content[0].type, 'text');
  });

  it('falls back to tools/list when the mapped search tool is unknown', async () => {
    let callCount = 0;
    const { fetchImpl, calls } = mockStreamableMcp({
      tools: [{ name: 'verse_kb_search', description: 'KB' }],
      onCall: (body) => {
        callCount += 1;
        if (body.params.name === 'search_verse_kb') {
          return jsonRes(400, {
            jsonrpc: '2.0',
            id: body.id,
            error: { code: -32602, message: 'Unknown tool: search_verse_kb' },
          }, { 'mcp-session-id': 'sess-test-1' });
        }
        return rpcResult(body.id, { content: [{ type: 'text', text: 'recovered' }] });
      },
    });
    const r = await callHostedMcp('search', { query: 'x' }, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl,
    });
    assert.equal(r.ok, true);
    assert.ok(calls.some((c) => c.body.method === 'tools/list'));
    const names = calls.filter((c) => c.body.method === 'tools/call').map((c) => c.body.params.name);
    assert.deepEqual(names, ['search_verse_kb', 'verse_kb_search']);
    assert.equal(r.tool, 'verse_kb_search');
    assert.equal(r.result.content[0].text, 'recovered');
    assert.equal(callCount, 2);
  });

  it('missing key triggers the OAuth path (mock) and POSTs the MCP access token', async () => {
    const { fetchImpl, calls } = mockStreamableMcp();
    let oauthOpts = null;
    const r = await callHostedMcp('search', { query: 'button' }, {
      url: DEFAULT_HOSTED_MCP_URL,
      key: '',
      fetchImpl,
      oauth: {
        resolveAccessToken: async (opts) => {
          oauthOpts = opts;
          return { ok: true, accessToken: 'mcp_at_from_oauth', source: 'authorize' };
        },
      },
    });
    assert.equal(r.ok, true);
    assert.ok(oauthOpts, 'OAuth resolveAccessToken must run when the key is missing');
    assert.equal(oauthOpts.issuer, DEFAULT_OAUTH_ISSUER);
    assert.ok(calls.length >= 2);
    for (const c of calls) {
      assert.match(c.init.headers.Authorization, /Bearer mcp_at_from_oauth/);
    }
    assert.equal(r.authSource, 'authorize');
    const toolCall = calls.find((c) => c.body.method === 'tools/call');
    assert.equal(toolCall.body.params.name, 'search_verse_kb');
  });

  it('does not POST an empty key when OAuth is not live (503 / KV)', async () => {
    const posts = [];
    const storePath = join(mkdtempSync(join(tmpdir(), 'oauth-unavailable-')), 'absent.json');
    const kvBody = {
      error: {
        code: 'oauth_kv_missing',
        message: 'OAUTH_KV is not bound. Create it with: npx wrangler kv namespace create OAUTH_KV',
      },
    };
    const r = await callHostedMcp('search', { query: 'button' }, {
      url: DEFAULT_HOSTED_MCP_URL,
      key: '',
      oauth: { storePath, interactive: false },
      fetchImpl: async (url, init) => {
        if (String(url).includes('/mcp') && init?.method === 'POST') {
          posts.push(url);
          throw new Error('must not POST to /mcp without a token');
        }
        return jsonRes(503, kvBody);
      },
    });
    assert.equal(r.ok, false);
    assert.equal(r.oauth, true);
    assert.equal(r.status, 503);
    assert.match(r.error, /not live/i);
    assert.match(r.hint, /OAUTH_KV/);
    assert.match(r.hint, /127\.0\.0\.1/);
    assert.match(r.hint, /HOSTED_MCP_KEY/);
    assert.doesNotMatch(r.hint || '', /paste your uefn_sk/i);
    assert.equal(posts.length, 0);
    assert.equal(isOauthUnavailable(503, kvBody), true);
    assert.match(oauthUnavailableHint(503, kvBody).hint, /Do not POST an empty Bearer key/);
  });

  it('surfaces JSON-RPC -32600 from a 400 body without throwing', async () => {
    const r = await callHostedMcp('search_verse_kb', { query: 'x' }, {
      url: 'https://uefnmcp.com/mcp',
      key: 'uefn_sk_test',
      fetchImpl: async () => jsonRes(400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Bad Request: the request body is not a valid JSON-RPC message' },
      }),
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.equal(r.code, -32600);
    assert.match(r.error, /not a valid JSON-RPC message/);
  });

  it('surfaces HTTP errors from the hosted /mcp without throwing', async () => {
    const r = await callHostedMcp('search', {}, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl: async () => jsonRes(503, 'nope'),
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 503);
  });

  it('returns ok:false with the message when the hosted result is isError', async () => {
    const text = JSON.stringify({ error: { code: 'tool_error', message: '8004: Internal server error' } });
    const { fetchImpl } = mockStreamableMcp({
      onCall: (body) => rpcResult(body.id, {
        isError: true,
        structuredContent: {},
        content: [{ type: 'text', text }],
      }),
    });
    const r = await callHostedMcp('get_skill', { id: 'uefn-welcome' }, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl,
    });
    assert.equal(r.ok, false);
    assert.equal(r.remote, true);
    assert.equal(r.error, '8004: Internal server error');
    assert.equal(r.code, 'tool_error');
    assert.match(r.hint, /retry this call once/i);
    assert.equal(r.tool, 'get_skill');
    assert.equal(r.requestedTool, 'get_skill');
    assert.equal(r.url, 'https://verseisland.example/mcp');
    assert.equal(r.authSource, 'key');
    assert.deepEqual(r.result.structuredContent, {});
    assert.equal(getHostedInvocationStats().lastOk, false);
  });

  it('returns ok:false when the first text block is JSON with an error object and isError is absent', async () => {
    const text = JSON.stringify({ error: { code: 'tool_error', message: '8004: Internal server error' } });
    const { fetchImpl } = mockStreamableMcp({
      onCall: (body) => rpcResult(body.id, {
        structuredContent: {},
        content: [
          { type: 'image', data: 'AAAA', mimeType: 'image/png' },
          { type: 'text', text },
        ],
      }),
    });
    const r = await callHostedMcp('search_verse_api', { query: 'button' }, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl,
    });
    assert.equal(r.ok, false);
    assert.equal(r.error, '8004: Internal server error');
    assert.equal(r.code, 'tool_error');
    assert.match(r.hint, /5xx/);
    assert.match(r.hint, /once/);
    assert.equal(r.tool, 'search_verse_api');
    assert.equal(r.requestedTool, 'search_verse_api');
    assert.equal(r.url, 'https://verseisland.example/mcp');
    assert.equal(r.authSource, 'key');
  });

  it('uses plain isError text as the message and does not suggest a retry', async () => {
    const { fetchImpl } = mockStreamableMcp({
      onCall: (body) => rpcResult(body.id, {
        isError: true,
        structuredContent: {},
        content: [{ type: 'text', text: 'Invalid arguments for tool compile_check: timeout: Too small' }],
      }),
    });
    const r = await callHostedMcp('compile_check', { source: 'x' }, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl,
    });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'Invalid arguments for tool compile_check: timeout: Too small');
    assert.equal(r.code, undefined);
    assert.equal(r.hint, undefined);
    assert.equal(r.tool, 'compile_check');
    assert.equal(r.requestedTool, 'compile_check');
    assert.equal(r.authSource, 'key');
  });

  it('leaves a normal hosted result ok:true, including a string error field', async () => {
    const structured = { hits: [{ id: 'guide-1' }] };
    const { fetchImpl } = mockStreamableMcp({
      onCall: (body) => rpcResult(body.id, {
        structuredContent: structured,
        content: [{ type: 'text', text: JSON.stringify(structured) }],
      }),
    });
    const okResult = await callHostedMcp('search_hosted_kb', { query: 'button' }, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl,
    });
    assert.equal(okResult.ok, true);
    assert.equal(okResult.error, undefined);
    assert.equal(okResult.code, undefined);
    assert.equal(okResult.hint, undefined);
    assert.deepEqual(okResult.result.structuredContent, structured);
    assert.equal(okResult.result.content[0].text, JSON.stringify(structured));
    assert.equal(okResult.tool, 'search_verse_kb');
    assert.equal(okResult.requestedTool, 'search_hosted_kb');
    assert.equal(okResult.url, 'https://verseisland.example/mcp');
    assert.equal(okResult.authSource, 'key');

    const stringError = mockStreamableMcp({
      onCall: (body) => rpcResult(body.id, {
        content: [{ type: 'text', text: JSON.stringify({ error: 'not-an-object', hits: [] }) }],
      }),
    });
    const stillOk = await callHostedMcp('search_verse_api', { query: 'button' }, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl: stringError.fetchImpl,
    });
    assert.equal(stillOk.ok, true);
    assert.equal(stillOk.result.content[0].text, JSON.stringify({ error: 'not-an-object', hits: [] }));
  });

  it('does not suggest a retry for a non-5xx JSON error object', async () => {
    const text = JSON.stringify({ error: { code: 'rate_limited', message: 'Daily limit reached.' } });
    const { fetchImpl } = mockStreamableMcp({
      onCall: (body) => rpcResult(body.id, {
        isError: false,
        structuredContent: {},
        content: [{ type: 'text', text }],
      }),
    });
    const r = await callHostedMcp('compile_check', { source: 'x' }, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl,
    });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'Daily limit reached.');
    assert.equal(r.code, 'rate_limited');
    assert.equal(r.hint, undefined);
    assert.equal(r.tool, 'compile_check');
    assert.equal(r.url, 'https://verseisland.example/mcp');
    assert.equal(r.authSource, 'key');
  });
});

describe('in-process hosted invocation counters', () => {
  it('starts empty and hints to call list_skills / search_hosted_kb', () => {
    resetHostedInvocationStats();
    const empty = describeHostedStatus({
      url: 'https://uefnmcp.com/mcp',
      key: '',
      storePath: join(tmpdir(), 'uefn-oauth-missing.json'),
    });
    assert.equal(empty.callsThisProcess, 0);
    assert.equal(empty.lastCallAt, null);
    assert.equal(empty.lastCallAgeMs, null);
    assert.equal(empty.oauthTokenPresent, false);
    assert.equal(empty.keyPresent, false);
    assert.match(empty.hint, /no hosted calls this process yet/);
    assert.match(empty.hint, /list_skills \/ search_hosted_kb/);
    assert.match(empty.note, /not Cloudflare analytics/);
    assert.match(empty.note, /Hosted metering only moves/);
  });

  it('records a successful tools/call and last-call age', async () => {
    resetHostedInvocationStats();
    const { fetchImpl } = mockStreamableMcp();
    const r = await callHostedMcp('list_skills', {}, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl,
    });
    assert.equal(r.ok, true);
    const now = Date.now();
    const stats = getHostedInvocationStats(now);
    assert.equal(stats.callsThisProcess, 1);
    assert.equal(stats.lastTool, 'list_skills');
    assert.equal(stats.listSkillsThisProcess, 1);
    assert.equal(stats.lastOk, true);
    assert.ok(stats.lastCallAgeMs != null && stats.lastCallAgeMs < 5_000);
    const described = describeHostedStatus({
      url: 'https://uefnmcp.com/mcp',
      key: 'uefn_sk_test',
      now,
    });
    assert.equal(described.keyPresent, true);
    assert.match(described.hint, /Hosted called 1 time/);
    assert.match(described.hint, /list_skills/);
    assert.doesNotMatch(described.hint, /no hosted calls this process yet/);
  });

  it('does not count a disabled-URL early return as a hosted call', async () => {
    resetHostedInvocationStats();
    const r = await callHostedMcp('search', { query: 'button' }, { url: '' });
    assert.equal(r.ok, false);
    assert.equal(getHostedInvocationStats().callsThisProcess, 0);
  });
});

describe('hosted MCP OAuth (VISL-432)', () => {
  it('resolves the issuer to https://uefnmcp.com and stores tokens under the user profile', () => {
    assert.equal(resolveOauthIssuer(DEFAULT_HOSTED_MCP_URL), DEFAULT_OAUTH_ISSUER);
    const store = defaultTokenStorePath({ LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' }, 'win32');
    assert.equal(store, join('C:\\Users\\dev\\AppData\\Local', 'uefn-mcp', 'hosted-mcp-oauth.json'));
    const posix = defaultTokenStorePath({ XDG_CONFIG_HOME: '/home/dev/.config' }, 'linux');
    assert.equal(posix, join('/home/dev/.config', 'uefn-mcp', 'hosted-mcp-oauth.json'));
    assert.doesNotMatch(posix, /\/workspace\//);
  });

  it('generates S256 PKCE verifier/challenge', () => {
    const pkce = generatePkce();
    assert.equal(pkce.method, 'S256');
    assert.match(pkce.verifier, /^[A-Za-z0-9_-]+$/);
    assert.ok(pkce.verifier.length >= 32);
    assert.equal(pkce.challenge.length, 43);
    assert.notEqual(pkce.verifier, pkce.challenge);
  });

  it('discovers /.well-known/oauth-authorization-server', async () => {
    const urls = [];
    const r = await discoverAuthorizationServer(DEFAULT_OAUTH_ISSUER, {
      fetchImpl: async (url) => {
        urls.push(url);
        return jsonRes(200, LIVE_META);
      },
    });
    assert.equal(r.ok, true);
    assert.equal(urls[0], 'https://uefnmcp.com/.well-known/oauth-authorization-server');
    assert.equal(r.metadata.token_endpoint, LIVE_META.token_endpoint);
  });

  it('refreshes an expired access token silently and persists the rotation', async () => {
    const storePath = tmpStore();
    writeTokenStore(storePath, {
      issuer: DEFAULT_OAUTH_ISSUER,
      client_id: 'dyn-refresh-1',
      redirect_uri: 'http://127.0.0.1:11111/callback',
      access_token: 'old_at',
      refresh_token: 'old_rt',
      expires_at: Date.now() - 5_000,
    });
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      if (String(url).includes('.well-known')) return jsonRes(200, LIVE_META);
      if (String(url).includes('/token')) {
        const body = String(init.body);
        assert.match(body, /grant_type=refresh_token/);
        assert.match(body, /refresh_token=old_rt/);
        assert.match(body, /client_id=dyn-refresh-1/);
        return jsonRes(200, {
          access_token: 'new_at',
          refresh_token: 'new_rt',
          expires_in: 3600,
          token_type: 'Bearer',
        });
      }
      throw new Error(`unexpected ${url}`);
    };
    const r = await resolveOauthAccessToken({
      issuer: DEFAULT_OAUTH_ISSUER,
      storePath,
      fetchImpl,
      interactive: false,
      hostedUrl: DEFAULT_HOSTED_MCP_URL,
    });
    assert.equal(r.ok, true);
    assert.equal(r.accessToken, 'new_at');
    assert.equal(r.source, 'refresh');
    const stored = JSON.parse(readFileSync(storePath, 'utf8'));
    assert.equal(stored.access_token, 'new_at');
    assert.equal(stored.refresh_token, 'new_rt');
    assert.ok(stored.expires_at > Date.now());
    assert.equal(calls.some((c) => String(c.url).includes('/authorize')), false);
  });

  it('uses the token another process just rotated instead of asking for a new sign-in', async () => {
    const storePath = tmpStore();
    const base = { issuer: DEFAULT_OAUTH_ISSUER, client_id: 'dyn-race-1', redirect_uri: 'http://127.0.0.1:11111/callback' };
    writeTokenStore(storePath, { ...base, access_token: 'old_at', refresh_token: 'old_rt', expires_at: Date.now() - 5_000 });
    const fetchImpl = async (url, init) => {
      if (String(url).includes('.well-known')) return jsonRes(200, LIVE_META);
      if (String(url).includes('/token')) {
        // The other process (the background presence) won the refresh a moment earlier.
        writeTokenStore(storePath, { ...base, access_token: 'their_at', refresh_token: 'their_rt', expires_at: Date.now() + 3_600_000 });
        assert.match(String(init.body), /refresh_token=old_rt/);
        return jsonRes(400, { error: 'invalid_grant' });
      }
      throw new Error(`unexpected ${url}`);
    };
    const r = await resolveOauthAccessToken({ issuer: DEFAULT_OAUTH_ISSUER, storePath, fetchImpl, interactive: false, hostedUrl: DEFAULT_HOSTED_MCP_URL });
    assert.equal(r.ok, true);
    assert.equal(r.accessToken, 'their_at');
  });

  it('uses a still-valid stored access token without hitting the token endpoint', async () => {
    const storePath = tmpStore();
    writeTokenStore(storePath, {
      access_token: 'fresh_at',
      refresh_token: 'rt',
      expires_at: Date.now() + 3_600_000,
    });
    let fetches = 0;
    const r = await resolveOauthAccessToken({
      issuer: DEFAULT_OAUTH_ISSUER,
      storePath,
      fetchImpl: async () => { fetches += 1; throw new Error('no network'); },
      interactive: false,
    });
    assert.equal(r.ok, true);
    assert.equal(r.accessToken, 'fresh_at');
    assert.equal(r.source, 'store');
    assert.equal(fetches, 0);
    assert.equal(tokenNeedsRefresh({ access_token: 'x', expires_at: Date.now() + 120_000 }), false);
    assert.equal(tokenNeedsRefresh({ access_token: 'x', expires_at: Date.now() - 1 }), true);
  });

  it('runs PKCE authorize + token exchange on first login (mocked browser + loopback)', async () => {
    const storePath = tmpStore();
    let authorizeUrl;
    const fetchImpl = async (url, init) => {
      if (String(url).includes('.well-known')) return jsonRes(200, LIVE_META);
      if (String(url).includes('/register')) {
        return jsonRes(201, { client_id: 'dyn-client-1' });
      }
      if (String(url).includes('/token')) {
        const body = String(init.body);
        assert.match(body, /grant_type=authorization_code/);
        assert.match(body, /code=authcode/);
        assert.match(body, /code_verifier=/);
        assert.match(body, /client_id=dyn-client-1/);
        assert.match(body, /redirect_uri=http%3A%2F%2F127\.0\.0\.1%3A54321%2Fcallback/);
        return jsonRes(200, {
          access_token: 'first_at',
          refresh_token: 'first_rt',
          expires_in: 3600,
          token_type: 'Bearer',
        });
      }
      throw new Error(`unexpected ${url}`);
    };
    const r = await resolveOauthAccessToken({
      issuer: DEFAULT_OAUTH_ISSUER,
      storePath,
      fetchImpl,
      hostedUrl: DEFAULT_HOSTED_MCP_URL,
      openBrowser: async (url) => { authorizeUrl = url; },
      startLoopback: async () => ({
        port: 54321,
        redirectUri: 'http://127.0.0.1:54321/callback',
        waitForCode: async () => {
          const u = new URL(authorizeUrl);
          assert.equal(u.searchParams.get('response_type'), 'code');
          assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
          assert.ok(u.searchParams.get('code_challenge'));
          assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:54321/callback');
          return { code: 'authcode', state: u.searchParams.get('state') };
        },
        close: async () => {},
      }),
    });
    assert.equal(r.ok, true);
    assert.equal(r.accessToken, 'first_at');
    assert.equal(r.source, 'authorize');
    const stored = JSON.parse(readFileSync(storePath, 'utf8'));
    assert.equal(stored.refresh_token, 'first_rt');
    assert.equal(stored.client_id, 'dyn-client-1');
    assert.equal(stored.redirect_uri, 'http://127.0.0.1:54321/callback');
    assert.notEqual(stored.client_id, PLACEHOLDER_OAUTH_CLIENT_ID);
  });

  it('loopback redirect accepts the authorization code on 127.0.0.1 ephemeral port', async () => {
    const loop = await startLoopbackRedirect({ timeoutMs: 5_000 });
    assert.match(loop.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const wait = loop.waitForCode();
    const res = await fetch(`${loop.redirectUri}?code=loopcode&state=s1`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Signed in/);
    const got = await wait;
    assert.equal(got.code, 'loopcode');
    assert.equal(got.state, 's1');
  });

  it('refreshAccessToken posts grant_type=refresh_token', async () => {
    const r = await refreshAccessToken(LIVE_META, {
      refreshToken: 'rt',
      clientId: 'dyn-refresh-1',
      fetchImpl: async (url, init) => {
        assert.equal(url, LIVE_META.token_endpoint);
        assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
        assert.match(String(init.body), /grant_type=refresh_token/);
        return jsonRes(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 60 });
      },
    });
    assert.equal(r.ok, true);
    assert.equal(r.tokens.access_token, 'at2');
  });

  it('never resolves the bare uefn-mcp client id', () => {
    assert.equal(PLACEHOLDER_OAUTH_CLIENT_ID, 'uefn-mcp');
    assert.equal(isUsableOauthClientId('uefn-mcp'), false);
    assert.equal(isUsableOauthClientId(''), false);
    assert.equal(isUsableOauthClientId(undefined), false);
    assert.equal(isUsableOauthClientId('dyn-client-1'), true);
    assert.equal(resolveClientId(null), undefined);
    assert.equal(resolveClientId({}), undefined);
    assert.equal(resolveClientId({ client_id: 'uefn-mcp' }), undefined);
    assert.equal(resolveClientId({ client_id: 'dyn-1' }), 'dyn-1');
    assert.equal(resolveClientId({}, { HOSTED_MCP_OAUTH_CLIENT_ID: 'uefn-mcp' }), undefined);
    assert.equal(resolveClientId({}, { HOSTED_MCP_OAUTH_CLIENT_ID: 'pre-reg' }), 'pre-reg');
    assert.equal(
      storedRedirectMatchesLoopback('http://127.0.0.1:11111/callback', 'http://127.0.0.1:22222/callback'),
      false,
    );
    assert.equal(
      storedRedirectMatchesLoopback('http://127.0.0.1:54321/callback', 'http://127.0.0.1:54321/callback'),
      true,
    );
    assert.equal(
      needsDynamicClientRegistration({ client_id: 'dyn-old', redirect_uri: 'http://127.0.0.1:11111/callback' }, 'http://127.0.0.1:22222/callback'),
      true,
    );
    assert.equal(
      needsDynamicClientRegistration({ client_id: 'uefn-mcp' }, 'http://127.0.0.1:54321/callback'),
      true,
    );
    assert.equal(
      needsDynamicClientRegistration({}, 'http://127.0.0.1:54321/callback'),
      true,
    );
    assert.equal(
      needsDynamicClientRegistration(
        { client_id: 'dyn-keep', redirect_uri: 'http://127.0.0.1:54321/callback' },
        'http://127.0.0.1:54321/callback',
      ),
      false,
    );
  });

  it('re-registers when the stored client is missing or is the bare uefn-mcp id', async () => {
    const storePath = tmpStore();
    writeTokenStore(storePath, {
      issuer: DEFAULT_OAUTH_ISSUER,
      client_id: PLACEHOLDER_OAUTH_CLIENT_ID,
      refresh_token: 'stale_rt',
    });
    const registerBodies = [];
    const authorizeClients = [];
    const fetchImpl = async (url, init) => {
      if (String(url).includes('/register')) {
        registerBodies.push(JSON.parse(init.body));
        return jsonRes(201, { client_id: 'dyn-after-placeholder' });
      }
      if (String(url).includes('/token')) {
        return jsonRes(200, { access_token: 'at', refresh_token: 'rt', expires_in: 3600 });
      }
      throw new Error(`unexpected ${url}`);
    };
    let authorizeUrl;
    const r = await authorizeInteractive({
      metadata: LIVE_META,
      storePath,
      store: { client_id: PLACEHOLDER_OAUTH_CLIENT_ID, refresh_token: 'stale_rt' },
      fetchImpl,
      openBrowser: async (url) => {
        authorizeUrl = url;
        authorizeClients.push(new URL(url).searchParams.get('client_id'));
      },
      startLoopback: async () => ({
        port: 54321,
        redirectUri: 'http://127.0.0.1:54321/callback',
        waitForCode: async () => ({ code: 'authcode', state: new URL(authorizeUrl).searchParams.get('state') }),
        close: async () => {},
      }),
    });
    assert.equal(r.ok, true);
    assert.equal(registerBodies.length, 1);
    assert.deepEqual(registerBodies[0].redirect_uris, ['http://127.0.0.1:54321/callback']);
    assert.deepEqual(authorizeClients, ['dyn-after-placeholder']);
    assert.ok(!authorizeClients.includes(PLACEHOLDER_OAUTH_CLIENT_ID));
    const stored = JSON.parse(readFileSync(storePath, 'utf8'));
    assert.equal(stored.client_id, 'dyn-after-placeholder');
    assert.equal(stored.redirect_uri, 'http://127.0.0.1:54321/callback');
  });

  it('re-registers when the stored loopback port does not match the new ephemeral port', async () => {
    const storePath = tmpStore();
    const stale = {
      issuer: DEFAULT_OAUTH_ISSUER,
      client_id: 'dyn-old-port',
      redirect_uri: 'http://127.0.0.1:11111/callback',
      refresh_token: 'old_rt',
    };
    writeTokenStore(storePath, stale);
    const registerBodies = [];
    const fetchImpl = async (url, init) => {
      if (String(url).includes('/register')) {
        registerBodies.push(JSON.parse(init.body));
        return jsonRes(201, { client_id: 'dyn-new-port' });
      }
      if (String(url).includes('/token')) {
        const body = String(init.body);
        assert.match(body, /client_id=dyn-new-port/);
        assert.match(body, /redirect_uri=http%3A%2F%2F127\.0\.0\.1%3A22222%2Fcallback/);
        return jsonRes(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 3600 });
      }
      throw new Error(`unexpected ${url}`);
    };
    let authorizeUrl;
    const r = await authorizeInteractive({
      metadata: LIVE_META,
      storePath,
      store: stale,
      fetchImpl,
      openBrowser: async (url) => { authorizeUrl = url; },
      startLoopback: async () => ({
        port: 22222,
        redirectUri: 'http://127.0.0.1:22222/callback',
        waitForCode: async () => {
          const u = new URL(authorizeUrl);
          assert.equal(u.searchParams.get('client_id'), 'dyn-new-port');
          assert.notEqual(u.searchParams.get('client_id'), 'dyn-old-port');
          assert.notEqual(u.searchParams.get('client_id'), PLACEHOLDER_OAUTH_CLIENT_ID);
          assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:22222/callback');
          return { code: 'authcode', state: u.searchParams.get('state') };
        },
        close: async () => {},
      }),
    });
    assert.equal(r.ok, true);
    assert.equal(registerBodies.length, 1);
    assert.deepEqual(registerBodies[0].redirect_uris, ['http://127.0.0.1:22222/callback']);
    const stored = JSON.parse(readFileSync(storePath, 'utf8'));
    assert.equal(stored.client_id, 'dyn-new-port');
    assert.equal(stored.redirect_uri, 'http://127.0.0.1:22222/callback');
  });

  it('reuses the stored client when the loopback redirect still matches', async () => {
    const storePath = tmpStore();
    const keep = {
      issuer: DEFAULT_OAUTH_ISSUER,
      client_id: 'dyn-keep',
      redirect_uri: 'http://127.0.0.1:54321/callback',
    };
    let registered = 0;
    const fetchImpl = async (url, init) => {
      if (String(url).includes('/register')) {
        registered += 1;
        throw new Error('DCR must not run when redirect_uri still matches');
      }
      if (String(url).includes('/token')) {
        return jsonRes(200, { access_token: 'at', refresh_token: 'rt', expires_in: 3600 });
      }
      throw new Error(`unexpected ${url}`);
    };
    let authorizeUrl;
    const r = await authorizeInteractive({
      metadata: LIVE_META,
      storePath,
      store: keep,
      fetchImpl,
      openBrowser: async (url) => { authorizeUrl = url; },
      startLoopback: async () => ({
        port: 54321,
        redirectUri: 'http://127.0.0.1:54321/callback',
        waitForCode: async () => {
          assert.equal(new URL(authorizeUrl).searchParams.get('client_id'), 'dyn-keep');
          return { code: 'authcode', state: new URL(authorizeUrl).searchParams.get('state') };
        },
        close: async () => {},
      }),
    });
    assert.equal(r.ok, true);
    assert.equal(registered, 0);
    const stored = JSON.parse(readFileSync(storePath, 'utf8'));
    assert.equal(stored.client_id, 'dyn-keep');
    assert.equal(stored.redirect_uri, 'http://127.0.0.1:54321/callback');
  });

  it('fails clearly when DCR is required and registration cannot produce a client_id', async () => {
    const storePath = tmpStore();
    let opened = 0;
    const r = await authorizeInteractive({
      metadata: { ...LIVE_META, registration_endpoint: undefined },
      storePath,
      store: { client_id: PLACEHOLDER_OAUTH_CLIENT_ID },
      fetchImpl: async () => { throw new Error('no network'); },
      openBrowser: async () => { opened += 1; },
      startLoopback: async () => ({
        port: 54321,
        redirectUri: 'http://127.0.0.1:54321/callback',
        waitForCode: async () => { throw new Error('must not wait'); },
        close: async () => {},
      }),
    });
    assert.equal(r.ok, false);
    assert.equal(r.oauth, true);
    assert.match(r.error, /registration_endpoint|client registration/i);
    assert.doesNotMatch(JSON.stringify(r), /"client_id":"uefn-mcp"/);
    assert.equal(opened, 0);

    const failedDcr = await authorizeInteractive({
      metadata: LIVE_META,
      storePath,
      store: {},
      fetchImpl: async (url) => {
        if (String(url).includes('/register')) return jsonRes(400, { error: 'invalid_redirect_uri' });
        throw new Error(`unexpected ${url}`);
      },
      openBrowser: async () => { opened += 1; },
      startLoopback: async () => ({
        port: 54321,
        redirectUri: 'http://127.0.0.1:54321/callback',
        waitForCode: async () => { throw new Error('must not wait'); },
        close: async () => {},
      }),
    });
    assert.equal(failedDcr.ok, false);
    assert.match(failedDcr.error, /registration failed/i);
    assert.equal(opened, 0);
  });

  it('interactive re-auth after a stale store re-registers for the new loopback port', async () => {
    const storePath = tmpStore();
    writeTokenStore(storePath, {
      issuer: DEFAULT_OAUTH_ISSUER,
      client_id: 'dyn-stale-win',
      redirect_uri: 'http://127.0.0.1:11111/callback',
      access_token: 'old_at',
      refresh_token: 'dead_rt',
      expires_at: Date.now() - 5_000,
    });
    const registerBodies = [];
    const fetchImpl = async (url, init) => {
      if (String(url).includes('.well-known')) return jsonRes(200, LIVE_META);
      if (String(url).includes('/register')) {
        registerBodies.push(JSON.parse(init.body));
        return jsonRes(201, { client_id: 'dyn-fresh-win' });
      }
      if (String(url).includes('/token')) {
        const body = String(init.body);
        if (/grant_type=refresh_token/.test(body)) {
          return jsonRes(400, { error: 'invalid_grant' });
        }
        assert.match(body, /client_id=dyn-fresh-win/);
        return jsonRes(200, { access_token: 'fresh_at', refresh_token: 'fresh_rt', expires_in: 3600 });
      }
      throw new Error(`unexpected ${url}`);
    };
    let authorizeUrl;
    const r = await resolveOauthAccessToken({
      issuer: DEFAULT_OAUTH_ISSUER,
      storePath,
      fetchImpl,
      hostedUrl: DEFAULT_HOSTED_MCP_URL,
      openBrowser: async (url) => { authorizeUrl = url; },
      startLoopback: async () => ({
        port: 22222,
        redirectUri: 'http://127.0.0.1:22222/callback',
        waitForCode: async () => {
          const u = new URL(authorizeUrl);
          assert.equal(u.searchParams.get('client_id'), 'dyn-fresh-win');
          assert.notEqual(u.searchParams.get('client_id'), PLACEHOLDER_OAUTH_CLIENT_ID);
          return { code: 'authcode', state: u.searchParams.get('state') };
        },
        close: async () => {},
      }),
    });
    assert.equal(r.ok, true);
    assert.equal(r.source, 'authorize');
    assert.equal(registerBodies.length, 1);
    assert.deepEqual(registerBodies[0].redirect_uris, ['http://127.0.0.1:22222/callback']);
    const stored = JSON.parse(readFileSync(storePath, 'utf8'));
    assert.equal(stored.client_id, 'dyn-fresh-win');
    assert.equal(stored.redirect_uri, 'http://127.0.0.1:22222/callback');
  });
});

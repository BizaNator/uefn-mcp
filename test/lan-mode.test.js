import { test } from 'node:test';
import assert from 'node:assert/strict';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { bearerFrom, createLanAuthorizer, decide, lanConfig, whoamiUrlFor } from '../src/lan-auth.js';
import { startLanServer } from '../src/lan-server.js';

const OWNER = { uid: 'discord:1', orgs: [{ org_id: 'personal_discord.1', role: 'owner' }, { org_id: 'org_a', role: 'owner' }] };
const IDS = {
  'tok-owner': OWNER,
  'tok-viewer': { uid: 'github:2', orgs: [{ org_id: 'org_a', role: 'viewer' }] },
  'tok-stranger': { uid: 'google:3', orgs: [{ org_id: 'org_b', role: 'owner' }] },
};

function fakeFetch(state = { offline: false, calls: 0 }) {
  return async (url, init) => {
    state.calls += 1;
    if (state.offline) throw new Error('ENOTFOUND');
    assert.equal(url, 'https://uefnmcp.com/mcp/whoami');
    const tok = bearerFrom(init.headers.authorization);
    const id = IDS[tok];
    if (!id) return new Response('{"error":{}}', { status: 401 });
    return new Response(JSON.stringify(id), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

function authz(extra = {}) {
  return createLanAuthorizer({ whoamiUrl: whoamiUrlFor('https://uefnmcp.com/mcp'), ownerToken: async () => 'tok-owner', ...extra });
}

test('lanConfig defaults to 0.0.0.0:8767 and UEFN_LAN=0 falls back to localhost', () => {
  assert.deepEqual(lanConfig({}), { enabled: true, lan: true, host: '0.0.0.0', port: 8767 });
  assert.equal(lanConfig({ UEFN_LAN: '0' }).host, '127.0.0.1');
  assert.equal(lanConfig({ UEFN_MCP_HTTP: '0' }).enabled, false);
  assert.equal(lanConfig({ UEFN_LAN_PORT: '9100' }).port, 9100);
});

test('decide: owner and any studio member allowed, others denied', () => {
  assert.equal(decide(OWNER, IDS['tok-owner']).allowed, true);
  assert.equal(decide(OWNER, IDS['tok-viewer']).allowed, true);
  assert.equal(decide(OWNER, IDS['tok-stranger']).allowed, false);
  assert.equal(decide(OWNER, { uid: '' }).allowed, false);
});

test('authorizer allows owner and viewer, denies stranger, bad and missing tokens', async () => {
  const a = authz({ fetchImpl: fakeFetch() });
  assert.equal((await a.authorize('tok-owner')).allowed, true);
  const v = await a.authorize('tok-viewer');
  assert.equal(v.allowed, true);
  assert.equal(v.uid, 'github:2');
  const s = await a.authorize('tok-stranger');
  assert.equal(s.allowed, false);
  assert.equal(s.status, 401);
  assert.equal((await a.authorize('nope')).allowed, false);
  assert.equal((await a.authorize('')).allowed, false);
});

test('authorizer denies when the owner is not signed in', async () => {
  const a = authz({ fetchImpl: fakeFetch(), ownerToken: async () => '' });
  assert.equal((await a.authorize('tok-viewer')).allowed, false);
});

test('positive results are cached and survive a short outage; negatives are not', async () => {
  let t = 1_000;
  const state = { offline: false, calls: 0 };
  const a = authz({ fetchImpl: fakeFetch(state), now: () => t, allowTtlMs: 1000, offlineGraceMs: 5000 });
  assert.equal((await a.authorize('tok-viewer')).allowed, true);
  const calls = state.calls;
  t += 500;
  assert.equal((await a.authorize('tok-viewer')).cached, true);
  assert.equal(state.calls, calls);
  state.offline = true;
  t += 2000; // past TTL, inside grace
  assert.equal((await a.authorize('tok-viewer')).allowed, true);
  t += 10_000; // past grace
  assert.equal((await a.authorize('tok-viewer')).allowed, false);
  assert.equal((await a.authorize('tok-stranger')).allowed, false);
});

test('HTTP endpoint: 401 without/with foreign token, MCP initialize works for a studio viewer', async () => {
  const lines = [];
  const server = await startLanServer({
    createServer: () => new McpServer({ name: 't', version: '1' }),
    config: { enabled: true, lan: false, host: '127.0.0.1', port: 0 },
    authorizer: authz({ fetchImpl: fakeFetch() }),
    logger: (l) => lines.push(l),
  });
  assert.ok(server);
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/mcp`;
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '1' } } };
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  try {
    let r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(init) });
    assert.equal(r.status, 401);
    r = await fetch(url, { method: 'POST', headers: { ...headers, authorization: 'Bearer tok-stranger' }, body: JSON.stringify(init) });
    assert.equal(r.status, 401);
    r = await fetch(url, { method: 'POST', headers: { ...headers, authorization: 'Bearer tok-viewer' }, body: JSON.stringify(init) });
    assert.equal(r.status, 200);
    const sid = r.headers.get('mcp-session-id');
    assert.ok(sid);
    assert.match(await r.text(), /serverInfo/);
    // Session hijack by another allowed account is refused.
    r = await fetch(url, { method: 'POST', headers: { ...headers, authorization: 'Bearer tok-owner', 'mcp-session-id': sid }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) });
    assert.equal(r.status, 403);
    assert.ok(lines.some((l) => l.includes('deny 127.0.0.1') && l.includes('google:3')));
    assert.ok(lines.some((l) => l.includes('session 127.0.0.1 uid=github:2')));
    assert.ok(!lines.join('\n').includes('tok-'), 'tokens never logged');
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('DNS-rebinding guard: private/loopback hosts and absent Origin pass; public ones fail', async () => {
  const { checkHostOrigin, isAllowedLanHostname } = await import('../src/lan-auth.js');
  for (const h of ['127.0.0.1:8767', 'localhost:8767', '192.168.1.20:8767', '10.0.0.5', '172.20.1.1:8767', 'EDITOR-PC:8767', 'editor.local', '[::1]:8767', '[fd00::1]:8767', 'editor-pc.tail1234.ts.net:8767', '100.101.102.103:8767']) {
    assert.equal(isAllowedLanHostname(h, {}), true, h);
  }
  for (const h of ['evil.com', 'evil.com:8767', '8.8.8.8:8767', '172.32.0.1', '', 'a.b.example.net']) {
    assert.equal(isAllowedLanHostname(h, {}), false, h);
  }
  assert.equal(isAllowedLanHostname('pc.corp.example', { UEFN_LAN_ALLOWED_HOSTS: 'pc.corp.example' }), true);
  assert.equal(checkHostOrigin({ host: '192.168.1.20:8767' }, {}).ok, true);
  assert.equal(checkHostOrigin({ host: '192.168.1.20:8767', origin: 'http://192.168.1.20:3000' }, {}).ok, true);
  assert.equal(checkHostOrigin({ host: '192.168.1.20:8767', origin: 'https://evil.com' }, {}).ok, false);
  assert.equal(checkHostOrigin({ host: 'rebind.evil.com:8767' }, {}).ok, false);
  assert.equal(checkHostOrigin({ host: 'localhost', origin: 'null' }, {}).ok, false);
});

test('HTTP endpoint rejects rebinding Host/Origin before auth; /lan-status is loopback-only and reports sessions', async () => {
  const server = await startLanServer({
    createServer: () => new McpServer({ name: 't', version: '1' }),
    config: { enabled: true, lan: false, host: '127.0.0.1', port: 0 },
    authorizer: authz({ fetchImpl: fakeFetch() }),
    logger: () => {},
  });
  const { port } = server.address();
  const http = await import('node:http');
  const req = (path, headers) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    r.on('error', reject); r.end();
  });
  try {
    assert.equal((await req('/mcp', { host: 'evil.com', authorization: 'Bearer tok-owner' })).status, 403);
    assert.equal((await req('/mcp', { host: `127.0.0.1:${port}`, origin: 'https://evil.com', authorization: 'Bearer tok-owner' })).status, 403);
    const st = await req('/lan-status', { host: `127.0.0.1:${port}` });
    assert.equal(st.status, 200);
    const j = JSON.parse(st.body);
    assert.equal(j.sessions, 0);
    assert.equal(j.port, 0);
    assert.ok(!st.body.includes('tok-'));
    const { lanStatus } = await import('../src/lan-server.js');
    const ls = lanStatus();
    assert.equal(ls.listening, true);
    assert.equal(ls.activeSessions, 0);
    assert.ok('owner' in ls);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('unauthenticated tools/call call_epic_mcp is 401 and never reaches the tool', async () => {
  const { createUeFnMcpServer } = await import('../src/server.js');
  const server = await startLanServer({
    createServer: () => createUeFnMcpServer({ toolsets: 'core' }),
    config: { enabled: true, lan: false, host: '127.0.0.1', port: 0 },
    authorizer: authz({ fetchImpl: fakeFetch() }),
    logger: () => {},
  });
  const { port } = server.address();
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const body = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'call_epic_mcp', arguments: { action: 'list' } },
  };
  try {
    const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal(r.status, 401);
    const text = await r.text();
    assert.match(text, /unauthorized/);
    assert.doesNotMatch(text, /Cannot reach Epic MCP/);
    assert.doesNotMatch(text, /call_tool/);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('hosted bearer resolves to the LAN caller inside a LAN request, owner key outside', async () => {
  const { runWithCaller } = await import('../src/request-context.js');
  const { resolveHostedAccessToken } = await import('../src/hosted-mcp-client.js');
  const url = 'https://uefnmcp.com/mcp';
  const outside = await resolveHostedAccessToken({ url, key: 'uefn_sk_owner' });
  assert.equal(outside.token, 'uefn_sk_owner');
  const inside = await runWithCaller({ token: 'tok-viewer', uid: 'github:2' }, () => resolveHostedAccessToken({ url, key: 'uefn_sk_owner' }));
  assert.equal(inside.token, 'tok-viewer');
  assert.equal(inside.source, 'lan-caller');
  const none = await runWithCaller({ token: '' }, () => resolveHostedAccessToken({ url, key: 'uefn_sk_owner' }));
  assert.equal(none.ok, false);
});

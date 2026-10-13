import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import {
  DEFAULT_UNREAL_MCP_URL,
  UnrealMcpClient,
  assertLoopbackUnrealMcpUrl,
  configureUnrealProject,
  defaultUnrealMcpUrl,
  unrealUnreachableMessage,
} from '../src/unreal-mcp-client.js';
import { CORE_TOOLS } from '../src/toolsets.js';
import { startLanServer } from '../src/lan-server.js';
import { createLanAuthorizer, whoamiUrlFor } from '../src/lan-auth.js';

const textOf = (r) => r.content?.map((c) => c.text || '').join('') || '';

async function connectCore() {
  const server = createUeFnMcpServer({ toolsets: 'core' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'call-unreal-mcp-test', version: '0' }, { capabilities: {} });
  await Promise.all([server.connect(st), client.connect(ct)]);
  return client;
}

function startMockUnreal(onRpc) {
  const seen = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    seen.push(body.method);
    const reply = onRpc(body) || {};
    const headers = { 'content-type': 'application/json' };
    if (body.method === 'initialize') headers['mcp-session-id'] = 'ue-test';
    res.writeHead(reply.status || 200, headers);
    res.end(JSON.stringify(reply.json ?? {}));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ seen, url: `http://127.0.0.1:${port}/mcp`, close: () => new Promise((d) => server.close(d)) });
    });
  });
}

function rpcOk(body, result) {
  if (body.method === 'initialize') {
    return { json: { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'unreal-mcp', version: '0' } } } };
  }
  if (body.method === 'notifications/initialized') return { status: 202, json: {} };
  return { json: { jsonrpc: '2.0', id: body.id, result } };
}

describe('call_unreal_mcp', () => {
  it('is in CORE_TOOLS and listed in core', async () => {
    assert.ok(CORE_TOOLS.includes('call_unreal_mcp'));
    const client = await connectCore();
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(names.includes('call_unreal_mcp'));
      assert.ok(names.includes('call_epic_mcp'));
    } finally { await client.close(); }
  });

  it('action=list and action=call relay to Unreal', async () => {
    const mock = await startMockUnreal((body) => {
      if (body.method === 'tools/list') return rpcOk(body, { tools: [{ name: 'call_tool' }, { name: 'list_toolsets' }] });
      if (body.method === 'tools/call') return rpcOk(body, { content: [{ type: 'text', text: `ran ${body.params.arguments.toolset_name}` }], isError: false });
      return rpcOk(body, {});
    });
    const client = await connectCore();
    try {
      const list = await client.callTool({ name: 'call_unreal_mcp', arguments: { action: 'list', unreal_url: mock.url } });
      assert.ok(!list.isError);
      assert.match(textOf(list), /list_toolsets/);
      const call = await client.callTool({ name: 'call_unreal_mcp', arguments: { action: 'call', name: 'call_tool', arguments: { toolset_name: 'ActorTools' }, unreal_url: mock.url } });
      assert.ok(!call.isError);
      assert.equal(textOf(call), 'ran ActorTools');
      assert.ok(mock.seen.includes('initialize'));
    } finally { await client.close(); await mock.close(); }
  });

  it('action=call without name does not dial Unreal', async () => {
    let hits = 0;
    const mock = await startMockUnreal(() => { hits += 1; return { json: {} }; });
    const client = await connectCore();
    try {
      const res = await client.callTool({ name: 'call_unreal_mcp', arguments: { action: 'call', unreal_url: mock.url } });
      assert.equal(res.isError, true);
      assert.match(textOf(res), /name is required/);
      assert.equal(hits, 0);
    } finally { await client.close(); await mock.close(); }
  });

  it('unreachable Unreal returns the enable steps', async () => {
    const fix = unrealUnreachableMessage('http://127.0.0.1:8011/mcp', 'ECONNREFUSED');
    for (const re of [/Cannot reach Unreal MCP http:\/\/127\.0\.0\.1:8011\/mcp \(ECONNREFUSED\)/, /"Unreal MCP" and "All Toolsets" plugins/, /Auto Start Server/, /ModelContextProtocol\.StartServer 8011/, /-ModelContextProtocolStartServer -ModelContextProtocolPort=8011/, /UEFN_UNREAL_MCP_URL/, /epic-unreal-mcp/]) {
      assert.match(fix, re);
    }
    const client = await connectCore();
    try {
      const res = await client.callTool({ name: 'call_unreal_mcp', arguments: { action: 'list', unreal_url: 'http://127.0.0.1:1/mcp' } });
      assert.equal(res.isError, true);
      assert.match(textOf(res), /Cannot reach Unreal MCP http:\/\/127\.0\.0\.1:1\/mcp/);
      assert.match(textOf(res), /ModelContextProtocol\.StartServer 1/);
      assert.doesNotMatch(textOf(res), /Cannot reach Epic MCP/);
    } finally { await client.close(); }
  });
});

describe('Unreal MCP URL resolution and loopback guard', () => {
  it('defaults to 8011, separate from UEFN 8010 and UEFN_EPIC_MCP_URL', () => {
    assert.equal(DEFAULT_UNREAL_MCP_URL, 'http://127.0.0.1:8011/mcp');
    assert.equal(defaultUnrealMcpUrl(undefined, { UEFN_EPIC_MCP_URL: 'http://127.0.0.1:8010/mcp' }), DEFAULT_UNREAL_MCP_URL);
    assert.equal(defaultUnrealMcpUrl(undefined, { UEFN_UNREAL_MCP_URL: 'http://127.0.0.1:9100/mcp' }), 'http://127.0.0.1:9100/mcp');
  });

  it('reads the UE project .mcp.json, then the Editor Preferences INI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ue-proj-'));
    try {
      const iniDir = join(dir, 'Saved', 'Config', 'WindowsEditor');
      mkdirSync(iniDir, { recursive: true });
      writeFileSync(join(iniDir, 'EditorPerProjectUserSettings.ini'), '[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]\r\nServerPortNumber=8123\r\nServerUrlPath=/ue\r\n');
      assert.equal(defaultUnrealMcpUrl(undefined, { UEFN_UNREAL_PROJECT_PATH: dir }), 'http://127.0.0.1:8123/ue');
      writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { 'unreal-mcp': { type: 'http', url: 'http://127.0.0.1:8000/mcp' } } }));
      assert.equal(defaultUnrealMcpUrl(undefined, { UEFN_UNREAL_PROJECT_PATH: join(dir, 'Game.uproject') }), 'http://127.0.0.1:8000/mcp');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('rejects non-loopback URLs with no network call', async () => {
    const calls = [];
    const fetchImpl = async () => { calls.push(1); throw new Error('no'); };
    for (const url of ['http://192.168.1.5:8011/mcp', 'http://example.com/mcp']) {
      assert.throws(() => new UnrealMcpClient({ url, fetchImpl }), /Unreal MCP URL must be loopback/);
    }
    assert.throws(() => assertLoopbackUnrealMcpUrl('http://10.0.0.2/mcp'), /Unreal MCP URL must be loopback \(127\.0\.0\.1\/localhost\/::1\); got 10\.0\.0\.2/);
    assert.throws(() => new UnrealMcpClient({ env: { UEFN_UNREAL_MCP_URL: 'http://192.168.1.5:8011/mcp' }, fetchImpl }), /got 192\.168\.1\.5/);
    const dir = mkdtempSync(join(tmpdir(), 'ue-bad-'));
    try {
      writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { 'unreal-mcp': { url: 'http://example.com/mcp' } } }));
      assert.throws(() => new UnrealMcpClient({ env: { UEFN_UNREAL_PROJECT_PATH: dir }, fetchImpl }), /got example\.com/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const client = await connectCore();
    try {
      const res = await client.callTool({ name: 'call_unreal_mcp', arguments: { action: 'list', unreal_url: 'http://192.168.1.5:8011/mcp' } });
      assert.equal(res.isError, true);
      assert.match(textOf(res), /Unreal MCP URL must be loopback/);
      assert.doesNotMatch(textOf(res), /Cannot reach/);
    } finally { await client.close(); }
    assert.equal(calls.length, 0);
    for (const url of ['http://127.0.0.1:8011/mcp', 'http://localhost/mcp', 'http://[::1]:8011/mcp']) {
      assert.equal(assertLoopbackUnrealMcpUrl(url), url);
    }
  });
});

describe('configureUnrealProject (opt-in setup)', () => {
  it('merges .mcp.json and the INI, keeps other entries, refuses non-loopback', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ue-cfg-'));
    try {
      writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { other: { type: 'http', url: 'http://x' } } }));
      const res = configureUnrealProject({ projectDir: dir });
      assert.equal(res.ok, true);
      const cfg = JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8'));
      assert.deepEqual(cfg.mcpServers['unreal-mcp'], { type: 'http', url: 'http://127.0.0.1:8011/mcp' });
      assert.ok(cfg.mcpServers.other);
      const ini = readFileSync(join(dir, 'Saved', 'Config', 'WindowsEditor', 'EditorPerProjectUserSettings.ini'), 'utf8');
      assert.match(ini, /ServerPortNumber=8011/);
      assert.match(ini, /bAutoStartServer=True/);
      assert.equal(res.launchFlags, '-ModelContextProtocolStartServer -ModelContextProtocolPort=8011');
      assert.equal(configureUnrealProject({ projectDir: dir, url: 'http://192.168.1.5:8011/mcp' }).ok, false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('LAN endpoint', () => {
  it('unauthenticated tools/call call_unreal_mcp is 401 and never reaches the tool', async () => {
    const authorizer = createLanAuthorizer({
      whoamiUrl: whoamiUrlFor('https://uefnmcp.com/mcp'),
      ownerToken: async () => 'tok-owner',
      fetchImpl: async () => new Response('{"error":{}}', { status: 401 }),
    });
    const server = await startLanServer({
      createServer: () => createUeFnMcpServer({ toolsets: 'core' }),
      config: { enabled: true, lan: false, host: '127.0.0.1', port: 0 },
      authorizer,
      logger: () => {},
    });
    const { port } = server.address();
    try {
      const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_unreal_mcp', arguments: { action: 'list' } } }),
      });
      assert.equal(r.status, 401);
      const text = await r.text();
      assert.match(text, /unauthorized/);
      assert.doesNotMatch(text, /Cannot reach Unreal MCP/);
    } finally {
      server.close();
      server.closeAllConnections?.();
    }
  });
});

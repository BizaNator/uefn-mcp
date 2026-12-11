// LAN sessions must expose and proxy the same editor tools as stdio:
// the in-editor Python relay (run_editor_python + its wrappers) and the
// computer-use bridge (cu_*). Fake relays stand in for :8765 / :8766, and
// hosted calls must carry the LAN caller's bearer, not the owner's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';

function fakeLineServer(onReq) {
  const seen = [];
  const srv = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl));
      seen.push(req);
      sock.end(JSON.stringify(onReq(req)) + '\n');
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, port: srv.address().port })));
}

const relay = await fakeLineServer(() => ({ ok: true, stdout: 'hi\n', result: 42, error: null }));
const bridge = await fakeLineServer((req) => ({ ok: true, echo: req }));
process.env.UEFN_RELAY_PORT = String(relay.port);
process.env.CU_BRIDGE_PORT = String(bridge.port);
process.env.HOSTED_MCP_KEY = 'uefn_sk_OWNER';
process.env.HOSTED_MCP_URL = 'https://uefnmcp.test/mcp';
process.env.UEFN_MCP_AUTO_UPDATE = '0';

const realFetch = globalThis.fetch;
const hostedAuth = [];
globalThis.fetch = async (url, init = {}) => {
  if (String(url).startsWith('https://uefnmcp.test/')) {
    const h = new Headers(init.headers);
    hostedAuth.push(h.get('authorization'));
    const body = init.body ? JSON.parse(init.body) : {};
    const reply = body.method === 'initialize'
      ? { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'h', version: '1' } } }
      : { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: '[]' }] } };
    return new Response(body.id === undefined ? null : JSON.stringify(reply), { status: body.id === undefined ? 202 : 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, init);
};

const { createUeFnMcpServer } = await import('../src/server.js');
const { startLanServer } = await import('../src/lan-server.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const { TOOLSETS } = await import('../src/toolsets.js').catch(() => ({}));

const authorizer = { authorize: async (t) => (t === 'tok-viewer' ? { allowed: true, uid: 'github:2', reason: 'studio member (viewer)' } : { allowed: false, reason: 'no' }) };

async function names(client) {
  return new Set((await client.listTools()).tools.map((t) => t.name));
}

test('LAN session registers every relay + CU tool stdio has and proxies them', async () => {
  const lan = await startLanServer({ createServer: () => createUeFnMcpServer({ toolsets: 'all' }), config: { enabled: true, lan: false, host: '127.0.0.1', port: 0 }, authorizer, logger: () => {} });
  const lanClient = new Client({ name: 'lan', version: '1' });
  const local = new Client({ name: 'stdio-equivalent', version: '1' });
  const stdioOnly = new Client({ name: 'stdio-clip', version: '1' });
  try {
    await lanClient.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${lan.address().port}/mcp`), {
      requestInit: { headers: { authorization: 'Bearer tok-viewer' } }, fetch: realFetch,
    }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createUeFnMcpServer({ toolsets: 'all' }).connect(a);
    await local.connect(b);

    const lanTools = await names(lanClient);
    const localTools = await names(local);
    assert.deepEqual([...localTools].filter((n) => !lanTools.has(n)), [], 'LAN lists every tool the non-clip server registers');
    const [clipClientTransport, clipServerTransport] = InMemoryTransport.createLinkedPair();
    await createUeFnMcpServer({ toolsets: 'all', localClipInspection: true }).connect(clipServerTransport);
    await stdioOnly.connect(clipClientTransport);
    const stdioTools = await names(stdioOnly);
    const localOnlyTools = ['check_clip', 'check_virtual_mic_loopback', 'install_recorder', 'install_virtual_audio_cable', 'link_editor_frame', 'record_playtest_clip', 'recording_status', 'share_playtest_clip', 'start_recording', 'stop_recording'];
    assert.deepEqual([...stdioTools].filter((n) => !lanTools.has(n)).sort(), localOnlyTools);
    const must = ['run_editor_python', 'take_screenshot', 'cu_screenshot', 'cu_click', 'cu_move', 'cu_type', 'cu_key', 'cu_hotkey', 'cu_scroll', 'cu_drag'];
    for (const n of must) assert.ok(lanTools.has(n), `${n} registered in LAN session`);
    if (Array.isArray(TOOLSETS)) {
      for (const ts of TOOLSETS) for (const n of ts.tools || []) {
        if (localOnlyTools.includes(n)) {
          assert.equal(lanTools.has(n), false, `${n} stays off the LAN server`);
          continue;
        }
        assert.ok(lanTools.has(n), `toolset ${ts.id}: ${n} registered in LAN session`);
      }
    }
    const playtest = JSON.parse((await lanClient.callTool({ name: 'enable_toolset', arguments: { id: 'playtest' } })).content.find((c) => c.type === 'text').text);
    assert.equal(playtest.ok, true);
    assert.ok(playtest.missing.includes('check_clip'));
    assert.ok(playtest.missing.includes('record_playtest_clip'));

    const py = await lanClient.callTool({ name: 'run_editor_python', arguments: { code: 'RESULT = 42', timeout: 5 } });
    assert.equal(py.isError, false);
    assert.match(py.content[0].text, /"result": 42/);
    assert.equal(relay.seen.at(-1).code, 'RESULT = 42');

    const cu = await lanClient.callTool({ name: 'cu_click', arguments: { x: 10, y: 20 } });
    assert.notEqual(cu.isError, true, JSON.stringify(cu));
    assert.equal(bridge.seen.at(-1).x, 10);
    const key = await lanClient.callTool({ name: 'cu_key', arguments: { name: 'enter' } });
    assert.notEqual(key.isError, true, JSON.stringify(key));

    hostedAuth.length = 0;
    await lanClient.callTool({ name: 'call_hosted_mcp', arguments: { tool: 'list_skills', args: {} } });
    assert.ok(hostedAuth.length > 0, 'hosted call made');
    assert.ok(hostedAuth.every((h) => h === 'Bearer tok-viewer'), `hosted calls use caller bearer: ${hostedAuth}`);

    hostedAuth.length = 0;
    await local.callTool({ name: 'call_hosted_mcp', arguments: { tool: 'list_skills', args: {} } });
    assert.ok(hostedAuth.every((h) => h === 'Bearer uefn_sk_OWNER'), 'stdio still uses the owner key');
  } finally {
    await lanClient.close().catch(() => {});
    await local.close().catch(() => {});
    await stdioOnly.close().catch(() => {});
    lan.close(); lan.closeAllConnections?.();
    relay.srv.close(); bridge.srv.close();
  }
});

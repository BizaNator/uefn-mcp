import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import { editorRelayTransport } from '../src/editor-relay-hints.js';
import { PlaytestHostedClient } from '../src/playtest-hosted.js';
import { schemaSha256 } from '../src/epic-native-tools.js';
import { startEditorRelay, stopEditorRelay, editorRelayStatus, relayCatalog, superviseEditorRelay } from '../src/editor-hosted-relay.js';
const discovery = { ok: true, endpoint: 'http://127.0.0.1:8010/mcp', identity: { instance: { processId: 42, projectName: 'City' }, serverInfo: { name: 'Epic' } }, catalog: { toolsets: [{ name: 'Test.Tools', described: true, tools: [{ name: 'Test.Tools.Act', inputSchema: { type: 'object', properties: {} } }] }] } };
const schema = discovery.catalog.toolsets[0].tools[0].inputSchema;
const makeClient = (act, connect) => ({ url: discovery.endpoint, instance: discovery.identity.instance, serverInfo: discovery.identity.serverInfo, connect: connect || (async () => {}), request: async (method, args) => { if (method === 'tools/list') return { tools: [{ name: 'describe_toolset' }, { name: 'call_tool' }] }; if (args.name === 'describe_toolset') return { structuredContent: { tools: discovery.catalog.toolsets[0].tools } }; return act(); } });
const project = { found: true, org_id: 'personal_owner', project: { canonical_id: 'city', display_name: 'City' } };
const done = async (limit = 100) => { for (let n = 0; n < limit && editorRelayStatus().state === 'running'; n++) await new Promise(r => setTimeout(r, 2)); return editorRelayStatus(); };

test('relay catalog rejects incomplete discovery instead of publishing guessed schemas', () => {
  assert.deepEqual(relayCatalog(discovery).map(t => [t.toolset,t.tool]), [['Test.Tools','Act']]);
  assert.throws(() => relayCatalog({ ...discovery, ok: false }), /complete_live_editor_catalog_required/);
  // A catalog with more toolsets than one read takes does not fix itself, so the boot start does not wait on it.
  assert.throws(() => relayCatalog({ ...discovery, catalog: { ...discovery.catalog, truncated: true } }), /live_editor_catalog_truncated/);
});

test('outbound connector sends one native call and one completion without exposing session nonce', async () => {
  const calls = []; let native = 0;
  const hosted = { call: async (name, args) => { calls.push({ name, args }); if (name === 'project_identify') return project; if (name === 'editor_relay_register') return { catalog_sha256: 'hash' }; if (name === 'editor_relay_poll') return { command: { call_id: 'call1', dispatch_token: 'dispatch', toolset: 'Test.Tools', tool: 'Act', arguments: {}, catalog_sha256: 'hash', schema_sha256: schemaSha256(schema) } }; return {}; } };
  const client = makeClient(async () => { native++; stopEditorRelay(); return { content: [{ type: 'text', text: 'native receipt' }] }; });
  const started = await startEditorRelay({ project_id: 'city' }, { hosted, client, discover: async () => discovery });
  assert.equal(started.tools, 9); assert.equal(started.session_nonce, undefined);
  assert.equal((await done()).state, 'stopped'); assert.equal(native, 1);
  assert.equal(calls.filter(c => c.name === 'editor_relay_complete').length, 1);
});

test('ambiguous native transport stops connector and records uncertainty without replay', async () => {
  let native = 0; const completed = [];
  const hosted = { call: async (name, args) => { if (name === 'project_identify') return project; if (name === 'editor_relay_register') return { catalog_sha256: 'hash' }; if (name === 'editor_relay_poll') return { command: { call_id: 'call2', dispatch_token: 'dispatch', toolset: 'Test.Tools', tool: 'Act', arguments: {}, catalog_sha256: 'hash', schema_sha256: schemaSha256(schema) } }; completed.push(args); return {}; } };
  const client = makeClient(async () => { native++; throw new Error('connection disappeared'); });
  await startEditorRelay({ project_id: 'city' }, { hosted, client, discover: async () => discovery });
  assert.equal((await done()).state, 'stopped'); assert.equal(native, 1); assert.equal(completed[0].status, 'uncertain');
});

test('fresh initialize rejects an editor project switch before native execution', async () => {
  let native = 0, connects = 0; const completed = [];
  const hosted = { call: async (name, args) => { if (name === 'project_identify') return project; if (name === 'editor_relay_register') return { catalog_sha256: 'hash' }; if (name === 'editor_relay_poll') return { command: { call_id: 'changed', dispatch_token: 'dispatch', toolset: 'Test.Tools', tool: 'Act', arguments: {}, catalog_sha256: 'hash', schema_sha256: schemaSha256(schema) } }; completed.push(args); return {}; } };
  const client = makeClient(async () => { native++; });
  client.connect = async () => { if (++connects > 1) client.instance = { processId: 99, projectName: 'Other' }; };
  await startEditorRelay({ project_id: 'city' }, { hosted, client, discover: async () => discovery });
  assert.equal((await done()).state, 'stopped'); assert.equal(native, 0); assert.equal(completed[0].status, 'error');
});

test('relay autostart uses the island name or the editor log, and waits for the editor', async () => {
  const { autoStartEditorRelay } = await import('../src/editor-hosted-relay.js');
  const started = [];
  let failures = 2;
  const start = async args => { started.push(args.project_id); if (failures-- > 0) throw new Error('complete_live_editor_catalog_required'); return { state: 'running' }; };
  const waits = [];
  const out = await autoStartEditorRelay({ env: {}, identity: () => ({ name: 'Coast' }), island: () => '', start, wait: async ms => { waits.push(ms); }, delayMs: 5 });
  assert.equal(out.state, 'running');
  assert.deepEqual(started, ['Coast', 'Coast', 'Coast']);
  assert.deepEqual(waits, [5, 5]);
  assert.deepEqual(await autoStartEditorRelay({ env: { UEFN_HOSTED_EDITOR_RELAY: '0' } }), { state: 'disabled' });
  assert.deepEqual(await autoStartEditorRelay({ env: {}, identity: () => null, island: () => '' }), { state: 'disabled', reason: 'no_project_identity' });
  await assert.rejects(() => autoStartEditorRelay({ env: {}, identity: () => ({ name: 'Coast' }), island: () => '', start: async () => { throw new Error('selected_project_does_not_match_live_editor'); } }), /selected_project/);
  let tries = 0;
  await assert.rejects(() => autoStartEditorRelay({ env: {}, identity: () => ({ name: 'Coast' }), island: async () => '', start: async () => { tries++; throw new Error('live_editor_catalog_truncated'); }, wait: async () => {} }), /catalog_truncated/);
  assert.equal(tries, 1);
});

async function socketFixture(t, { legacy = false, loseReceipt = false } = {}) {
  const server = new WebSocketServer({
    host: '127.0.0.1', port: 0,
    path: legacy ? '/mcp/editor-relay/notifications' : '/mcp/editor-relay/notifications/v2',
  });
  await once(server, 'listening');
  t.after(async () => {
    stopEditorRelay();
    for (const socket of server.clients) socket.terminate();
    await new Promise(resolve => server.close(resolve));
    assert.notEqual((await done(900)).state, 'running');
  });
  const connections = [];
  const attempts = [];
  const requests = [];
  const auth = 'fixture-only-bearer';
  const calls = { native: 0, polls: 0, completed: [], receipts: [], claim: false };
  const command = {
    call_id: 'fixture-command', dispatch_token: 'fixture-claim', toolset: 'Test.Tools', tool: 'Act',
    arguments: {}, catalog_sha256: 'fixture-hash', schema_sha256: schemaSha256(schema),
  };
  server.on('connection', (socket, request) => {
    connections.push({ socket, request });
    socket.send('{"type":"ready"}');
    socket.on('message', data => {
      const text = data.toString();
      if (text === 'ping') {
        socket.send('pong');
        return;
      }
      const message = JSON.parse(text);
      calls.receipts.push(message);
      if (loseReceipt && calls.receipts.length === 1) socket.terminate();
      else socket.send(JSON.stringify({ type: 'completed', call_id: message.call_id, status: message.status }));
    });
  });
  const hosted = new PlaytestHostedClient({
    url: 'https://fixture.invalid/mcp',
    auth: async () => ({ ok: true, token: auth }),
    createWebSocket: (url, options) => {
      attempts.push({ url: String(url), options });
      return new WebSocket(`ws://127.0.0.1:${server.address().port}${new URL(url).pathname}`, options);
    },
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://fixture.invalid/mcp');
      assert.equal(init.headers.Authorization, `Bearer ${auth}`);
      const message = JSON.parse(init.body);
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 });
      let result = { protocolVersion: '2025-03-26' };
      if (message.method === 'tools/call') {
        const { name, arguments: args } = message.params;
        requests.push({ name, args });
        if (name === 'project_identify') result = project;
        if (name === 'editor_relay_register') result = { catalog_sha256: 'fixture-hash' };
        if (name === 'editor_relay_poll') {
          calls.polls++;
          result = { status: 'idle', command: null };
          if (calls.claim) {
            result = { status: 'dispatched', command };
            calls.claim = false;
          }
        }
        if (name === 'editor_relay_complete') calls.completed.push(args);
        result = { structuredContent: result };
      }
      return Response.json({ jsonrpc: '2.0', id: message.id, result });
    },
  });
  const client = makeClient(async () => { calls.native++; return { content: [{ type: 'text', text: 'fixture result' }] }; });
  const transportClock = legacy ? {
    now: () => performance.now() * 100,
    setTimer: (fn, delay) => setTimeout(fn, delay / 100),
    random: () => 0.5,
  } : undefined;
  const started = await startEditorRelay({ project_id: 'city', machine_id: 'fixture-machine' }, {
    hosted, client, discover: async () => discovery, transportClock,
  });
  return { connections, attempts, calls, requests, started, auth, command };
}

async function waitFor(predicate, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!predicate() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(predicate(), 'fixture condition did not occur within its deadline');
}

test('v2 receives commands and repeats only a lost receipt over HTTPS', async t => {
  const f = await socketFixture(t, { loseReceipt: true });
  await waitFor(() => f.connections.length === 1);
  const first = f.connections[0];
  const scope = f.requests.find(request => request.name === 'editor_relay_register').args;
  assert.equal(f.attempts[0].url, 'wss://fixture.invalid/mcp/editor-relay/notifications/v2');
  assert.equal(f.attempts[0].options.followRedirects, false);
  assert.equal(first.request.headers.authorization, `Bearer ${f.auth}`);
  assert.equal(first.request.headers['x-uefnmcp-org-id'], scope.org_id);
  assert.equal(first.request.headers['x-uefnmcp-project-id'], scope.project_id);
  assert.equal(first.request.headers['x-uefnmcp-machine-id'], scope.machine_id);
  assert.equal(first.request.headers['x-uefnmcp-session-nonce'], scope.session_nonce);
  assert.ok(!JSON.stringify(f.started).includes(scope.session_nonce));
  assert.ok(!JSON.stringify(f.started).includes(f.auth));

  first.socket.send('{"com.uefnmcp/studio-unread":true}');
  first.socket.send('{"type":"completed"}');
  const frame = JSON.stringify({ type: 'command', command: f.command });
  first.socket.send(Buffer.from(frame));
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(f.calls.polls, 0);
  assert.equal(f.calls.native, 0);

  first.socket.send(frame);
  first.socket.send(frame);
  await waitFor(() => f.calls.completed.length === 1 && f.connections.length === 2);
  const { type, ...receipt } = f.calls.receipts[0];
  assert.equal(type, 'complete');
  assert.deepEqual(f.calls.completed[0], {
    org_id: scope.org_id, project_id: scope.project_id, machine_id: scope.machine_id, session_nonce: scope.session_nonce,
    ...receipt,
  });
  assert.equal(f.calls.native, 1);
  assert.equal(f.connections[1].request.headers['x-uefnmcp-session-nonce'], scope.session_nonce);
  assert.equal(f.requests.filter(request => request.name === 'editor_relay_register').length, 1);

  f.connections[1].socket.send(frame);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(f.calls.native, 1);
  assert.equal(f.calls.receipts.length, 1);
});

test('old server stays functional through jittered HTTPS fallback while v2 keeps retrying', async t => {
  const f = await socketFixture(t, { legacy: true });
  await waitFor(() => f.calls.polls >= 1);
  f.calls.claim = true;
  await waitFor(() => f.calls.completed.length === 1);
  assert.equal(f.calls.native, 1);
  assert.equal(f.connections.length, 0);
  assert.equal(editorRelayStatus().state, 'running');
  assert.ok(!JSON.stringify(editorRelayStatus()).includes(f.auth));
});

test('a healthy v2 socket uses text ping/pong and waits without polling', async () => {
  const socket = new EventEmitter();
  const sent = [];
  socket.send = (text, callback) => { sent.push(text); callback(); };
  socket.terminate = () => {};
  const timers = new Map();
  const transport = editorRelayTransport({
    openSocket: () => socket,
    poll: () => assert.fail('a healthy socket cannot poll'),
    complete: () => assert.fail('an acknowledged receipt cannot go through HTTPS'),
    setTimer(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimer(fn) { timers.delete(fn); },
  });
  transport.start();
  try {
    await Promise.resolve();
    const next = transport.next();
    socket.emit('message', '{"type":"ready"}', false);
    await Promise.resolve();
    for (let i = 0; i < 12; i++) {
      const ping = [...timers.entries()].find(([, delay]) => delay === 27000)?.[0];
      assert.ok(ping, 'keepalive timer is armed');
      timers.delete(ping);
      ping();
      socket.emit('message', 'pong', false);
      assert.equal(transport.online, true);
    }
    const command = { call_id: 'one', dispatch_token: 'claim' };
    socket.emit('message', JSON.stringify({ type: 'command', command }), false);
    assert.deepEqual(await next, command);
    const receipt = { ...command, status: 'completed', result: 'ok' };
    const finished = transport.complete(receipt, () => false);
    socket.emit('message', '{"type":"completed","call_id":"one","status":"completed"}', false);
    await finished;
    assert.deepEqual(sent.slice(0, -1), Array(12).fill('ping'));
    assert.deepEqual(JSON.parse(sent.at(-1)), { type: 'complete', ...receipt });
  } finally {
    transport.close();
  }
});

test('reconnect backoff is jittered, capped at a minute, and continues at the cap', async () => {
  let attempts = 0;
  const timers = [];
  const canceled = [];
  const transport = editorRelayTransport({
    openSocket() { attempts++; throw new Error('connection refused'); },
    setTimer(fn, delay) { timers.push({ fn, delay }); return fn; },
    clearTimer(fn) { if (fn) canceled.push(fn); },
    random: () => 0.75,
  });
  transport.start();
  try {
    for (const delay of [438, 875, 1750, 3500, 7000, 14000, 28000, 52500, 52500, 52500]) {
      const scheduled = timers.shift();
      assert.equal(scheduled.delay, delay);
      scheduled.fn();
    }
    assert.equal(attempts, 11);
  } finally {
    transport.close();
  }
  assert.deepEqual(canceled, [timers[0].fn]);
});

test('the resident supervisor leaves a replaced registration alone', async t => {
  const f = await socketFixture(t);
  await waitFor(() => f.connections.length === 1);
  f.connections[0].socket.close(1008, 'Connector session replaced');
  await waitFor(() => editorRelayStatus().state === 'failed');
  const status = await superviseEditorRelay({ env: { UEFN_HOSTED_PROJECT_ID: 'city' } });
  assert.equal(status.error, 'editor_relay_session_replaced');
  assert.equal(f.attempts.length, 1);
  assert.equal(f.calls.polls, 0);
});

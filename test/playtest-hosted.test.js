import test from 'node:test';
import assert from 'node:assert/strict';
import { PlaytestHostedClient, evidenceUploadReceipt, redactEvidence } from '../src/playtest-hosted.js';
import { runWithCaller } from '../src/request-context.js';

function server({ failTool = false } = {}) {
  const requests = [];
  return { requests, fetchImpl: async (_url, init) => {
    const message = JSON.parse(init.body);
    requests.push({ message, headers: new Headers(init.headers), redirect: init.redirect });
    if (message.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (message.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }, { headers: { 'mcp-session-id': 'one-session' } });
    if (failTool) throw new Error('connection lost after dispatch');
    return Response.json({ jsonrpc: '2.0', id: message.id, result: { structuredContent: { ok: true, called: message.params.name } } });
  } };
}

test('two hosted calls reuse one authenticated MCP session', async () => {
  const mock = server(); let authCalls = 0;
  const client = new PlaytestHostedClient({ url: 'https://example.test/mcp', fetchImpl: mock.fetchImpl, auth: async () => { authCalls++; return { ok: true, token: 'inert-test-token' }; } });
  assert.equal((await client.call('playtest_run_create', { request_id: 'one' })).called, 'playtest_run_create');
  assert.equal((await client.call('playtest_run_get', { run_id: 'one' })).called, 'playtest_run_get');
  assert.equal(authCalls, 3); // Initial sign-in plus silent refresh before each new call.
  assert.deepEqual(mock.requests.map(r => r.message.method), ['initialize', 'notifications/initialized', 'tools/call', 'tools/call']);
  for (const request of mock.requests.slice(1)) assert.equal(request.headers.get('mcp-session-id'), 'one-session');
  assert.equal(mock.requests[2].message.id + 1, mock.requests[3].message.id);
  assert.ok(mock.requests.every(r => r.redirect === 'error'));
});

test('ambiguous hosted mutation error is not replayed or reauthenticated after dispatch', async () => {
  const mock = server({ failTool: true }); let authCalls = 0;
  const client = new PlaytestHostedClient({ url: 'https://example.test/mcp', fetchImpl: mock.fetchImpl, auth: async () => { authCalls++; return { ok: true, token: 'fixture' }; } });
  await assert.rejects(client.call('playtest_run_update', { event_id: 'retained-event' }), /connection lost/);
  assert.equal(mock.requests.filter(r => r.message.method === 'tools/call').length, 1);
  assert.equal(authCalls, 2);
});

test('new outbound requests silently rotate OAuth without reinitializing or replaying', async () => {
  const mock = server(); const options = [];
  const client = new PlaytestHostedClient({ url: 'https://example.test/mcp', fetchImpl: mock.fetchImpl,
    auth: async args => { options.push(args); return { ok: true, token: `account-token-${options.length}` }; } });
  await client.call('editor_relay_poll', {});
  await client.call('editor_relay_complete', { call_id: 'once' });
  assert.equal(mock.requests.filter(r => r.message.method === 'initialize').length, 1);
  assert.equal(mock.requests[2].headers.get('authorization'), 'Bearer account-token-2');
  assert.equal(mock.requests[3].headers.get('authorization'), 'Bearer account-token-3');
  assert.equal(options[0].oauth.interactive, true);
  assert.ok(options.slice(1).every(args => args.oauth.interactive === false));
  assert.equal(mock.requests.filter(r => r.message.params?.name === 'editor_relay_complete').length, 1);
});

test('failed silent refresh refuses before a new mutation is dispatched', async () => {
  const mock = server(); let calls = 0;
  const client = new PlaytestHostedClient({ url: 'https://example.test/mcp', fetchImpl: mock.fetchImpl,
    auth: async () => ++calls === 1 ? { ok: true, token: 'initial' } : { ok: false } });
  await assert.rejects(client.call('editor_relay_complete', {}), /authentication_required/);
  assert.equal(mock.requests.filter(r => r.message.method === 'tools/call').length, 0);
});

test('retained LAN clients never refresh through another caller or the owner', async () => {
  const mock = server(); let ownerAuthCalls = 0; let client;
  await runWithCaller({ uid: 'member', token: 'member-original' }, async () => {
    client = new PlaytestHostedClient({ url: 'https://example.test/mcp', fetchImpl: mock.fetchImpl,
      auth: async () => { ownerAuthCalls++; return { ok: true, token: 'owner-must-never-be-used' }; } });
    await client.call('editor_relay_poll', {});
  });
  const before = mock.requests.length;
  await assert.rejects(client.call('editor_relay_complete', {}), /caller_authentication_required/);
  await assert.rejects(runWithCaller({ uid: 'member', token: '' }, () => client.call('editor_relay_complete', {})), /caller_authentication_required/);
  await assert.rejects(runWithCaller({ uid: 'other', token: 'other' }, () => client.call('editor_relay_complete', {})), /caller_authentication_required/);
  assert.equal(mock.requests.length, before);
  assert.equal(ownerAuthCalls, 0);
  await runWithCaller({ uid: 'member', token: 'member-refreshed' }, () => client.call('editor_relay_poll', {}));
  assert.equal(mock.requests.at(-1).headers.get('authorization'), 'Bearer member-refreshed');
});

test('LAN hosted calls use the caller bearer and never owner credentials', async () => {
  const previous = process.env.HOSTED_MCP_KEY;
  process.env.HOSTED_MCP_KEY = 'uefn_sk_owner_fixture_only_123456';
  try {
    const mock = server();
    await runWithCaller({ uid: 'member-a', token: 'member-a-bearer' }, async () => {
      const client = new PlaytestHostedClient({ url: 'https://example.test/mcp', fetchImpl: mock.fetchImpl });
      await client.call('playtest_run_get', { run_id: 'fixture' });
    });
    assert.ok(mock.requests.every(r => r.headers.get('authorization') === 'Bearer member-a-bearer'));
    const missing = server();
    await assert.rejects(runWithCaller({ uid: 'member-b', token: '' }, async () => {
      const client = new PlaytestHostedClient({ url: 'https://example.test/mcp', fetchImpl: missing.fetchImpl });
      await client.call('playtest_run_get', { run_id: 'fixture' });
    }), /authentication_required/);
    assert.equal(missing.requests.length, 0);
  } finally { if (previous === undefined) delete process.env.HOSTED_MCP_KEY; else process.env.HOSTED_MCP_KEY = previous; }
});

test('evidence upload returns top-level revision and evidence id and sha256', () => {
  const sha = 'a'.repeat(64);
  const body = { revision: 4, evidence: { id: 'ev-1', sha256: sha, kind: 'screenshot' } };
  assert.deepEqual(evidenceUploadReceipt(body, sha), body);
  assert.equal(evidenceUploadReceipt(body, sha).evidence.kind, 'screenshot');
  assert.throws(() => evidenceUploadReceipt({ result: body }, sha), /evidence_upload_shape_invalid/);
  assert.throws(() => evidenceUploadReceipt({ ...body, r2_key: 'objects/private' }, sha), /evidence_upload_shape_invalid/);
  assert.throws(() => evidenceUploadReceipt({ revision: 1, evidence: { id: 'ev-3' } }, sha), /evidence_sha256_missing/);
  assert.throws(() => evidenceUploadReceipt({ evidence: { id: 'ev-4', sha256: sha } }, sha), /evidence_revision_missing/);
  assert.throws(() => evidenceUploadReceipt({ run: { revision: 2 }, evidence: { id: 'ev-5', sha256: sha } }, sha), /evidence_revision_missing/);
  assert.throws(() => evidenceUploadReceipt({ revision: 1, evidence: { id: 'ev-6', sha256: 'b'.repeat(64) } }, sha), /evidence_sha256_mismatch/);
});

test('evidence redaction removes nested credentials without removing model measurements', () => {
  const result = redactEvidence({ authorization: 'Bearer sensitive', error: 'password=unsafe token=unsafe', model: 'jev-1.14.0', probability: .9 });
  assert.equal(result.authorization, '[REDACTED]');
  assert.ok(!JSON.stringify(result).includes('unsafe'));
  assert.equal(result.probability, .9);
});

test('relay WebSocket refreshes its bearer and uses the registered HTTPS origin', async () => {
  const mock = server();
  const url = new URL('https://example.test/mcp?existing_session=fixture');
  const attempts = [];
  const socket = {};
  let token = 'fixture-bearer';
  const client = new PlaytestHostedClient({
    url,
    fetchImpl: mock.fetchImpl,
    auth: async () => ({ ok: true, token }),
    createWebSocket: (target, options) => { attempts.push({ url: String(target), headers: options.headers }); return socket; },
  });
  const scope = { org_id: 'personal_fixture', project_id: 'city', machine_id: 'fixture', session_nonce: 'fixture-session-1234' };
  assert.equal(await client.openEditorRelayNotifications(scope), null);
  await client.call('editor_relay_register', scope);
  token = 'fixture-refreshed';
  assert.equal(await client.openEditorRelayNotifications(scope), socket);
  assert.equal(attempts[0].url, 'wss://example.test/mcp/editor-relay/notifications/v2');
  assert.equal(attempts[0].headers.Authorization, 'Bearer fixture-refreshed');
  url.hostname = 'different.test';
  assert.equal(await client.openEditorRelayNotifications(scope), null);
  assert.equal(attempts.length, 1);
});

test('evidence 413 recognizes the legacy count-limit receipt without replaying the upload', async () => {
  const mock = server();
  let uploads = 0;
  const receipt = { error: { code: 'payload_too_large', message: 'Run evidence limit reached.' } };
  const client = new PlaytestHostedClient({ url: 'https://example.test/mcp', auth: async () => ({ ok: true, token: 'fixture' }),
    fetchImpl: (url, init) => {
      if (!String(url).includes('/mcp-api/playtests/evidence')) return mock.fetchImpl(url, init);
      uploads++;
      return Response.json(receipt, { status: 413 });
    },
  });
  await assert.rejects(client.upload({ project_id: 'island', run_id: 'run', client_id: 'desktop' }, {
    bytes: Buffer.from('{"fixture":"small log payload"}'), filename: 'probe.json', kind: 'client_log', contentType: 'application/json',
  }), { message: 'evidence_upload_http_413: Run evidence limit reached.', status: 413, reason: 'run_evidence_count_limit' });
  assert.equal(uploads, 1);
});

test('evidence 413 leaves an unrecognized limit unspecified and never echoes the response body', async () => {
  const mock = server();
  const scope = { project_id: 'island', run_id: 'run', client_id: 'desktop' };
  const evidence = { bytes: Buffer.from('{}'), filename: 'probe.json', kind: 'client_log', contentType: 'application/json' };
  const fixtures = [
    new Response('<html>Bearer fixture-secret</html>', { status: 413, headers: { 'content-type': 'text/html' } }),
    Response.json({ error: { code: 'payload_too_large', message: 'Bearer fixture-secret' } }, { status: 413 }),
    Response.json({ error: { code: 'different_error', message: 'Run evidence limit reached.' } }, { status: 413 }),
    Response.json({ error: { code: 'payload_too_large', reason: 'private-marker', limit: 2000 } }, { status: 413 }),
    Response.json({ padding: 'x'.repeat(5000), error: { code: 'payload_too_large', message: 'Run evidence limit reached.' } }, { status: 413 }),
  ];
  for (const response of fixtures) {
    const client = new PlaytestHostedClient({ url: 'https://example.test/mcp', auth: async () => ({ ok: true, token: 'fixture' }),
      fetchImpl: (url, init) => String(url).includes('/mcp-api/playtests/evidence') ? response : mock.fetchImpl(url, init),
    });
    await assert.rejects(client.upload(scope, evidence), { message: 'evidence_upload_http_413: Hosted evidence admission limit unavailable.' });
  }
});

test('evidence quota errors report only the effective server-supplied count or byte limit', async () => {
  const scope = { project_id: 'island', run_id: 'run', client_id: 'desktop' };
  const evidence = { bytes: Buffer.from('{}'), filename: 'probe.json', kind: 'client_log', contentType: 'application/json' };
  for (const [reason, limit, message] of [
    ['run_evidence_count_limit', 2000, 'Run evidence limit reached (2000 items per run).'],
    ['run_evidence_count_limit', 450, 'Run evidence limit reached (450 items per run).'],
    ['run_evidence_byte_limit', 268435456, 'Run evidence byte budget reached (268435456 bytes per run).'],
    ['run_evidence_count_limit', 'private-marker', 'Run evidence limit reached.'],
  ]) {
    const mock = server();
    const client = new PlaytestHostedClient({ url: 'https://example.test/mcp', auth: async () => ({ ok: true, token: 'fixture' }),
      fetchImpl: (url, init) => String(url).includes('/mcp-api/playtests/evidence')
        ? Response.json({ error: { code: 'payload_too_large', reason, limit, message: 'private-marker' } }, { status: 413 })
        : mock.fetchImpl(url, init),
    });
    await assert.rejects(client.upload(scope, evidence), { message: 'evidence_upload_http_413: ' + message,
      status: 413, code: 'payload_too_large', reason, ...(typeof limit === 'number' ? { limit } : {}) });
  }
});

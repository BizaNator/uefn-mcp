import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareOperatorInput, redeemOperatorInput, rememberSharedOperatorPC } from '../src/operator-seat.js';
import { PlaytestHostedClient } from '../src/playtest-hosted.js';
import { runWithCaller } from '../src/request-context.js';

const endpoint = 'https://uefnmcp.com/mcp';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'seat-input-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'operator-seat.json');
}

test('only official host check-in marks a PC managed; unknown response keeps known scope', async t => {
  const path = fixture(t);
  const machineId = 'fixture';
  const action = { cmd: 'type', text: 'inert 😀' };
  const checkin = { studios: [{ ok: true, org_id: 'studio', account_uid: 'fixture-owner', operator_seat_managed: true }] };
  rememberSharedOperatorPC({ endpoint: 'https://foreign.invalid/mcp', machineId, checkin }, path);
  runWithCaller({ uid: 'remote', token: 'inert' },
    () => rememberSharedOperatorPC({ endpoint, machineId, checkin }, path));
  assert.equal(await prepareOperatorInput(action, { path }), action);
  rememberSharedOperatorPC({ endpoint, machineId, checkin }, path);
  rememberSharedOperatorPC({ endpoint, machineId, checkin: { studios: [] } }, path);
  await assert.rejects(prepareOperatorInput(action, { path, hosted: {
    call: async () => { throw new Error('legacy_gateway_has_no_seat_tool'); },
  } }), /operator_seat_not_held/);
  const hosted = { call: async (name, fields) => {
    assert.equal(name, 'studio_machine_seat');
    assert.deepEqual(fields, { org_id: 'studio', machine_id: machineId, pc_account: 'fixture-owner', op: 'issue',
      action_digest: createHash('sha256').update(JSON.stringify(action)).digest('hex') });
    return { result: 'issued', seat_receipt: 'one-use-token' };
  } };
  assert.deepEqual(await prepareOperatorInput(action, { path, hosted }), {
    cmd: 'operator_seat_dispatch', action_cmd: 'type', seat_org_id: 'studio',
    seat_action: JSON.stringify(action),
    seat_dispatch_receipt: 'one-use-token',
  });
  const screenshot = { cmd: 'window_screenshot' };
  assert.equal(await prepareOperatorInput(screenshot, { path }), screenshot);
  const unshare = { studios: [{ ...checkin.studios[0], operator_seat_managed: false }] };
  rememberSharedOperatorPC({ endpoint, machineId, checkin: unshare }, path);
  assert.equal(await prepareOperatorInput(action, { path }), action);
});

test('managed input checks loopback and the bridge wire cap before issuing a receipt', async t => {
  const path = fixture(t);
  const harmless = { cmd: 'key', name: 'x' };
  const hosted = { call: async () => assert.fail('Rejected requests cannot issue a receipt') };
  assert.equal(await prepareOperatorInput(harmless, { path, host: 'remote.invalid', hosted }), harmless);
  rememberSharedOperatorPC({ endpoint, machineId: 'fixture',
    checkin: { studios: [{ ok: true, org_id: 'studio', account_uid: 'fixture-owner', operator_seat_managed: true }] } }, path);
  await assert.rejects(prepareOperatorInput(harmless, { path, host: 'remote.invalid', hosted }),
    /operator_seat_requires_local_bridge/);
  // The action fits on its own but escaping it again makes the bridge envelope too large.
  const large = { cmd: 'type', text: '"'.repeat(20_000) };
  assert.ok(Buffer.byteLength(JSON.stringify(large)) < 64 * 1024);
  await assert.rejects(prepareOperatorInput(large, { path, hosted }), /operator_seat_action_too_large/);
});

test('local redemption uses the enrolled machine capability and pinned endpoint', async t => {
  const path = fixture(t);
  rememberSharedOperatorPC({ endpoint, machineId: 'fixture',
    checkin: { studios: [{ ok: true, org_id: 'studio', account_uid: 'fixture-owner', operator_seat_managed: true }] } }, path);
  const input = { receipt: 'one-use-token', digest: 'f'.repeat(64), org_id: 'studio' };
  const hosted = { call: async (name, fields) => {
    assert.equal(name, 'studio_machine_seat');
    assert.deepEqual(fields, { org_id: 'studio', machine_id: 'fixture', op: 'host_capability' });
    return { result: 'host_capability', account_uid: 'fixture-owner',
      machine_id: 'fixture', org_id: 'studio', host_capability: 'inert-host-capability' };
  } };
  const fetchImpl = async (url, options) => {
    assert.equal(String(url), 'https://uefnmcp.com/mcp-api/machines/seat/redeem');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer inert-host-capability');
    assert.deepEqual(JSON.parse(options.body), { seat_receipt: input.receipt, action_digest: input.digest });
    return new Response('{"result":"redeemed"}');
  };
  assert.equal(await redeemOperatorInput(input, { path, hosted, fetchImpl }), true);
  assert.equal(await redeemOperatorInput({ ...input, org_id: 'foreign' }, { path, hosted, fetchImpl }), false);
  assert.equal(await runWithCaller({ uid: 'remote', token: 'never-use' },
    () => redeemOperatorInput(input, { path, hosted, fetchImpl })), false);
});


test('MCP transport preserves the receipt alongside result and uses ordinary caller auth', async t => {
  const path = fixture(t);
  rememberSharedOperatorPC({ endpoint, machineId: 'fixture',
    checkin: { studios: [{ ok: true, org_id: 'studio', account_uid: 'fixture-owner', operator_seat_managed: true }] } }, path);
  const hosted = new PlaytestHostedClient({
    url: endpoint,
    auth: () => assert.fail('LAN caller must not borrow the PC owner credential'),
    fetchImpl: async (_url, opts) => {
      assert.equal(opts.headers.Authorization, 'Bearer inert-requester');
      const req = JSON.parse(opts.body);
      if (req.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: req.id, result: {} });
      if (req.method === 'notifications/initialized') return new Response(null, { status: 202 });
      assert.equal(req.params.name, 'studio_machine_seat');
      return Response.json({ jsonrpc: '2.0', id: req.id,
        result: { structuredContent: { result: 'issued', seat_receipt: 'one-use-token' } } });
    },
  });
  const prepared = await runWithCaller({ uid: 'remote', token: 'inert-requester' },
    () => prepareOperatorInput({ cmd: 'key', name: 'x' }, { path, hosted }));
  assert.equal(prepared.seat_dispatch_receipt, 'one-use-token');
});

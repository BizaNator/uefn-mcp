import assert from 'node:assert/strict';
import test from 'node:test';
import { PlaytestHostedClient } from '../src/playtest-hosted.js';

const success = (version) => ({ result: { structuredContent: { studios: [],
  ...(version === undefined ? {} : { machine_health_version: version }),
} } });
const healthReport = () => ({ cpu_pct: 12.04, disk_free_gb: 101, disk_total_gb: 200,
  app_disk_free_gb: 101, app_disk_total_gb: 200, launcher_update: 1,
  project_volumes: [{ free_gb: 9.24, total_gb: 321, label: 'private' }], project_volumes_truncated: 1 });
const baseHealth = { cpu_pct: 12, disk_free_gb: 101, disk_total_gb: 200 };
const expandedHealth = { ...baseHealth, app_disk_free_gb: 101, app_disk_total_gb: 200, launcher_update: 1,
  project_volumes: [{ free_gb: 9.2, total_gb: 321 }], project_volumes_truncated: 1 };

function transport(handle) {
  const sent = [];
  let token = 'health-transport-fixture';
  const hosted = new PlaytestHostedClient({
    url: 'https://uefnmcp.com/mcp',
    auth: async () => ({ ok: true, token }),
    fetchImpl: async (_url, options) => {
      const rpc = JSON.parse(options.body);
      if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (rpc.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} });
      assert.equal(rpc.params.name, 'studio_machine_checkin_all');
      sent.push(rpc.params.arguments);
      return Response.json({ jsonrpc: '2.0', id: rpc.id, ...handle(rpc.params.arguments) });
    },
  });
  return { sent, rotate: () => { token += '-rotated'; }, check: machine_id => hosted.checkInMachine({ machine_id }, { healthReport }) };
}

test('expanded health requires a numeric capability from an authenticated check-in for the same PC', async () => {
  let version = '2';
  const { check, sent } = transport(() => success(version));
  await check('A');
  version = 2;
  await check('A');
  await check('A');
  await check('B');
  assert.deepEqual(sent.map(x => x.health), [baseHealth, baseHealth, expandedHealth, baseHealth]);
});

test('credential rotation requires a new capability receipt before expanded health', async () => {
  const { check, sent, rotate } = transport(() => success(2));
  await check('A');
  await check('A');
  rotate();
  await check('A');
  assert.deepEqual(sent.map(x => x.health), [baseHealth, expandedHealth, baseHealth]);
});

test('v2 downgrade preserves base health and immediately forgets the old capability', async () => {
  let version = 2;
  const { check, sent } = transport(fields => fields.health?.launcher_update && version !== 2
    ? { result: { isError: true, error: { code: 'bad_request', message: 'Invalid PC health snapshot.' } } }
    : success(version));
  await check('A');
  version = undefined;
  await check('A');
  await check('A');
  assert.deepEqual(sent.map(x => x.health), [baseHealth, expandedHealth, baseHealth, baseHealth]);
});

test('v2 rollback can fall back to the original heartbeat if the tool rejects health altogether', async () => {
  let version = 2;
  const { check, sent } = transport(fields => fields.health && version === undefined
    ? { error: { code: -32602, message: 'Unexpected property health' } }
    : success(version));
  await check('A');
  version = undefined;
  await check('A');
  await check('A');
  assert.deepEqual(sent.map(x => x.health), [baseHealth, expandedHealth, baseHealth, undefined, undefined]);
});

test('an application failure never triggers an expanded or legacy health replay', async () => {
  let failed = false;
  const { check, sent } = transport(() => failed
    ? { result: { isError: true, error: { code: 'temporarily_unavailable', message: 'Unexpected health write failure' } } }
    : success(2));
  await check('A');
  failed = true;
  await assert.rejects(check('A'), /Unexpected health write failure/);
  assert.deepEqual(sent.map(x => x.health), [baseHealth, expandedHealth]);
});

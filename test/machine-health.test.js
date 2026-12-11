import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanHealth, cpuBusy, createMachineHealthReport, parseNvidiaSmi } from '../src/machine-health.js';
import { PlaytestHostedClient } from '../src/playtest-hosted.js';

const endpoint = 'https://fixture.invalid/mcp';
const core = (user, idle) => ({ times: { user, nice: 0, sys: 0, irq: 0, idle } });

test('health keeps only known numbers in range, rounded', () => {
  assert.deepEqual(cleanHealth({ cpu_pct: 41.26, ram_pct: 101, gpu_pct: -1, temp_c: '70', disk_free_gb: 212.04, name: 'RTX' }),
    { cpu_pct: 41.3, disk_free_gb: 212 });
  assert.deepEqual(cleanHealth(null), {});
});

test('CPU use is the busy share since the last sample, and nothing on the first', () => {
  assert.equal(cpuBusy(null, [core(10, 10)]), null);
  assert.equal(cpuBusy([core(10, 10), core(0, 0)], [core(40, 20), core(10, 30)]), 50);
  assert.equal(cpuBusy([core(1, 1)], [core(1, 1), core(1, 1)]), null);
});

test('nvidia-smi gives the first GPU use and temperature', () => {
  assert.deepEqual(parseNvidiaSmi('37, 61\r\n12, 40\r\n'), { gpu_pct: 37, temp_c: 61 });
  assert.deepEqual(parseNvidiaSmi(''), {});
  assert.deepEqual(parseNvidiaSmi('[N/A], 55'), { temp_c: 55 });
});

test('the report reads each probe, survives a broken one, and can be turned off', async () => {
  assert.equal(createMachineHealthReport({ env: { UEFN_MACHINE_HEALTH: '0' } }), null);
  let n = 0;
  const report = createMachineHealthReport({ env: {}, deps: {
    cpus: () => (n++ ? [core(30, 10)] : [core(10, 10)]),
    mem: () => ({ total: 32, free: 8 }),
    statfs: () => ({ bavail: 100 * 1024 ** 2, bsize: 1024, blocks: 1000 * 1024 ** 2 }),
    nvidiaSmi: async () => '20, 66',
  } });
  assert.deepEqual(await report(), { ram_pct: 75, gpu_pct: 20, disk_free_gb: 100, disk_total_gb: 1000, temp_c: 66 });
  assert.equal((await report()).cpu_pct, 100);
  const broken = createMachineHealthReport({ env: {}, deps: {
    cpus: () => { throw Error('no'); }, mem: () => ({ total: 0, free: 0 }), statfs: () => { throw Error('gone'); },
    nvidiaSmi: async () => { throw Error('absent'); },
  } });
  assert.deepEqual(await broken(), {});
});

function transport(handler, calls) {
  return new PlaytestHostedClient({ url: endpoint, auth: async () => ({ ok: true, token: 'health-fixture-secret' }),
    fetchImpl: async (url, opts) => {
      const rpc = JSON.parse(opts.body);
      if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (rpc.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} });
      assert.equal(rpc.params.name, 'studio_machine_checkin_all');
      calls.push(rpc.params.arguments);
      return Response.json({ jsonrpc: '2.0', id: rpc.id, ...handler(rpc.params.arguments) });
    } });
}

test('the check-in carries health, leaves an empty report out, and an older endpoint retries once without it', async () => {
  const args = { machine_id: 'fixture-pc' };
  const sent = [];
  const ok = transport(() => ({ result: { structuredContent: { studios: [] } } }), sent);
  await ok.checkInMachine(args, { healthReport: async () => ({ cpu_pct: 12 }) });
  await ok.checkInMachine(args, { healthReport: async () => ({}) });
  await ok.checkInMachine(args, { healthReport: async () => { throw Error('probe'); } });
  assert.deepEqual(sent.map(c => c.health), [{ cpu_pct: 12 }, undefined, undefined]);

  const calls = [];
  let probes = 0;
  const old = transport(fields => (Object.hasOwn(fields, 'health')
    ? { error: { code: -32602, message: 'Unexpected property health' } }
    : { result: { structuredContent: { studios: [] } } }), calls);
  const healthReport = async () => { probes++; return { ram_pct: 50 }; };
  await old.checkInMachine(args, { healthReport });
  await old.checkInMachine(args, { healthReport });
  assert.equal(probes, 1);
  assert.deepEqual(calls.map(c => c.health), [{ ram_pct: 50 }, undefined, undefined]);
});

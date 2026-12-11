import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanHealth, cpuBusy, createMachineHealthReport, parseNvidiaSmi } from '../src/machine-health.js';
import { PlaytestHostedClient } from '../src/playtest-hosted.js';
import { presenceTick } from '../src/machine-presence.js';

const endpoint = 'https://uefnmcp.com/mcp';
const flush = () => new Promise(resolve => setImmediate(resolve));
const core = (user, idle) => ({ times: { user, nice: 0, sys: 0, irq: 0, idle } });

test('health keeps only known numbers in range, rounded', () => {
  assert.deepEqual(cleanHealth({ cpu_pct: 41.26, ram_pct: 101, gpu_pct: -1, temp_c: '70', disk_free_gb: 212.04, name: 'RTX' }),
    { cpu_pct: 41.3, disk_free_gb: 212 });
  assert.deepEqual(cleanHealth(null), {});
  assert.deepEqual(cleanHealth({ disk_free_gb: 12, disk_total_gb: 10, cpu_pct: NaN, gpu_pct: Infinity, temp_c: -1 }), {});
  assert.deepEqual(cleanHealth(Object.create({ gpu_pct: 55 })), {});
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
  assert.deepEqual(parseNvidiaSmi(' , '), {});
  assert.deepEqual(parseNvidiaSmi('0x20, 58'), { temp_c: 58 });
  assert.deepEqual(parseNvidiaSmi('0, 0'), { gpu_pct: 0, temp_c: 0 });
  assert.deepEqual(parseNvidiaSmi('40, 60, device'), {});
});

test('Windows probes leave the heartbeat ready, use only one driver subprocess, and expire held readings', async () => {
  assert.equal(createMachineHealthReport({ platform: 'win32', env: { UEFN_MACHINE_HEALTH: '0' } }), null);
  assert.equal(createMachineHealthReport({ platform: 'linux', env: {} }), null);
  let now = 0;
  let cpuCall = 0;
  let diskCalls = 0;
  let gpuCalls = 0;
  let completeGpu;
  const report = createMachineHealthReport({ platform: 'win32', env: {}, deps: {
    clock: () => now,
    cpus: () => [core(10 + ((cpuCall++) * 10), 10)],
    mem: () => ({ total: 32, free: 8 }),
    homedir: () => 'C:\\Users\\synthetic',
    statfs: async root => {
      assert.equal(root,'C:\\');
      diskCalls++;
      return { bavail: 100 * 1024 ** 2, bsize: 1024, blocks: 1000 * 1024 ** 2 };
    },
    access: async file => assert.equal(file, 'C:\\Windows\\System32\\nvidia-smi.exe'),
    execFile: (file, args, opts, done) => {
      gpuCalls++;
      assert.equal(file, 'C:\\Windows\\System32\\nvidia-smi.exe');
      assert.deepEqual(args, ['--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits']);
      assert.deepEqual(opts, { timeout: 3000, windowsHide: true, maxBuffer: 16 * 1024, shell: false });
      completeGpu = done;
    },
  } });
  assert.deepEqual(report(), { ram_pct: 75 });
  await flush();
  assert.deepEqual(report(), { cpu_pct: 100, ram_pct: 75, disk_free_gb: 100, disk_total_gb: 1000 });
  assert.equal(gpuCalls, 1);
  now = 2 * 60_000;
  report(); report();
  await flush();
  assert.equal(gpuCalls, 1);
  completeGpu(null, '20, 66');
  await flush();
  assert.equal(report().gpu_pct, 20);
  await flush();
  assert.equal(gpuCalls, 2);
  now = 7 * 60_000;
  assert.equal(report().gpu_pct, undefined);
  assert.equal(report().disk_free_gb, undefined);
  await flush();
  assert.equal(diskCalls, 2);
  report.suspend();
  completeGpu(null, '21, 67');
  await flush();
  assert.deepEqual(report(), { ram_pct: 75 });
});

test('redirected profiles and a missing driver omit their readings with no repeated driver search', async () => {
  let lookups = 0;
  let diskCalls = 0;
  let now = 0;
  const report = createMachineHealthReport({ platform: 'win32', env: {}, deps: {
    clock: () => now,
    cpus: () => { throw Error('cpu'); }, mem: () => ({ total: 0, free: 0 }),
    homedir: () => 'Z:\\user',
    statfs: () => { diskCalls++; },
    access: () => { lookups++; throw Error('missing'); },
    execFile: () => assert.fail('missing NVIDIA driver must never execute'),
  } });
  assert.deepEqual(report(), {});
  await flush();
  now = 60 * 60_000;
  assert.deepEqual(report(), {});
  await flush();
  assert.equal(lookups, 2);
  assert.equal(diskCalls, 0);
});

function transport(handler, calls, url = endpoint) {
  return new PlaytestHostedClient({ url, auth: async () => ({ ok: true, token: 'health-fixture-secret' }),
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
  await ok.checkInMachine(args, { healthReport: async () => ({ cpu_pct: 12, process_name: 'private.exe', temp_c: 151 }) });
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


test('health stays behind official-host and current-owner privacy checks', async () => {
  const args = { machine_id: 'fixture', health: { cpu_pct: 99 } };
  const sent = [];
  const ok = () => ({ result: { structuredContent: { studios: [] } } });
  const custom = transport(ok, sent, 'https://fixture.invalid/mcp');
  let probes = 0;
  let suspends = 0;
  let allowed = true;
  const healthReport = Object.assign(async () => {
    probes++;
    allowed = false;
    return { gpu_pct: 40 };
  }, { suspend: () => suspends++ });
  await custom.checkInMachine(args, { healthReport });
  const official = transport(ok, sent);
  await official.checkInMachine(args, { healthReport, privacy: { allowed: () => allowed } });
  await official.checkInMachine(args, { healthReport, privacy: { allowed: () => allowed } });
  assert.equal(probes, 1);
  assert.equal(suspends, 3);
  assert.ok(sent.every(fields => fields.health === undefined));
});

test('an application failure mentioning health is never replayed', async () => {
  const sent = [];
  const error = { result: { isError: true, error: { code: 'failed', message: 'Unexpected health write failure' } } };
  const hosted = transport(() => error, sent);
  await assert.rejects(hosted.checkInMachine({ machine_id: 'fixture' }, { healthReport: () => ({ cpu_pct: 1 }) }),
    /Unexpected health write failure/);
  assert.equal(sent.length, 1);
});

test('the ordinary signed Windows presence tick carries only a checked sample', async () => {
  const sent = [];
  const hosted = transport(() => ({ result: { structuredContent: { studios: [] } } }), sent);
  const tick = {
    env: {}, hosted, machineId: 'fixture-pc', signedIn: async () => true, checkUefn: async () => false,
    health: () => ({ cpu_pct: 4.981, disk_free_gb: 10, disk_total_gb: 32, path: 'local-only' }),
  };
  assert.equal((await presenceTick(tick)).state, 'ok');
  assert.deepEqual(sent[0].health, { cpu_pct: 5, disk_free_gb: 10, disk_total_gb: 32 });
  assert.equal(sent[0].uefn_running, false);
  assert.equal((await presenceTick({ ...tick, env: { UEFN_MACHINE_PRESENCE: '0' } })).state, 'disabled');
  assert.equal(sent.length, 1);
});

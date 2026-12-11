import test from 'node:test';
import assert from 'node:assert/strict';
import { appDiskRoot, cleanHealth, cpuBusy, createMachineHealthReport, diskLow, healthChanged, parseNvidiaSmi, readEpicUpdates } from '../src/machine-health.js';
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

const settle = async () => { for (let i = 0; i < 20; i++) await flush(); };
const GBs = n => ({ bavail: n * 1_000_000, bsize: 1000, blocks: 0 });
const drive = (free, total) => ({ bavail: free * 1_000_000, bsize: 1000, blocks: total * 1_000_000 });

function epicFs({ launcher = 1, update = 2, installed = [{ AppName: 'Fortnite', bIsIncompleteInstall: false }], pending = [] } = {}) {
  const files = new Map();
  installed.forEach((item, i) => files.set(`I${i}.item`, item));
  pending.forEach((item, i) => files.set(`P${i}.item`, item));
  return {
    stat: async file => {
      if (file.endsWith('\\Launcher.manifest') && launcher) return { mtimeMs: launcher };
      if (file.endsWith('\\LauncherUpdate.manifest') && update) return { mtimeMs: update };
      throw Error('missing');
    },
    readdir: async dir => dir.endsWith('\\Pending') ? pending.map((_, i) => `P${i}.item`) : [...installed.map((_, i) => `I${i}.item`), 'Pending'],
    readFile: async file => `\uFEFF${JSON.stringify(files.get(file.split('\\').pop()))}`,
  };
}

test('Windows probes measure the app disk and each project disk, read pending updates, and stay quiet between changes', async () => {
  assert.equal(createMachineHealthReport({ platform: 'win32', env: { UEFN_MACHINE_HEALTH: '0' } }), null);
  assert.equal(createMachineHealthReport({ platform: 'linux', env: {} }), null);
  let now = 0;
  let cpuCall = 0;
  let ram = { total: 32, free: 8 };
  const roots = [];
  let folderReads = 0;
  let gpuCalls = 0;
  const report = createMachineHealthReport({ platform: 'win32', env: { SystemDrive: 'C:', ProgramData: 'C:\\ProgramData' }, deps: {
    clock: () => now,
    cpus: () => [core(10 + ((cpuCall++) * 10), 10)],
    mem: () => ram,
    projectFolders: async () => { folderReads++; return ['d:\\P4\\Isle', '\\\\nas\\share\\Isle', 'D:\\Other', 'E:\\Isle2', 42]; },
    statfs: async root => {
      roots.push(root);
      return root === 'C:\\' ? drive(80, 500) : root === 'D:\\' ? drive(14.4, 2000) : root === 'E:\\' ? drive(500, 1000) : GBs(1);
    },
    access: async file => assert.equal(file, 'C:\\Windows\\System32\\nvidia-smi.exe'),
    execFile: (file, args, opts, done) => { gpuCalls++; done(null, '20, 66'); },
    fs: epicFs(),
  } });
  assert.deepEqual(report(), { ram_pct: 75 });
  await settle();
  now = 60_000;
  const full = report();
  assert.deepEqual(full, { cpu_pct: 100, ram_pct: 75, gpu_pct: 20, temp_c: 66,
    app_disk_free_gb: 80, app_disk_total_gb: 500, project_disk_free_gb: 14.4, project_disk_total_gb: 2000,
    disk_free_gb: 14.4, disk_total_gb: 2000, launcher_update: 1, fortnite_update: 0 });
  // One statfs per local drive; a network share is never measured.
  assert.deepEqual(roots, ['C:\\', 'D:\\', 'E:\\']);
  // Nothing new: nothing sent, and the server keeps the last report.
  now = 2 * 60_000;
  assert.deepEqual(report(), {});
  await settle();
  now = 3 * 60_000;
  assert.deepEqual(report(), {});
  await settle();
  // RAM moved 15 points: sent now, with CPU averaged since the last report.
  ram = { total: 32, free: 3 };
  now = 4 * 60_000;
  const moved = report();
  await settle();
  assert.equal(Math.round(moved.ram_pct), 91);
  assert.equal(moved.cpu_pct, 100);
  ram = { total: 32, free: 3.2 };
  now = 5 * 60_000;
  assert.deepEqual(report(), {});
  // Five minutes after the last report it is sent again, changed or not.
  now = 9 * 60_000 + 1;
  assert.ok(Object.keys(report()).length > 3);
  assert.equal(folderReads, 1);
  assert.ok(gpuCalls >= 1);
  report.suspend();
  assert.deepEqual(Object.keys(report()), ['ram_pct']);
});

test('a disk turning low or an update appearing is sent at once; health changes are judged without CPU', () => {
  const base = { cpu_pct: 10, ram_pct: 50, app_disk_free_gb: 100, app_disk_total_gb: 500, project_disk_free_gb: 25, project_disk_total_gb: 200 };
  assert.equal(healthChanged(undefined, base), true);
  assert.equal(healthChanged(base, { ...base, cpu_pct: 95 }), false);
  assert.equal(healthChanged(base, { ...base, ram_pct: 64 }), false);
  assert.equal(healthChanged(base, { ...base, ram_pct: 65 }), true);
  assert.equal(healthChanged(base, { ...base, project_disk_free_gb: 24 }), false);
  assert.equal(healthChanged(base, { ...base, project_disk_free_gb: 19 }), true);
  assert.equal(healthChanged(base, { ...base, fortnite_update: 1 }), true);
  assert.equal(healthChanged({ ...base, fortnite_update: 1 }, { ...base, fortnite_update: 0 }), true);
  assert.equal(healthChanged({ ...base, temp_c: 60 }, { ...base, temp_c: 69 }), false);
  assert.equal(healthChanged({ ...base, temp_c: 60 }, { ...base, temp_c: 70 }), true);
  assert.equal(diskLow(19.9, 1000), true);
  assert.equal(diskLow(30, 400), true);
  assert.equal(diskLow(30, 200), false);
  assert.equal(appDiskRoot({ SystemDrive: 'D:' }), 'D:\\');
  assert.equal(appDiskRoot({}), 'C:\\');
  assert.deepEqual(cleanHealth({ fortnite_update: 0.5, launcher_update: 1, project_disk_free_gb: 9, project_disk_total_gb: 8 }), { launcher_update: 1 });
});

test('pending updates come from the launcher manifests; missing files give no answer', async () => {
  assert.deepEqual(await readEpicUpdates({ env: {}, fs: epicFs({ launcher: 3, update: 2 }) }), { launcher_update: 0, fortnite_update: 0 });
  assert.deepEqual(await readEpicUpdates({ env: {}, fs: epicFs({ pending: [{ AppName: 'Fortnite_Studio' }] }) }), { launcher_update: 1, fortnite_update: 1 });
  assert.deepEqual(await readEpicUpdates({ env: {}, fs: epicFs({ installed: [{ AppName: 'Fortnite', bIsIncompleteInstall: true }] }) }).then(r => r.fortnite_update), 1);
  assert.deepEqual(await readEpicUpdates({ env: {}, fs: epicFs({ launcher: 0, installed: [{ AppName: 'Other' }] }) }), {});
  const none = { stat: async () => { throw Error('no'); }, readdir: async () => { throw Error('no'); }, readFile: async () => '' };
  assert.deepEqual(await readEpicUpdates({ env: {}, fs: none }), {});
});

test('a missing driver is searched once and its absence leaves the other readings', async () => {
  let lookups = 0;
  let now = 0;
  const report = createMachineHealthReport({ platform: 'win32', env: {}, deps: {
    clock: () => now,
    cpus: () => { throw Error('cpu'); }, mem: () => ({ total: 0, free: 0 }),
    projectFolders: async () => [],
    statfs: async () => { throw Error('disk'); },
    access: () => { lookups++; throw Error('missing'); },
    execFile: () => assert.fail('missing NVIDIA driver must never execute'),
    fs: { stat: async () => { throw Error('no'); }, readdir: async () => { throw Error('no'); }, readFile: async () => '' },
  } });
  assert.deepEqual(report(), {});
  await settle();
  now = 60 * 60_000;
  assert.deepEqual(report(), {});
  await settle();
  assert.equal(lookups, 2);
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

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { cleanHealth, cpuBusy, createMachineHealthReport, diskLow, healthChanged, parseNvidiaSmi } from '../src/machine-health.js';
import { readEpicUpdates } from '../src/machine-health-epic.js';
import { appExecutable, readMachineVolumes } from '../src/machine-health-storage.js';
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
  assert.deepEqual(cleanHealth({
    fortnite_update: 0.04, launcher_update: true,
    project_volumes: [{ free_gb: 2, total_gb: 1 }, { free_gb: 0, volume: 'unexpected private label' }],
  }), { project_volumes: [{ free_gb: 0 }] });
  const capped = cleanHealth({ project_volumes: Array.from({ length: 17 }, () => ({ free_gb: 1 })) });
  assert.equal(capped.project_volumes.length, 16);
  assert.equal(capped.project_volumes_truncated, 1);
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
const desktop = 'D:\\Apps\\UEFNMCP Studio.exe';
const standalone = 'E:\\uefn-mcp\\scripts\\presence.mjs';
const systemRoot = 'C:\\Windows';
const record = (change, patch = {}) => ({
  AppName: 'Fortnite', AppVersionString: `++Fortnite+Release-43.11-CL-${change}-Windows`,
  bIsIncompleteInstall: false, InstallLocation: 'D:\\Epic\\Fortnite', ...patch,
});

function launcherManifest(build, { app = 'EpicGamesLauncher', packed = false } = {}) {
  const strings = [app, build].map(value => {
    const length = Buffer.alloc(4);
    length.writeInt32LE(value.length + 1);
    return Buffer.concat([length, Buffer.from(value + '\0')]);
  });
  const metadata = Buffer.concat([Buffer.alloc(14), ...strings]);
  metadata.writeUInt32LE(metadata.length);
  const data = packed ? deflateSync(metadata) : metadata;
  const header = Buffer.alloc(41);
  header.writeUInt32LE(0x44bec00c);
  header.writeUInt32LE(header.length, 4);
  header.writeUInt32LE(metadata.length, 8);
  header.writeUInt32LE(data.length, 12);
  createHash('sha1').update(metadata).digest().copy(header, 16);
  header[36] = Number(packed);
  header.writeUInt32LE(18, 37);
  return Buffer.concat([header, data]);
}

function epicFs(options = {}) {
  const {
    current = launcherManifest('Build-1'),
    staged = launcherManifest('Build-2', { packed: true }),
    installed = [record(100)],
    pending = [record(200)],
    currentAt = 1, stagedAt = 2,
  } = options;
  const dirs = new Map();
  const files = new Map();
  for (const [directory, values] of [['Manifests', installed], ['Pending', pending]]) {
    if (!values) continue;
    const names = values.map((value, i) => {
      const name = `${directory}${i}.item`;
      files.set(name, [Buffer.from(JSON.stringify(value)), 2]);
      return name;
    });
    dirs.set(directory, names);
  }
  dirs.set('Data', []);
  if (current) files.set('Launcher.manifest', [current, currentAt]);
  if (staged) files.set('LauncherUpdate.manifest', [staged, stagedAt]);
  const leaf = path => path.split('\\').pop();
  const fs = {
    async lstat(path) {
      const key = leaf(path);
      if (dirs.has(key)) return { isDirectory: () => true, isFile: () => false };
      if (!files.has(key)) throw Error('missing');
      const [bytes, at] = files.get(key);
      return { size: bytes.length, mtimeMs: at, ino: 1, dev: 2, isFile: () => true, isDirectory: () => false };
    },
    async *opendir(path) {
      for (const name of dirs.get(leaf(path)) ?? []) yield { name, isFile: () => true };
    },
    async open(path) {
      const [data] = files.get(leaf(path));
      return { stat: () => fs.lstat(path), async close() {},
        async read(buffer, offset, length, position) { return { bytesRead: data.copy(buffer, offset, position, position + length) }; } };
    },
  };
  return fs;
}

test('volume helper uses the installed app, exact known roots, and fixed bounded Windows invocation', async () => {
  assert.equal(appExecutable({ UEFN_MACHINE_TRAY: 'app', UEFN_DESKTOP_APP_EXE: desktop }), desktop);
  assert.equal(appExecutable({ UEFN_DESKTOP_APP_EXE: desktop }, standalone), standalone);
  assert.equal(appExecutable({ UEFN_MACHINE_TRAY: 'app', UEFN_DESKTOP_APP_EXE: '\\\\nas\\Studio.exe' }), undefined);
  const env = {
    UEFN_MACHINE_TRAY: 'app', UEFN_DESKTOP_APP_EXE: desktop, SystemRoot: systemRoot,
    UEFN_PROJECT_PATH: 'D:\\Projects\\First', UEFN_LOG_DIR: 'C:\\Editor\\Logs',
    UEFN_POWERSHELL: 'D:\\UserControlled.exe',
  };
  const sizes = await readMachineVolumes({ env, activeProject: 'Q:\\Extra\\second.uefnproject', run: async (file, args, options) => {
    assert.equal(file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.deepEqual(args.slice(0, -1), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']);
    assert.match(args.at(-1), /client[\\/]machine-health-volumes\.ps1$/);
    assert.equal(options.shell, false);
    assert.equal(options.timeout, 20_000);
    assert.equal(options.maxBuffer, 8192);
    assert.deepEqual(JSON.parse(options.env.UEFN_HEALTH_VOLUME_INPUT), {
      app: desktop, system: systemRoot, project: 'D:\\Projects\\First',
      activeProject: 'Q:\\Extra\\second.uefnproject', logs: 'C:\\Editor\\Logs',
      epic: 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data',
    });
    // Two distinct local volumes can legitimately have identical capacities.
    return { stdout: Buffer.from(JSON.stringify({
      app: { free_gb: 80, total_gb: 500 }, system: { free_gb: 33, total_gb: 80 },
      projects: [{ free_gb: 14.4, total_gb: 2000 }, { free_gb: 14.4, total_gb: 2000, drive: 'private' }, { free_gb: 500, total_gb: 1000 }],
      epicLocal: true, truncated: true,
    })) };
  } });
  assert.deepEqual(cleanHealth(sizes), {
    disk_free_gb: 33, disk_total_gb: 80, app_disk_free_gb: 80, app_disk_total_gb: 500,
    project_disk_free_gb: 14.4, project_disk_total_gb: 2000,
    project_volumes: [{ free_gb: 14.4, total_gb: 2000 }, { free_gb: 14.4, total_gb: 2000 }, { free_gb: 500, total_gb: 1000 }],
    project_volumes_truncated: 1,
  });
  assert.deepEqual(await readMachineVolumes({ env, run: () => { throw Error('probe unavailable'); } }), {});
  assert.deepEqual(await readMachineVolumes({ env: { SystemRoot: '\\example\windows' }, run: () => assert.fail('invalid Windows directory') }), {});
});

test('real Windows helper collapses several project descriptors on the same volume', { skip: process.platform !== 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'uefn-health-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, 'Studio.exe');
  const projectHome = join(root, 'Profile');
  const one = join(projectHome, 'Fortnite Projects', 'One');
  const two = join(projectHome, 'Fortnite Projects', 'Two');
  const logs = join(root, 'Logs');
  for (const folder of [one, two, logs]) await mkdir(folder, { recursive: true });
  const descriptor = join(one, 'one.uefnproject');
  await writeFile(app, 'fixture');
  await writeFile(descriptor, '{}');
  await writeFile(join(two, 'two.uefnproject'), '{}');
  await writeFile(join(logs, 'UnrealEditorFortnite.log'), `LogValkyrie: Opening project '${descriptor}'\n`);
  let probeFailure;
  const run = async (...args) => {
    try { return await promisify(execFile)(...args); }
    catch (error) {
      probeFailure = error;
      throw error;
    }
  };
  const results = cleanHealth(await readMachineVolumes({ projectHome, activeProject: descriptor, run,
    env: { ...process.env, UEFN_MACHINE_TRAY: 'app', UEFN_DESKTOP_APP_EXE: app, UEFN_LOG_DIR: logs },
  }));
  assert.equal(probeFailure, undefined, String(probeFailure?.stderr || probeFailure?.message || ''));
  assert.equal(results.project_volumes?.length, 1, JSON.stringify(results));
  assert.equal(results.project_volumes[0].total_gb, results.app_disk_total_gb);
  assert.ok(results.project_volumes[0].total_gb > 0);
  assert.equal(Object.hasOwn(results, 'project_volumes_truncated'), false);
});

test('Windows probes report at bounded cadence, lift positive local updates, and suspend', async () => {
  assert.equal(createMachineHealthReport({ platform: 'win32', env: { UEFN_MACHINE_HEALTH: '0' } }), null);
  assert.equal(createMachineHealthReport({ platform: 'linux', env: {} }), null);
  let now = 0;
  let cpuCall = 0;
  let ram = { total: 32, free: 8 };
  let volumeReads = 0, gpuCalls = 0, updateReads = 0;
  const report = createMachineHealthReport({ platform: 'win32', env: {}, deps: {
    clock: () => now,
    cpus: () => [core(10 + ((cpuCall++) * 10), 10)],
    mem: () => ram,
    activeProject: async () => 'D:\\Projects\\Active.uefnproject',
    readVolumes: async ({ activeProject }) => {
      volumeReads++;
      assert.equal(activeProject, 'D:\\Projects\\Active.uefnproject');
      return { app_disk_free_gb: 55, project_volumes: [{ free_gb: 10, total_gb: 500 }], epicLocal: true };
    },
    access: async file => assert.equal(file, 'C:\\Windows\\System32\\nvidia-smi.exe'),
    execFile: (file, args, opts, done) => { gpuCalls++; done(null, '20, 66'); },
    readUpdates: async () => ++updateReads === 1 ? { launcher_update: 1 } : {},
  } });
  assert.deepEqual(report(), { ram_pct: 75 });
  await settle();
  now = 60_000;
  assert.deepEqual(report(), { cpu_pct: 100, ram_pct: 75, gpu_pct: 20, temp_c: 66,
    app_disk_free_gb: 55, project_volumes: [{ free_gb: 10, total_gb: 500 }] });
  await settle();
  now = 2 * 60_000;
  assert.equal(report().launcher_update, 1);
  now = 3 * 60_000;
  assert.deepEqual(report(), {});
  await settle();
  ram = { total: 32, free: 3 };
  now = 4 * 60_000;
  assert.equal(Math.round(report().ram_pct), 91);
  await settle();
  now = 5 * 60_000;
  assert.deepEqual(report(), {});
  await settle();
  now = 6 * 60_000;
  report();
  await settle();
  now = 7 * 60_000;
  const expired = report();
  assert.equal(Object.hasOwn(expired, 'launcher_update'), false);
  assert.equal(volumeReads, 2);
  assert.equal(updateReads, 2);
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
  assert.deepEqual(cleanHealth({ fortnite_update: 0.5, launcher_update: 1, project_disk_free_gb: 9, project_disk_total_gb: 8 }), { launcher_update: 1 });
});

test('Epic update flags require positive local staged evidence for each exact app', async () => {
  assert.deepEqual(await readEpicUpdates({ env: {}, fs: epicFs() }), { fortnite_update: 1, launcher_update: 1 });
  for (const input of [
    { current: null, pending: null },
    { staged: null, pending: [] },
    { stagedAt: 0, pending: [record(80)] },
    { staged: launcherManifest('Build-1'), pending: [record(100)] },
    { staged: launcherManifest('Build-2', { app: 'DifferentProduct' }), pending: [record(200, { AppName: 'Fortnite_Studio' })] },
    { staged: Buffer.alloc(100), pending: [record(200, { InstallLocation: 'Q:\\Other' })] },
    { staged: launcherManifest('Build-2').fill(0, 16, 36), installed: [record(100, { bIsIncompleteInstall: true })] },
    { staged: Buffer.alloc(4 * 1024 * 1024 + 1), pending: Array.from({ length: 97 }, () => record(200)) },
  ]) assert.deepEqual(await readEpicUpdates({ env: {}, fs: epicFs(input) }), {}, JSON.stringify(Object.keys(input)));
});

test('unknown or stale volume status never launches the update probe', async () => {
  let now = 0, resolveVolumes;
  const report = createMachineHealthReport({ platform: 'win32', env: {}, deps: {
    clock: () => now, activeProject: async () => undefined,
    cpus: () => [], mem: () => ({ total: 4, free: 2 }),
    readVolumes: () => new Promise(resolve => { resolveVolumes = resolve; }),
    readUpdates: () => assert.fail('unproved ProgramData may not be read'),
    access: () => { throw Error('no driver'); },
  } });
  assert.deepEqual(report(), { ram_pct: 50 });
  await settle();
  report.suspend();
  resolveVolumes({ disk_free_gb: 31, epicLocal: true });
  await settle();
  now = 60_000;
  assert.deepEqual(report(), { ram_pct: 50 });
});

test('a missing driver is searched once and its absence leaves the other readings', async () => {
  let lookups = 0;
  let now = 0;
  const report = createMachineHealthReport({ platform: 'win32', env: {}, deps: {
    clock: () => now,
    cpus: () => { throw Error('cpu'); }, mem: () => ({ total: 0, free: 0 }),
    activeProject: async () => undefined,
    readVolumes: async () => ({}),
    access: () => { lookups++; throw Error('missing'); },
    execFile: () => assert.fail('missing NVIDIA driver must never execute'),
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

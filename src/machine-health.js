// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

// PC-local Windows metrics for the signed presence check-in. The wire contains optional
// scalars only. Its ranges and units match VerseIsland's machine-health.ts.
//
// Disks: the app disk is the Windows system drive (where the client and UEFN's caches live), and the
// project disk is the fullest drive that holds a UEFN project on this PC. disk_free_gb/disk_total_gb
// stay as the tightest of those for older servers. Only sizes leave the PC, never a drive letter or path.
// Updates: 1 when an Epic Games Launcher self-update is staged, or a Fortnite/UEFN install record is
// pending or incomplete, read from the launcher's own manifest files (no PowerShell).
//
// Noise: the report rides the existing one-minute check-in. It is sent at most every five minutes,
// sooner only on a real change (15 points of CPU, RAM or GPU, 10 degrees, a disk turning low or
// recovering, an update appearing or clearing). Between reports the server keeps the last one, and
// CPU is the average since the previous report.
import { execFile } from 'node:child_process';
import { access, readdir, readFile, stat, statfs } from 'node:fs/promises';
import { cpus, freemem, homedir, totalmem } from 'node:os';
import { win32 } from 'node:path';

const LIMITS = Object.freeze({
  cpu_pct: 100, ram_pct: 100, gpu_pct: 100, disk_free_gb: 1_000_000, disk_total_gb: 1_000_000, temp_c: 150,
  app_disk_free_gb: 1_000_000, app_disk_total_gb: 1_000_000, project_disk_free_gb: 1_000_000, project_disk_total_gb: 1_000_000,
  fortnite_update: 1, launcher_update: 1,
});
const DISKS = ['disk', 'app_disk', 'project_disk'];
/** A disk is low below 20 GB free or below a tenth of its size (same rule as the Machines page). */
export function diskLow(free, total) {
  if (typeof free !== 'number') return false;
  return free < 20 || (typeof total === 'number' && total > 0 && free / total < 0.1);
}
const CPU_TIMES = ['user', 'nice', 'sys', 'irq', 'idle'];
const GB = 1_000_000_000;
const MINUTE = 60_000;

// Round and project again at the transport boundary. No extra properties survive.
export function cleanHealth(raw) {
  const out = {};
  for (const [key, max] of Object.entries(LIMITS)) {
    const value = raw && Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max) {
      out[key] = Math.round(value * 10) / 10;
    }
  }
  for (const disk of DISKS) {
    if (out[`${disk}_free_gb`] > out[`${disk}_total_gb`]) {
      delete out[`${disk}_free_gb`];
      delete out[`${disk}_total_gb`];
    }
  }
  for (const flag of ['fortnite_update', 'launcher_update']) if (flag in out && out[flag] !== 0 && out[flag] !== 1) delete out[flag];
  return out;
}

export function cpuBusy(previous, current) {
  if (!previous || previous.length !== current.length) return null;
  let busy = 0;
  let total = 0;
  for (let i = 0; i < current.length; i++) {
    const before = previous[i].times;
    const after = current[i].times;
    for (const kind of CPU_TIMES) {
      const delta = after[kind] - before[kind];
      if (!Number.isFinite(delta) || delta < 0) return null;
      total += delta;
      if (kind !== 'idle') busy += delta;
    }
  }
  return total > 0 ? (busy / total) * 100 : null;
}

export function parseNvidiaSmi(text) {
  const line = (typeof text === 'string' ? text : '').split(/\r?\n/).find(value => value.trim());
  const values = line?.split(',');
  if (values?.length !== 2) return {};
  const [gpu_pct, temp_c] = values.map(value => /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value.trim()) : undefined);
  return cleanHealth({ gpu_pct, temp_c });
}

async function nvidiaSmiPath(env, readAccess) {
  const roots = [env.SystemRoot || 'C:\\Windows', env.ProgramFiles || 'C:\\Program Files'];
  const candidates = [
    win32.join(roots[0], 'System32', 'nvidia-smi.exe'),
    win32.join(roots[1], 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'),
  ];
  for (const path of candidates) {
    if (!/^[A-Za-z]:\\/.test(path)) continue;
    try { await readAccess(path); return path; } catch { /* Missing driver utility. */ }
  }
  return null;
}

function readNvidia(file, run) {
  return new Promise(resolve => {
    run(file, ['--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
      { timeout: 3_000, windowsHide: true, maxBuffer: 16 * 1024, shell: false },
      (error, stdout) => resolve(error ? '' : stdout));
  });
}

const driveRoot = path => {
  const root = typeof path === 'string' ? win32.parse(path).root : '';
  // Local drive letters only: a UNC share or a mapped network path is outside this PC-local measurement.
  return /^[A-Za-z]:\\$/.test(root) ? root.toUpperCase() : null;
};

/** The Windows system drive, where the client, its caches and UEFN's own data live. */
export function appDiskRoot(env) {
  return driveRoot(env.SystemDrive ? `${env.SystemDrive}\\` : (env.SystemRoot || 'C:\\Windows'));
}

const sizeOf = s => (s && s.bsize > 0 && s.blocks > 0 && s.bavail >= 0 && s.bavail <= s.blocks)
  ? { free: s.bavail * s.bsize / GB, total: s.blocks * s.bsize / GB } : null;

/**
 * App disk, the fullest project disk, and the tightest of all, from one statfs per distinct drive.
 * folders is the list of project folders on this PC.
 */
export async function readDisks({ env, folders, statfs: readFs }) {
  const app = appDiskRoot(env);
  const projectRoots = [...new Set(folders.map(driveRoot).filter(Boolean))];
  const roots = [...new Set([app, ...projectRoots].filter(Boolean))];
  const sizes = new Map();
  for (const root of roots) {
    try { const size = sizeOf(await readFs(root)); if (size) sizes.set(root, size); } catch { /* drive gone */ }
  }
  const out = {};
  const appSize = app && sizes.get(app);
  if (appSize) Object.assign(out, { app_disk_free_gb: appSize.free, app_disk_total_gb: appSize.total });
  const fullest = list => list.reduce((min, size) => (!min || size.free < min.free ? size : min), null);
  const project = fullest(projectRoots.map(root => sizes.get(root)).filter(Boolean));
  if (project) Object.assign(out, { project_disk_free_gb: project.free, project_disk_total_gb: project.total });
  const tightest = fullest([...sizes.values()]);
  if (tightest) Object.assign(out, { disk_free_gb: tightest.free, disk_total_gb: tightest.total });
  return cleanHealth(out);
}

/**
 * Pending updates, from the Epic Games Launcher's manifest files: a staged launcher self-update
 * (LauncherUpdate.manifest newer than Launcher.manifest), and a Fortnite or UEFN record that sits in
 * Manifests\\Pending or is marked incomplete. Missing files mean no answer, not "no update".
 */
export async function readEpicUpdates({ env, fs = { readdir, readFile, stat } }) {
  const data = win32.join(env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data');
  const out = {};
  try {
    const [launcher, update] = await Promise.all(['Launcher.manifest', 'LauncherUpdate.manifest']
      .map(name => fs.stat(win32.join(data, name)).catch(() => null)));
    if (launcher) out.launcher_update = update && update.mtimeMs > launcher.mtimeMs ? 1 : 0;
  } catch { /* launcher not installed */ }
  const fortnite = app => typeof app === 'string' && /^Fortnite(_Studio)?$/.test(app);
  const records = async dir => {
    let names;
    try { names = await fs.readdir(dir); } catch { return null; }
    const items = [];
    for (const name of names.filter(n => /\.item$/i.test(n)).slice(0, 200)) {
      try { items.push(JSON.parse(String(await fs.readFile(win32.join(dir, name), 'utf8')).replace(/^\uFEFF/, ''))); } catch { /* corrupt record */ }
    }
    return items;
  };
  const installed = await records(win32.join(data, 'Manifests'));
  if (installed) {
    const pending = await records(win32.join(data, 'Manifests', 'Pending')) || [];
    const waiting = pending.some(item => fortnite(item?.AppName) || fortnite(item?.MainGameAppName))
      || installed.some(item => (fortnite(item?.AppName) || fortnite(item?.MainGameAppName)) && item?.bIsIncompleteInstall === true);
    if (installed.some(item => fortnite(item?.AppName)) || waiting) out.fortnite_update = waiting ? 1 : 0;
  }
  return cleanHealth(out);
}

/** True when a new sample differs enough from the last report to send it before five minutes pass. */
export function healthChanged(before, after) {
  if (!before) return true;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const a = before[key];
    const b = after[key];
    if (key === 'cpu_pct') continue; // CPU swings every minute; it rides the five-minute report as an average.
    if (a === undefined || b === undefined) {
      if (/_total_gb$|_free_gb$/.test(key) || key.endsWith('_update')) return true;
      continue;
    }
    if (key.endsWith('_pct') && Math.abs(a - b) >= 15) return true;
    if (key === 'temp_c' && Math.abs(a - b) >= 10) return true;
    if (key.endsWith('_update') && a !== b) return true;
  }
  return DISKS.some(d => diskLow(before[`${d}_free_gb`], before[`${d}_total_gb`]) !== diskLow(after[`${d}_free_gb`], after[`${d}_total_gb`]));
}

function backgroundProbe(read, { clock, interval, maxAge, stopOnEmpty = false }) {
  let inFlight = false;
  let available = true;
  let earliest = 0;
  let sample;
  let generation = 0;
  return {
    get() {
      const now = clock();
      if (available && !inFlight && now >= earliest) {
        earliest = now + interval;
        inFlight = true;
        const epoch = generation;
        Promise.resolve().then(read).catch(() => ({})).then(values => {
          if (generation !== epoch) return;
          sample = Object.keys(values).length ? { values, at: clock() } : undefined;
          if (stopOnEmpty && !sample) available = false;
        }).finally(() => { inFlight = false; });
      }
      return sample && now - sample.at < maxAge ? sample.values : undefined;
    },
    suspend() {
      generation++;
      earliest = 0;
      sample = undefined;
    },
  };
}

/** Keep the signed presence tick independent of filesystem and GPU probing. */
export function createMachineHealthReport({ env = process.env, platform = process.platform, deps = {} } = {}) {
  if (platform !== 'win32' || env.UEFN_MACHINE_HEALTH === '0') return null;
  const readCpus = deps.cpus ?? cpus;
  const readMem = deps.mem ?? (() => ({ total: totalmem(), free: freemem() }));
  const clock = deps.clock ?? (() => performance.now());
  const projectFolders = deps.projectFolders ?? (async () => (await import('./machine-launch.js')).localIslandFolders({ env }));
  let folders = [];
  let foldersAt = -Infinity;
  const disk = backgroundProbe(async () => {
    // The project list reads editor logs and a folder, so it refreshes every half hour, not every probe.
    if (clock() - foldersAt >= 30 * MINUTE) {
      foldersAt = clock();
      try { folders = (await projectFolders()).filter(f => typeof f === 'string').slice(0, 200); } catch { folders = []; }
    }
    if (!folders.length && !appDiskRoot(env)) {
      const home = driveRoot((deps.homedir ?? homedir)());
      if (home) folders = [home];
    }
    return readDisks({ env, folders, statfs: deps.statfs ?? statfs });
  }, { clock, interval: 5 * MINUTE, maxAge: 6 * MINUTE });
  const gpu = backgroundProbe(async () => {
    const file = await nvidiaSmiPath(env, deps.access ?? access);
    return file ? parseNvidiaSmi(await readNvidia(file, deps.execFile ?? execFile)) : {};
  }, { clock, interval: 2 * MINUTE, maxAge: 3 * MINUTE, stopOnEmpty: true });
  const updates = backgroundProbe(() => readEpicUpdates({ env, ...(deps.fs ? { fs: deps.fs } : {}) }),
    { clock, interval: 30 * MINUTE, maxAge: 35 * MINUTE });

  let previous;
  let windowStart;
  let sent;
  let sentAt = -Infinity;
  const report = () => {
    const values = { ...disk.get(), ...gpu.get(), ...updates.get() };
    let current;
    try {
      current = readCpus();
      values.cpu_pct = cpuBusy(previous, current);
      previous = current;
      windowStart ??= current;
    } catch { previous = undefined; windowStart = undefined; }
    try {
      const { total, free } = readMem();
      if (total > 0 && free >= 0 && free <= total) values.ram_pct = ((total - free) / total) * 100;
    } catch { /* Keep the other metrics. */ }
    const sample = cleanHealth(values);
    const now = clock();
    if (!Object.keys(sample).length) return sample;
    if (sent && now - sentAt < 5 * MINUTE && !healthChanged(sent, sample)) return {};
    // CPU in a report is the average since the previous report, not one minute's spike.
    if (current && windowStart && windowStart !== current) {
      const average = cpuBusy(windowStart, current);
      if (average !== null) sample.cpu_pct = Math.round(average * 10) / 10;
    }
    windowStart = current;
    sent = sample;
    sentAt = now;
    return sample;
  };
  report.suspend = () => {
    previous = undefined;
    windowStart = undefined;
    sent = undefined;
    sentAt = -Infinity;
    foldersAt = -Infinity;
    disk.suspend();
    gpu.suspend();
    updates.suspend();
  };
  return report;
}

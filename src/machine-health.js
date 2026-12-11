// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

// PC-local Windows metrics for the signed presence check-in.
// The app uses its installed location. Project volumes come from existing UEFN descriptors.
// Only optional numbers and anonymous volume readings cross the transport boundary.
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import { win32 } from 'node:path';
import { readMachineVolumes } from './machine-health-storage.js';
import { readEpicUpdates } from './machine-health-epic.js';

const LIMITS = Object.freeze({
  cpu_pct: 100, ram_pct: 100, gpu_pct: 100, disk_free_gb: 1_000_000, disk_total_gb: 1_000_000, temp_c: 150,
  app_disk_free_gb: 1_000_000, app_disk_total_gb: 1_000_000, project_disk_free_gb: 1_000_000, project_disk_total_gb: 1_000_000,
});
const DISKS = ['disk', 'app_disk', 'project_disk'];
/** A disk is low below 20 GB free or below a tenth of its size (same rule as the Machines page). */
export function diskLow(free, total) {
  if (typeof free !== 'number') return false;
  return free < 20 || (typeof total === 'number' && total > 0 && free / total < 0.1);
}
const CPU_TIMES = ['user', 'nice', 'sys', 'irq', 'idle'];
const MAX_PROJECT_VOLUMES = 16;
const MINUTE = 60_000;

const validSize = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000;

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
  for (const flag of ['fortnite_update', 'launcher_update']) {
    if (raw && Object.hasOwn(raw, flag) && (raw[flag] === 0 || raw[flag] === 1)) out[flag] = raw[flag];
  }
  const volumes = raw && Object.hasOwn(raw, 'project_volumes') ? raw.project_volumes : undefined;
  if (Array.isArray(volumes)) {
    const clean = volumes.slice(0, MAX_PROJECT_VOLUMES).flatMap(volume => {
      if (!volume || typeof volume !== 'object' || !Object.hasOwn(volume, 'free_gb')) return [];
      const free = volume.free_gb;
      const total = Object.hasOwn(volume, 'total_gb') ? volume.total_gb : undefined;
      if (!validSize(free) || (total !== undefined && (!validSize(total) || free > total))) return [];
      return [{ free_gb: Math.round(free * 10) / 10, ...(total === undefined ? {} : { total_gb: Math.round(total * 10) / 10 }) }];
    });
    if (clean.length) out.project_volumes = clean;
    if (volumes.length > MAX_PROJECT_VOLUMES) out.project_volumes_truncated = 1;
  }
  if (raw && Object.hasOwn(raw, 'project_volumes_truncated') && raw.project_volumes_truncated === 1) out.project_volumes_truncated = 1;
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
  const lowVolumes = rows => rows?.filter(({ free_gb, total_gb }) => diskLow(free_gb, total_gb)).length ?? 0;
  if (before.project_volumes?.length !== after.project_volumes?.length
    || before.project_volumes_truncated !== after.project_volumes_truncated
    || lowVolumes(before.project_volumes) !== lowVolumes(after.project_volumes)) return true;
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
  const disk = backgroundProbe(async () => {
    const currentProject = deps.activeProject ?? (async () => (await import('./editor-hosted-relay.js')).localEditorAlertTarget()?.projectPath);
    const activeProject = await Promise.resolve().then(currentProject).catch(() => undefined);
    return (deps.readVolumes ?? readMachineVolumes)({ env, activeProject });
  }, { clock, interval: 5 * MINUTE, maxAge: 6 * MINUTE });
  const gpu = backgroundProbe(async () => {
    const file = await nvidiaSmiPath(env, deps.access ?? access);
    return file ? parseNvidiaSmi(await readNvidia(file, deps.execFile ?? execFile)) : {};
  }, { clock, interval: 2 * MINUTE, maxAge: 3 * MINUTE, stopOnEmpty: true });
  const updates = backgroundProbe(() => (deps.readUpdates ?? readEpicUpdates)({ env }),
    { clock, interval: 5 * MINUTE, maxAge: 6 * MINUTE });

  let previous;
  let windowStart;
  let sent;
  let sentAt = -Infinity;
  const report = () => {
    const disks = disk.get();
    if (!disks?.epicLocal) updates.suspend();
    const values = { ...disks, ...gpu.get(), ...(disks?.epicLocal ? updates.get() : undefined) };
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
    disk.suspend();
    gpu.suspend();
    updates.suspend();
  };
  return report;
}

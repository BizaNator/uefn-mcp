// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

// PC-local Windows metrics for the signed presence check-in. The wire contains optional
// scalars only. Its ranges and units match VerseIsland's machine-health.ts.
import { execFile } from 'node:child_process';
import { access, statfs } from 'node:fs/promises';
import { cpus, freemem, homedir, totalmem } from 'node:os';
import { win32 } from 'node:path';

const LIMITS = Object.freeze({
  cpu_pct: 100, ram_pct: 100, gpu_pct: 100, disk_free_gb: 1_000_000, disk_total_gb: 1_000_000, temp_c: 150,
});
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
  if (out.disk_free_gb > out.disk_total_gb) {
    delete out.disk_free_gb;
    delete out.disk_total_gb;
  }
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

function diskRoot(home, env) {
  const drive = win32.parse(home).root;
  // Probe the Windows system volume only for a profile on that volume. A redirected
  // profile (including UNC or a mapped volume) is outside this PC-local measurement.
  const system = win32.parse(env.SystemRoot || 'C:\\Windows').root;
  return /^[A-Za-z]:\\$/.test(drive) && drive.toLowerCase() === system.toLowerCase() ? drive : null;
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
    const root = diskRoot((deps.homedir ?? homedir)(), env);
    if (!root) return {};
    const s = await (deps.statfs ?? statfs)(root);
    if (!(s.bsize > 0 && s.blocks > 0 && s.bavail >= 0 && s.bavail <= s.blocks)) return {};
    return cleanHealth({ disk_free_gb: s.bavail * s.bsize / GB, disk_total_gb: s.blocks * s.bsize / GB });
  }, { clock, interval: 5 * MINUTE, maxAge: 6 * MINUTE });
  const gpu = backgroundProbe(async () => {
    const file = await nvidiaSmiPath(env, deps.access ?? access);
    return file ? parseNvidiaSmi(await readNvidia(file, deps.execFile ?? execFile)) : {};
  }, { clock, interval: 2 * MINUTE, maxAge: 3 * MINUTE, stopOnEmpty: true });

  let previous;
  const report = () => {
    const values = { ...disk.get(), ...gpu.get() };
    try {
      const current = readCpus();
      values.cpu_pct = cpuBusy(previous, current);
      previous = current;
    } catch { previous = undefined; }
    try {
      const { total, free } = readMem();
      if (total > 0 && free >= 0 && free <= total) values.ram_pct = ((total - free) / total) * 100;
    } catch { /* Keep the other metrics. */ }
    return cleanHealth(values);
  };
  report.suspend = () => {
    previous = undefined;
    disk.suspend();
    gpu.suspend();
  };
  return report;
}

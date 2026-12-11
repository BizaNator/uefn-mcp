// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

// How this PC is doing, for the Studio's Machines page: CPU, RAM and GPU use, free disk, and a
// temperature. Only numbers leave the PC: never a path, a drive letter, a device or process name.
// Every field is optional: the report holds what this PC could read this minute.
// Mirror of VerseIsland packages/cloudflare-worker/machine-health.ts (fields and ranges).
//
// CPU and RAM come from Node's own counters. Disk comes from statfs on the drive that holds the
// user profile (where Documents\Fortnite Projects lives by default). GPU use and temperature come from nvidia-smi when the NVIDIA
// driver installed it: one short call per check-in with a 3 s limit, skipped when it is absent.
// The temperature is the GPU's: Windows does not give a CPU temperature without an admin driver.
// UEFN_MACHINE_HEALTH=0 turns the report off on this PC.

import { execFile } from 'node:child_process';
import { existsSync, statfsSync } from 'node:fs';
import { cpus, freemem, homedir, totalmem } from 'node:os';
import { join } from 'node:path';

export const HEALTH_LIMITS = Object.freeze({
  cpu_pct: 100, ram_pct: 100, gpu_pct: 100, disk_free_gb: 1_000_000, disk_total_gb: 1_000_000, temp_c: 150,
});

const GB = 1024 ** 3;
const round = n => Math.round(n * 10) / 10;

/** Keep only known fields with plain numbers in range, rounded to one decimal. */
export function cleanHealth(raw) {
  const out = {};
  for (const [key, max] of Object.entries(HEALTH_LIMITS)) {
    const value = raw?.[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max) out[key] = round(value);
  }
  return out;
}

/** Busy share of all cores since the previous sample (null on the first). */
export function cpuBusy(previous, current) {
  if (!previous || previous.length !== current.length) return null;
  let busy = 0;
  let total = 0;
  for (let i = 0; i < current.length; i++) {
    const a = previous[i].times;
    const b = current[i].times;
    const idle = b.idle - a.idle;
    const all = (b.user - a.user) + (b.nice - a.nice) + (b.sys - a.sys) + (b.irq - a.irq) + idle;
    busy += all - idle;
    total += all;
  }
  return total > 0 ? (busy / total) * 100 : null;
}

/** First GPU's use and temperature from nvidia-smi's csv line, e.g. "37, 61". */
export function parseNvidiaSmi(text) {
  const line = String(text || '').split(/\r?\n/).find(l => l.trim());
  if (!line) return {};
  const [use, temp] = line.split(',').map(s => Number(s.trim()));
  return cleanHealth({ gpu_pct: use, temp_c: temp });
}

function nvidiaSmiPath(env) {
  if (process.platform !== 'win32') return 'nvidia-smi';
  const system = join(env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe');
  if (existsSync(system)) return system;
  const program = join(env.ProgramFiles || 'C:\\Program Files', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe');
  return existsSync(program) ? program : null;
}

function runNvidiaSmi(file) {
  return new Promise(resolve => {
    execFile(file, ['--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
      { timeout: 3000, windowsHide: true, maxBuffer: 16 * 1024 }, (error, stdout) => resolve(error ? '' : stdout));
  });
}

/**
 * A function the presence check-in calls once a minute. It returns the health object, or null when the
 * report is off. deps lets tests replace the probes.
 */
export function createMachineHealthReport({ env = process.env, deps = {} } = {}) {
  if (env.UEFN_MACHINE_HEALTH === '0') return null;
  const readCpus = deps.cpus || cpus;
  const readMem = deps.mem || (() => ({ total: totalmem(), free: freemem() }));
  const statfs = deps.statfs || statfsSync;
  const smi = deps.nvidiaSmi || (() => {
    const file = nvidiaSmiPath(env);
    return file ? runNvidiaSmi(file) : Promise.resolve('');
  });
  let lastCpus = null;
  let smiMissing = false;
  return async ({ folder } = {}) => {
    const raw = {};
    try {
      const now = readCpus();
      const busy = cpuBusy(lastCpus, now);
      lastCpus = now;
      if (busy !== null) raw.cpu_pct = busy;
    } catch { /* CPU counters unavailable */ }
    try {
      const { total, free } = readMem();
      if (total > 0) raw.ram_pct = ((total - free) / total) * 100;
    } catch { /* memory counters unavailable */ }
    try {
      const s = statfs(folder || homedir());
      raw.disk_free_gb = (Number(s.bavail) * Number(s.bsize)) / GB;
      raw.disk_total_gb = (Number(s.blocks) * Number(s.bsize)) / GB;
    } catch { /* no such folder */ }
    if (!smiMissing) {
      try {
        const text = await smi();
        if (!text) smiMissing = !deps.nvidiaSmi; // absent or failing driver: stop asking until the next start
        Object.assign(raw, parseNvidiaSmi(text));
      } catch { smiMissing = true; }
    }
    return cleanHealth(raw);
  };
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Non-blocking preflight for Private Version creation and Launch Memory
// Calculation. Free physical RAM under 8 GB is a warning only.

import os from 'node:os';

/** 8 GiB. OS free-memory APIs report bytes; this is the usual "8 GB" count. */
export const LOW_FREE_RAM_BYTES = 8 * 1024 * 1024 * 1024;

export const LOW_FREE_RAM_WARNING =
  'Low free RAM (<8 GB): Private Version creation may hang at 0% with no UEFN warning (unconfirmed community report, 24 Nov 2026). Close memory-heavy apps before publishing. Details: get_skill("uefn-creator-publishing").';

/**
 * Available physical RAM in bytes.
 * On Windows (where UEFN runs) Node's os.freemem() reads
 * GlobalMemoryStatusEx.ullAvailPhys. The same call is MemAvailable elsewhere.
 */
export function readFreePhysicalRam(osApi = os) {
  const bytes = Number(osApi.freemem());
  if (!Number.isFinite(bytes) || bytes < 0) return null;
  return bytes;
}

/** Warning object, or null when free RAM is missing or at/above the threshold. */
export function lowFreeRamWarning(freeBytes, threshold = LOW_FREE_RAM_BYTES) {
  if (freeBytes == null || !Number.isFinite(freeBytes) || freeBytes < 0) return null;
  if (freeBytes >= threshold) return null;
  return {
    id: 'low_free_ram',
    severity: 'warning',
    blocks: false,
    message: LOW_FREE_RAM_WARNING,
    freeBytes,
    thresholdBytes: threshold,
  };
}

/** Always ok. `blocks` stays false so a low reading cannot stop a publish. */
export function lowFreeRamPreflight({ readFree = () => readFreePhysicalRam() } = {}) {
  let freeBytes = null;
  let skipped = null;
  try {
    freeBytes = readFree();
    if (freeBytes != null && (!Number.isFinite(freeBytes) || freeBytes < 0)) {
      freeBytes = null;
      skipped = 'unreadable';
    }
  } catch {
    freeBytes = null;
    skipped = 'unreadable';
  }
  const warning = lowFreeRamWarning(freeBytes);
  return {
    ok: true,
    blocks: false,
    freeBytes,
    thresholdBytes: LOW_FREE_RAM_BYTES,
    ...(skipped ? { skipped } : {}),
    warnings: warning ? [warning] : [],
  };
}

if (process.argv.includes('--json')) {
  process.stdout.write(`${JSON.stringify(lowFreeRamPreflight())}\n`);
}

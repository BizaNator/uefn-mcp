// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

// Epic's Lore (Unreal Revision Control) command line, for machine sync on Lore-backed islands.
// lore.exe ships inside the Fortnite install (FortniteGame\Binaries\Win64). Only `sync` is run
// here: no --reset or --force, so local modified files are never discarded.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';

/** True when the island folder is a Lore working copy (`.urc`, or `.lore` on older builds). */
export function isLoreIsland(folder, exists = existsSync) {
  return Boolean(folder) && (exists(join(folder, '.urc')) || exists(join(folder, '.lore')));
}

/** lore.exe: UEFN_LORE, else the Fortnite install's copy, else PATH. */
export function loreExe(env = process.env, exists = existsSync, read = path => readFileSync(path, 'utf8')) {
  if (env.UEFN_LORE) return env.UEFN_LORE;
  const roots = [];
  try {
    const data = JSON.parse(read(win32.join(env.ProgramData || 'C:\\ProgramData', 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat')));
    for (const row of data.InstallationList || []) if (String(row.AppName) === 'Fortnite' && row.InstallLocation) roots.push(row.InstallLocation);
  } catch { /* no launcher list */ }
  for (const base of [env.ProgramFiles, 'C:\\Program Files'].filter(Boolean)) roots.push(win32.join(base, 'Epic Games', 'Fortnite'));
  for (const root of roots) {
    const exe = win32.join(root, 'FortniteGame', 'Binaries', 'Win64', 'lore.exe');
    if (exists(exe)) return exe;
  }
  return 'lore.exe';
}

/** Run `lore.exe <args>` in cwd. Resolves { ok, stdout, stderr, error } and never throws. */
export function runLore(args, { cwd, timeoutMs = 30_000, env = process.env } = {}, deps = {}) {
  const exe = deps.exe || loreExe(env);
  return new Promise(resolve => {
    let child;
    try {
      child = (deps.spawn || spawn)(exe, args, { cwd, windowsHide: true });
    } catch (error) {
      resolve({ ok: false, error: `Cannot run lore: ${error.message}` });
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve({ ok: false, stdout, stderr, error: 'Lore sync timed out.' }); }, timeoutMs);
    child.stdout?.on('data', d => { stdout += d; });
    child.stderr?.on('data', d => { stderr += d; });
    child.on('error', error => { clearTimeout(timer); resolve({ ok: false, stdout, stderr, error: error.message }); });
    child.on('close', code => { clearTimeout(timer); resolve({ ok: code === 0, code, stdout, stderr }); });
  });
}

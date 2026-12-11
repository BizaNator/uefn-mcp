// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, win32 } from 'node:path';

/** Lore keeps the working-copy metadata inside the island folder. */
export function isLoreIsland(folder, exists = existsSync) {
  return Boolean(folder) && (exists(join(folder, '.urc')) || exists(join(folder, '.lore')));
}

function installedExecutable(island, candidate, resolveFile) {
  if (!candidate || !win32.isAbsolute(candidate) || win32.basename(candidate).toLowerCase() !== 'lore.exe') return null;
  try {
    const file = resolveFile(candidate);
    const relative = win32.relative(island, file);
    if (win32.isAbsolute(relative) || relative === '..' || relative.startsWith('..\\')) return file;
  } catch { /* The candidate isn't an installed file. */ }
  return null;
}

function resolveFile(candidate) {
  const file = realpathSync.native(candidate);
  if (!statSync(file).isFile()) throw new Error('Not an executable file');
  return file;
}

/** Resolve the installed tool before running it with the island as its working directory. */
export function loreExe(island, env = process.env, { resolve = resolveFile, read = path => readFileSync(path, 'utf8') } = {}) {
  if (env.UEFN_LORE) return installedExecutable(island, env.UEFN_LORE, resolve);
  const roots = [];
  try {
    const data = JSON.parse(read(win32.join(env.ProgramData || 'C:\\ProgramData', 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat')));
    for (const row of data.InstallationList || []) if (row.AppName === 'Fortnite' && win32.isAbsolute(row.InstallLocation || '')) roots.push(row.InstallLocation);
  } catch { /* Fall back to the usual installation folders. */ }
  for (const base of [env.ProgramFiles, 'C:\\Program Files'].filter(Boolean)) roots.push(win32.join(base, 'Epic Games', 'Fortnite'));
  const candidates = roots.map(root => win32.join(root, 'FortniteGame', 'Binaries', 'Win64', 'lore.exe'));
  for (const item of (env.PATH || env.Path || '').split(';')) {
    const dir = item.trim().replace(/^"(.*)"$/, '$1');
    if (win32.isAbsolute(dir)) candidates.push(win32.join(dir, 'lore.exe'));
  }
  for (const candidate of candidates) {
    const exe = installedExecutable(island, candidate, resolve);
    if (exe) return exe;
  }
  return null;
}

/** Sync uses a fixed argument list. Wait for exit before giving up the machine command. */
export function runLore(args, { cwd, timeoutMs = 30_000, env = process.env } = {}, deps = {}) {
  let island;
  try { island = (deps.resolveIsland || realpathSync.native)(cwd); } catch { return Promise.resolve({ ok: false, error: 'Lore sync did not finish.' }); }
  const exe = (deps.findExe || loreExe)(island, env);
  if (!exe) return Promise.resolve({ ok: false, error: 'The installed Lore CLI was not found.' });
  return new Promise(resolve => {
    let child;
    try { child = (deps.spawn || spawn)(exe, args, { cwd: island, env, windowsHide: true, stdio: 'ignore' }); }
    catch { resolve({ ok: false, error: 'Lore sync did not finish.' }); return; }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* Keep custody until the child closes. */ }
    }, timeoutMs);
    child.on('error', () => { /* Node emits close after the child terminates or fails to spawn. */ });
    child.once('close', code => {
      clearTimeout(timer);
      resolve(timedOut ? { ok: false, error: 'Lore sync timed out.' }
        : code === 0 ? { ok: true } : { ok: false, error: 'Lore sync did not finish.' });
    });
  });
}

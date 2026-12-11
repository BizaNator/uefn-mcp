// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, win32 } from 'node:path';

/** Lore keeps the working-copy metadata inside the island folder. */
export function isLoreIsland(folder, exists = existsSync) {
  return Boolean(folder) && (exists(join(folder, '.urc')) || exists(join(folder, '.lore')));
}

function installedExecutable(island, candidate, resolveFile) {
  if (!candidate || !/^[a-z]:[\\/]/i.test(candidate) || win32.basename(candidate).toLowerCase() !== 'lore.exe') return null;
  try {
    const file = resolveFile(candidate);
    if (!/^[a-z]:[\\/]/i.test(file) || win32.basename(file).toLowerCase() !== 'lore.exe') return null;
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

const STATUS_BYTES = 256 * 1024;
const STATUS_TIMEOUT_MS = 30_000;

function runLoreProcess(exe, args, { cwd, timeoutMs, env, capture }, spawnProcess) {
  return new Promise(resolve => {
    let child;
    try {
      child = spawnProcess(exe, args, { cwd, env, windowsHide: true, stdio: capture ? ['ignore', 'pipe', 'ignore'] : 'ignore' });
    } catch { resolve({ ok: false }); return; }
    let timedOut = false;
    let oversized = false;
    const chunks = [];
    let bytes = 0;
    const stop = () => {
      try { child.kill(); } catch { /* Keep custody until the child closes. */ }
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    if (capture) child.stdout?.on('data', data => {
      if (oversized) return;
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
      bytes += chunk.byteLength;
      if (bytes > STATUS_BYTES) { oversized = true; stop(); return; }
      chunks.push(chunk);
    });
    child.on('error', () => { /* Node emits close after the child terminates or fails to spawn. */ });
    child.once('close', code => {
      clearTimeout(timer);
      if (timedOut || oversized || code !== 0) resolve({ ok: false, timedOut });
      else resolve({ ok: true, ...(capture ? { output: Buffer.concat(chunks).toString('utf8') } : {}) });
    });
  });
}

const SCAN_COUNTS = ['adds', 'deletes', 'modifies', 'moves', 'copies'];
const aheadFlag = value => value === 0 || value === 1;
const zeroRevision = value => typeof value === 'string' && /^0{64}$/.test(value);

/** Epic Lore emits JSON events, one per line. Retain only the safety result. */
function workingTree(output) {
  let revision;
  let summary;
  let complete = false;
  let changed = false;
  try {
    for (const line of output.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (!event || typeof event.tagName !== 'string' || complete) return null;
      switch (event.tagName) {
        case 'repositoryStatusRevision':
          if (revision || typeof event.data?.repository !== 'string' || !event.data.repository ||
              typeof event.data?.branchName !== 'string' || !event.data.branchName ||
              typeof event.data?.revisionMerged !== 'string' ||
              !aheadFlag(event.data.isLocalAhead) || !aheadFlag(event.data.isRemoteAhead)) return null;
          revision = event.data;
          break;
        case 'repositoryStatusFile':
          changed = true;
          break;
        case 'repositoryStatusSummary':
          if (summary || !SCAN_COUNTS.every(key => Number.isSafeInteger(event.data?.[key]) && event.data[key] >= 0)) return null;
          summary = event.data;
          break;
        case 'error':
          return null;
        case 'complete':
          if (event.data?.status !== 0) return null;
          complete = true;
          break;
      }
    }
    if (!revision || !summary || !complete) return null;
    return changed || SCAN_COUNTS.some(key => summary[key] !== 0) || !zeroRevision(revision.revisionMerged) ||
      Boolean(revision.isLocalAhead && revision.isRemoteAhead) ? 'blocked' : 'clean';
  } catch { return null; }
}

/** Read the installed CLI status before applying latest remote changes. */
export async function runLore(args, { cwd, timeoutMs = 30_000, env = process.env, beforeSync } = {}, deps = {}) {
  if (args.length !== 1 || args[0] !== 'sync') return { ok: false, error: 'Unsupported Lore command.' };
  let island;
  try { island = (deps.resolveIsland || realpathSync.native)(cwd); }
  catch { return { ok: false, error: 'Lore sync did not finish.' }; }
  const exe = (deps.findExe || loreExe)(island, env);
  if (!exe) return { ok: false, error: 'The installed Lore CLI was not found.' };
  const spawnProcess = deps.spawn || spawn;
  const status = await runLoreProcess(exe, ['--json', '--dry-run', 'status', '--scan'], { cwd: island, timeoutMs: STATUS_TIMEOUT_MS, env, capture: true }, spawnProcess);
  const tree = status.ok ? workingTree(status.output) : null;
  if (!tree) return { ok: false, error: 'Could not verify Lore workspace status, so nothing was synced.' };
  if (tree === 'blocked') {
    return { ok: false, error: 'Lore has local changes or diverged revisions. Nothing was synced.' };
  }
  if (beforeSync && !await beforeSync()) {
    return { ok: false, error: 'UEFN is still open, so nothing was synced.' };
  }
  const result = await runLoreProcess(exe, ['sync'], { cwd: island, timeoutMs, env, capture: false }, spawnProcess);
  return result.ok ? { ok: true }
    : { ok: false, error: result.timedOut ? 'Lore sync timed out.' : 'Lore sync did not finish.' };
}

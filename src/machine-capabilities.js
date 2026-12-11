// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

// What this PC can do, for the Studio's Machines page and for agents choosing a PC
// (studio_status_list machines[].capabilities). Only fixed words leave the PC: never a path,
// version string or user name. Detection uses bounded local file probes and never launches a process.
// Mirror of vi-do-uefnmcp-studio MACHINE_CAPABILITIES.

import { closeSync, existsSync, openSync, opendirSync, readSync } from 'node:fs';
import { win32 } from 'node:path';

export const MACHINE_CAPABILITIES = Object.freeze([
  'uefn', 'fortnite_pc', 'unreal_editor', 'blender', 'vscode', 'cursor',
  'p4', 'lore', 'xbox_app', 'ps_remote_play', 'chiaki', 'obs', 'gamepad',
]);

const unique = list => [...new Set(list.filter(Boolean))];
const MAX_ENTRIES = 128;
const MAX_MANIFEST_BYTES = 256 * 1024;
// Ignore relative and UNC paths from the launcher manifest, PATH and local environment.
const localPath = path => typeof path === 'string' && /^[A-Za-z]:[\\/]/.test(path) &&
  path.length <= 512 && !/[\x00-\x1f]/.test(path);

function listLocal(dir) {
  const handle = opendirSync(dir);
  const names = [];
  try {
    while (names.length < MAX_ENTRIES) {
      const row = handle.readSync();
      if (!row) break;
      names.push(row.name);
    }
    return names;
  } finally {
    handle.closeSync();
  }
}

function readManifest(path) {
  const handle = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(MAX_MANIFEST_BYTES + 1);
    const size = readSync(handle, buffer, 0, buffer.length, null);
    if (size > MAX_MANIFEST_BYTES) return '';
    return buffer.toString('utf8', 0, size);
  } finally {
    closeSync(handle);
  }
}

/** Fortnite install folders: the Epic launcher's list first, then the default folder. */
function fortniteRoots(env, fsx) {
  const roots = [];
  try {
    const data = JSON.parse(fsx.read(win32.join(env.ProgramData || 'C:\\ProgramData', 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat')));
    if (Array.isArray(data.InstallationList)) {
      for (const row of data.InstallationList.slice(0, MAX_ENTRIES)) {
        if (row?.AppName === 'Fortnite' && localPath(row.InstallLocation)) roots.push(row.InstallLocation);
      }
    }
  } catch { /* no launcher list */ }
  for (const base of unique([env.ProgramFiles, env.ProgramW6432, 'C:\\Program Files'])) roots.push(win32.join(base, 'Epic Games', 'Fortnite'));
  return unique(roots).filter(localPath).slice(0, 16);
}

function onPath(env, fsx, names) {
  for (const dir of String(env.PATH || env.Path || '').slice(0, 16_384).split(';', 48).filter(localPath)) {
    for (const name of names) if (fsx.exists(win32.join(dir, name))) return true;
  }
  return false;
}

function anyUnder(fsx, dir, pattern, file) {
  let names = [];
  try { names = fsx.list(dir); } catch { return false; }
  return names.slice(0, MAX_ENTRIES).some(name => !/[\\/]/.test(name) && pattern.test(name) && fsx.exists(win32.join(dir, name, file)));
}

/** Detect this PC's capabilities. Windows only; elsewhere an empty list. */
export function detectMachineCapabilities({ env = process.env, platform = process.platform, fsx = {} } = {}) {
  if (platform !== 'win32') return [];
  const io = {
    exists: path => localPath(path) && (fsx.exists || existsSync)(path),
    list: path => localPath(path) ? (fsx.list || listLocal)(path) : [],
    read: path => localPath(path) ? (fsx.read || readManifest)(path) : '',
  };
  const pf = unique([env.ProgramFiles, env.ProgramW6432, 'C:\\Program Files']);
  const pf86 = unique([env['ProgramFiles(x86)'], 'C:\\Program Files (x86)']);
  const local = env.LOCALAPPDATA || '';
  const inAny = (bases, ...parts) => bases.some(base => io.exists(win32.join(base, ...parts)));
  const bin = win32.join('FortniteGame', 'Binaries', 'Win64');
  const fortnite = fortniteRoots(env, io);
  const found = new Set();
  if (inAny(fortnite, bin, 'UnrealEditorFortnite-Win64-Shipping.exe')) found.add('uefn');
  if (inAny(fortnite, bin, 'FortniteClient-Win64-Shipping.exe')) found.add('fortnite_pc');
  // Lore ships with Fortnite (lore.exe) and as the Lore desktop app.
  if (inAny(fortnite, bin, 'lore.exe') || (local && io.exists(win32.join(local, 'Programs', 'lore-desktop', 'lore-desktop.exe')))
    || onPath(env, io, ['lore.exe'])) found.add('lore');
  if (pf.some(base => anyUnder(io, win32.join(base, 'Epic Games'), /^UE_\d+\.\d+$/, win32.join('Engine', 'Binaries', 'Win64', 'UnrealEditor.exe')))) found.add('unreal_editor');
  if (pf.some(base => anyUnder(io, win32.join(base, 'Blender Foundation'), /^Blender/i, 'blender.exe')) || onPath(env, io, ['blender.exe'])) found.add('blender');
  if ((local && io.exists(win32.join(local, 'Programs', 'Microsoft VS Code', 'Code.exe'))) || inAny(pf, 'Microsoft VS Code', 'Code.exe')) found.add('vscode');
  if ((local && io.exists(win32.join(local, 'Programs', 'cursor', 'Cursor.exe'))) || inAny(pf, 'cursor', 'Cursor.exe')) found.add('cursor');
  if (inAny(pf, 'Perforce', 'p4.exe') || onPath(env, io, ['p4.exe'])) found.add('p4');
  // The Xbox app is a Store package: its execution alias lands in WindowsApps.
  // existsSync is false for an app execution alias (a reparse point), so read the folder's names.
  let aliases = [];
  try { aliases = local ? io.list(win32.join(local, 'Microsoft', 'WindowsApps')) : []; } catch { /* no Store apps */ }
  if (aliases.slice(0, MAX_ENTRIES).some(name => /^XboxPcApp(CE)?\.exe$/i.test(name))) found.add('xbox_app');
  if (inAny([...pf86, ...pf], 'Sony', 'PS Remote Play', 'RemotePlay.exe')) found.add('ps_remote_play');
  if (inAny(pf, 'chiaki-ng', 'chiaki.exe') || (local && io.exists(win32.join(local, 'Programs', 'chiaki-ng', 'chiaki.exe')))
    || onPath(env, io, ['chiaki.exe'])) found.add('chiaki');
  if (inAny(pf, 'obs-studio', 'bin', '64bit', 'obs64.exe')) found.add('obs');
  if (io.exists(win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'ViGEmBus.sys'))) found.add('gamepad');
  return MACHINE_CAPABILITIES.filter(id => found.has(id));
}


/** Cache passive probes per resident process and withdraw without probing when disabled. */
export function createMachineCapabilityReport({ env = process.env, now = Date.now, detect = detectMachineCapabilities } = {}) {
  let cached;
  let checkedAt = -Infinity;
  return () => {
    if (env.UEFN_MACHINE_CAPABILITIES === '0') return [];
    if (now() - checkedAt >= 60 * 60 * 1000) {
      checkedAt = now();
      try { cached = detect({ env }); } catch { cached = undefined; }
    }
    return cached;
  };
}

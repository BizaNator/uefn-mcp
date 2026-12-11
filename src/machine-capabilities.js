// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

// What this PC can do, for the Studio's Machines page and for agents choosing a PC
// (studio_status_list machines[].capabilities). Only fixed words leave the PC: never a path,
// version string or user name. Detection is file existence and PATH lookups, no process launch.
// Mirror of vi-do-uefnmcp-studio MACHINE_CAPABILITIES.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { win32 } from 'node:path';

export const MACHINE_CAPABILITIES = Object.freeze([
  'uefn', 'fortnite_pc', 'unreal_editor', 'blender', 'vscode', 'cursor',
  'p4', 'lore', 'xbox_app', 'ps_remote_play', 'chiaki', 'obs', 'gamepad',
]);

const unique = list => [...new Set(list.filter(Boolean))];

/** Fortnite install folders: the Epic launcher's list first, then the default folder. */
function fortniteRoots(env, fsx) {
  const roots = [];
  try {
    const data = JSON.parse(fsx.read(win32.join(env.ProgramData || 'C:\\ProgramData', 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat')));
    for (const row of data.InstallationList || []) if (String(row.AppName) === 'Fortnite' && row.InstallLocation) roots.push(row.InstallLocation);
  } catch { /* no launcher list */ }
  for (const base of unique([env.ProgramFiles, env.ProgramW6432, 'C:\\Program Files'])) roots.push(win32.join(base, 'Epic Games', 'Fortnite'));
  return unique(roots);
}

function onPath(env, fsx, names) {
  for (const dir of String(env.PATH || env.Path || '').split(';').filter(Boolean)) {
    for (const name of names) if (fsx.exists(win32.join(dir, name))) return true;
  }
  return false;
}

function anyUnder(fsx, dir, pattern, file) {
  let names = [];
  try { names = fsx.list(dir); } catch { return false; }
  return names.some(name => pattern.test(name) && fsx.exists(win32.join(dir, name, file)));
}

/** Detect this PC's capabilities. Windows only; elsewhere an empty list. */
export function detectMachineCapabilities({ env = process.env, platform = process.platform, fsx = {} } = {}) {
  if (platform !== 'win32') return [];
  const io = {
    exists: fsx.exists || existsSync,
    list: fsx.list || (dir => readdirSync(dir)),
    read: fsx.read || (path => readFileSync(path, 'utf8')),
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
  if (aliases.some(name => /^XboxPcApp(CE)?\.exe$/i.test(name))) found.add('xbox_app');
  if (inAny([...pf86, ...pf], 'Sony', 'PS Remote Play', 'RemotePlay.exe')) found.add('ps_remote_play');
  if (inAny(pf, 'chiaki-ng', 'chiaki.exe') || (local && io.exists(win32.join(local, 'Programs', 'chiaki-ng', 'chiaki.exe')))
    || onPath(env, io, ['chiaki.exe'])) found.add('chiaki');
  // An installed OBS, or this client's private recorder (docs/RECORDER.md).
  if (inAny(pf, 'obs-studio', 'bin', '64bit', 'obs64.exe') || (local && io.exists(win32.join(local, 'uefn-mcp', 'recorder')))) found.add('obs');
  if (inAny(pf, 'Nefarius Software Solutions', 'ViGEm Bus Driver')) found.add('gamepad');
  return MACHINE_CAPABILITIES.filter(id => found.has(id));
}

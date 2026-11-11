// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Choose which processes may be closed when they block an Epic update,
// relaunch, sync, or recovery. Identity keeps the kill on the right process.
// node, python, and explorer are never selected.

import { spawn } from 'node:child_process';

export const EDITOR_FAMILIES = Object.freeze(['uefn', 'unreal']);

const EXACT = Object.freeze({
  'unrealeditorfortnite-win64-shipping': 'uefn',
  unrealeditor: 'unreal',
  'fortniteclient-win64-shipping': 'fortnite',
  'fortniteclient-win64-shipping_be': 'fortnite-anticheat',
  'fortniteclient-win64-shipping_eac': 'fortnite-anticheat',
  easyanticheat: 'fortnite-anticheat',
  easyanticheat_eos: 'fortnite-anticheat',
  epicgameslauncher: 'launcher',
  epicwebhelper: 'launcher',
  crashreportclient: 'crash',
  crashreporteditor: 'crash',
  crashreportclienteditor: 'crash',
  p4: 'p4',
  p4v: 'p4',
  lore: 'lore',
  git: 'git',
});

function norm(value) {
  return String(value || '').trim().toLowerCase();
}

export function classifyProcess(proc) {
  const name = norm(proc?.name);
  const exe = String(proc?.exe || '');
  if (EXACT[name]) return EXACT[name];
  if (name === 'code' && /visual studio code|\\code\.exe$/i.test(exe)) return 'vscode';
  return null;
}

function mentionsProject(proc, projectPath) {
  if (!projectPath) return false;
  const hay = `${proc?.commandLine || ''} ${proc?.exe || ''}`.toLowerCase();
  return hay.includes(String(projectPath).toLowerCase());
}

function samePid(proc, identity) {
  const pid = Number(proc?.pid);
  if (!Number.isInteger(pid)) return false;
  return pid === Number(identity?.pid) || pid === Number(identity?.windowPid);
}

/**
 * @returns {{ matched: object[], skipped: object[] }}
 */
export function selectUpdateBlockers(processes, identity = {}) {
  const matched = [];
  const skipped = [];
  for (const proc of processes || []) {
    const family = classifyProcess(proc);
    if (!family) {
      skipped.push({ pid: proc?.pid, name: proc?.name, why: 'not an update blocker' });
      continue;
    }
    const identified = samePid(proc, identity);
    const projectHit = mentionsProject(proc, identity.projectPath);
    if (EDITOR_FAMILIES.includes(family) && !identified && !projectHit) {
      skipped.push({ pid: proc?.pid, name: proc?.name, family, why: 'missing project or pid identity' });
      continue;
    }
    if ((family === 'git' || family === 'vscode' || family === 'p4' || family === 'lore') && identity.projectPath && !projectHit && !identified) {
      skipped.push({ pid: proc?.pid, name: proc?.name, family, why: 'identity does not match this project' });
      continue;
    }
    if ((family === 'git' || family === 'vscode') && !identity.projectPath && !identified) {
      skipped.push({ pid: proc?.pid, name: proc?.name, family, why: 'missing project or pid identity' });
      continue;
    }
    matched.push({
      pid: proc.pid,
      name: proc.name,
      exe: proc.exe || '',
      family,
      sessionId: proc.sessionId,
      why: identified ? 'pid identity' : (projectHit ? 'project command line' : 'update blocker name'),
    });
  }
  return { matched, skipped };
}

export async function closeBlockers(matched, {
  save,
  graceful,
  force,
  stillAlive,
} = {}) {
  let saveResult = null;
  const editors = matched.filter((proc) => EDITOR_FAMILIES.includes(proc.family));
  if (editors.length && typeof save === 'function') {
    try {
      saveResult = await save(editors);
    } catch (err) {
      saveResult = { ok: false, error: err?.message || String(err), continued: true };
    }
  }
  const killed = [];
  for (const proc of matched) {
    const gracefulResult = typeof graceful === 'function' ? await graceful(proc) : { ok: false };
    const alive = typeof stillAlive === 'function'
      ? await stillAlive(proc, gracefulResult)
      : gracefulResult?.alive !== false;
    if (!alive) {
      killed.push({ ...proc, how: 'graceful', killed: true });
      continue;
    }
    const forceResult = typeof force === 'function' ? await force(proc) : { ok: false, error: 'no force transport' };
    killed.push({
      ...proc,
      how: 'force',
      killed: forceResult?.ok !== false,
      graceful: gracefulResult,
      force: forceResult,
    });
  }
  return { save: saveResult, killed };
}

function runTaskkill(proc, force) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, error: 'force-kill runs on Windows', pid: proc.pid, force });
  }
  return new Promise((resolve) => {
    const args = ['/PID', String(proc.pid), '/T'];
    if (force) args.push('/F');
    const child = spawn('taskkill', args, { windowsHide: true });
    let stderr = '';
    child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (err) => resolve({ ok: false, error: err.message, pid: proc.pid }));
    child.on('close', (code) => resolve({ ok: code === 0, exitCode: code, pid: proc.pid, stderr }));
  });
}

export function defaultGraceful(proc) {
  return runTaskkill(proc, false);
}

export function defaultForce(proc) {
  return runTaskkill(proc, true);
}

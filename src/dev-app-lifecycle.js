// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// dev_app — start / stop / restart / status for the dev apps a UEFN crew needs to
// keep moving (BMON-1293 owner order 2026-11-16: "without asking").
//
// Guards that stay:
//  - BrainMon and agent processes (node, python, claude, codex, psmux/tmux, shells,
//    terminals, sshd) are never selected, and an app is never stopped while it is an
//    ancestor of this process or has an agent process among its descendants
//    (e.g. Claude running in a VS Code / Cursor terminal).
//  - Editors (UEFN / Unreal) are not stopped when a person used this desktop within
//    humanIdleSec, unless force=true.
//  - No uploads or publishes. Nothing here presses buttons in any dialog.
// Stop is graceful (WM_CLOSE) first, then a forced tree kill after graceSec.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

const PF = process.env.ProgramFiles || 'C:\\Program Files';
const PF86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const LAD = process.env.LOCALAPPDATA || '';

export const APPS = Object.freeze({
  fortnite: {
    names: ['FortniteClient-Win64-Shipping', 'FortniteClient-Win64-Shipping_EAC', 'FortniteClient-Win64-Shipping_BE',
      'FortniteLauncher', 'EasyAntiCheat', 'EasyAntiCheat_EOS'],
    start: { uri: 'com.epicgames.launcher://apps/Fortnite?action=launch&silent=true' },
  },
  uefn: {
    names: ['UnrealEditorFortnite-Win64-Shipping', 'CrashReportClientEditor'],
    editor: true,
    start: { exe: `${PF}\\Epic Games\\Fortnite\\FortniteGame\\Binaries\\Win64\\UnrealEditorFortnite-Win64-Shipping.exe`, projectArg: true },
  },
  unreal: { names: ['UnrealEditor', 'CrashReportClientEditor'], editor: true, start: { exe: null, projectArg: true } },
  launcher: {
    names: ['EpicGamesLauncher', 'EpicWebHelper'],
    start: { exe: `${PF86}\\Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe` },
  },
  p4v: { names: ['p4v'], start: { exe: `${PF}\\Perforce\\p4v.exe` } },
  p4: { names: ['p4'], start: null },
  lore: { names: ['lore', 'Lore'], start: { exe: null } },
  urc: { names: ['urc', 'URC', 'UnrealRevisionControl'], start: { exe: null } },
  vscode: { names: ['Code'], exePattern: /code\.exe$/i, start: { exe: `${LAD}\\Programs\\Microsoft VS Code\\Code.exe` } },
  cursor: { names: ['Cursor'], start: { exe: `${LAD}\\Programs\\cursor\\Cursor.exe` } },
  obs: { names: ['obs64', 'obs32'], start: { exe: `${PF}\\obs-studio\\bin\\64bit\\obs64.exe` } },
});

// Never selected, and their presence below a target blocks stopping it.
export const PROTECTED = /^(node|python\d*|pythonw|py|claude|codex|codex-.*|psmux|tmux|brainmon.*|brain-.*|powershell|pwsh|cmd|conhost|openconsole|windowsterminal|wt|wezterm.*|alacritty|bash|sh|sshd|ssh|ssh-agent|explorer|svchost|services|lsass|csrss|winlogon|dwm|system)$/i;

const norm = (n) => String(n || '').replace(/\.exe$/i, '').trim();

function envList(app) {
  const raw = process.env[`UEFN_DEVAPP_${app.toUpperCase()}_NAMES`];
  return raw ? raw.split(/[;,]/).map(norm).filter(Boolean) : [];
}

export function appSpec(app, env = process.env) {
  const spec = APPS[app];
  if (!spec) return null;
  const names = [...spec.names, ...envList(app)].map((n) => n.toLowerCase());
  const exeOverride = env[`UEFN_DEVAPP_${app.toUpperCase()}_EXE`];
  const start = spec.start ? { ...spec.start, ...(exeOverride ? { exe: exeOverride } : {}) } : null;
  return { app, names, exePattern: spec.exePattern || null, editor: !!spec.editor, start };
}

export function matchProcesses(spec, processes) {
  return (processes || []).filter((p) => {
    const name = norm(p.name);
    if (PROTECTED.test(name)) return false;
    if (!spec.names.includes(name.toLowerCase())) return false;
    if (spec.exePattern && p.exe && !spec.exePattern.test(p.exe)) return false;
    return true;
  });
}

function childrenIndex(processes) {
  const idx = new Map();
  for (const p of processes) {
    const key = Number(p.parentPid);
    if (!idx.has(key)) idx.set(key, []);
    idx.get(key).push(p);
  }
  return idx;
}

export function descendants(pid, processes) {
  const idx = childrenIndex(processes), out = [], seen = new Set([pid]);
  const stack = [...(idx.get(pid) || [])];
  while (stack.length) {
    const p = stack.pop();
    if (seen.has(p.pid)) continue;
    seen.add(p.pid); out.push(p);
    stack.push(...(idx.get(p.pid) || []));
  }
  return out;
}

export function ancestors(pid, processes) {
  const byPid = new Map(processes.map((p) => [Number(p.pid), p]));
  const out = new Set(); let cur = byPid.get(Number(pid));
  while (cur && !out.has(Number(cur.parentPid)) && Number(cur.parentPid) > 0) {
    out.add(Number(cur.parentPid)); cur = byPid.get(Number(cur.parentPid));
  }
  return out;
}

/** Roots of the matched set (a match whose parent is also a match is closed with it). */
export function planStop(spec, processes, selfPid = process.pid) {
  const matched = matchProcesses(spec, processes);
  const ids = new Set(matched.map((p) => Number(p.pid)));
  const roots = matched.filter((p) => !ids.has(Number(p.parentPid)));
  const mine = ancestors(selfPid, processes);
  const blocked = [];
  const targets = [];
  for (const p of roots) {
    if (mine.has(Number(p.pid)) || Number(p.pid) === Number(selfPid)) {
      blocked.push({ pid: p.pid, name: p.name, why: 'this MCP process runs inside it' });
      continue;
    }
    const agents = descendants(Number(p.pid), processes).filter((d) => PROTECTED.test(norm(d.name)) && !/^(conhost|openconsole|cmd|powershell|pwsh|bash|sh)$/i.test(norm(d.name)));
    if (agents.length) {
      blocked.push({ pid: p.pid, name: p.name, why: 'agent/BrainMon processes run inside it', agents: agents.map((a) => ({ pid: a.pid, name: a.name })) });
      continue;
    }
    targets.push(p);
  }
  return { matched, targets, blocked };
}

// ---------------------------------------------------------------------------
// Windows transports (injectable for tests)
// ---------------------------------------------------------------------------

function ps(command, timeout = 20000) {
  const exe = process.env.UEFN_POWERSHELL || 'powershell.exe';
  return spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, timeout });
}

export function listProcessesWindows() {
  const r = ps("Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,SessionId | ConvertTo-Json -Compress");
  if (r.status !== 0) throw new Error(`Process census failed: ${String(r.stderr || '').trim()}`);
  const rows = JSON.parse(r.stdout || '[]');
  return (Array.isArray(rows) ? rows : [rows]).map((x) => ({
    pid: x.ProcessId, parentPid: x.ParentProcessId, name: x.Name, exe: x.ExecutablePath || '', sessionId: x.SessionId,
  }));
}

export function sessionIdWindows() {
  const r = ps('(Get-Process -Id $PID).SessionId', 8000);
  const n = Number.parseInt(String(r.stdout || '').trim(), 10);
  return Number.isFinite(n) ? n : null;
}

export function idleSecondsWindows() {
  const r = ps(`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class UefnDevIdle{[StructLayout(LayoutKind.Sequential)]public struct L{public uint s;public uint t;}[DllImport("user32.dll")]public static extern bool GetLastInputInfo(ref L i);public static double Idle(){var i=new L();i.s=(uint)Marshal.SizeOf(i);if(!GetLastInputInfo(ref i))return -1;return ((uint)Environment.TickCount-i.t)/1000.0;}}'; [UefnDevIdle]::Idle()`);
  const n = Number.parseFloat(String(r.stdout || '').trim());
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function taskkill(pid, force) {
  const args = ['/PID', String(pid)];
  if (force) args.push('/T', '/F');
  const r = spawnSync('taskkill', args, { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  return { ok: r.status === 0, exitCode: r.status, stderr: String(r.stderr || '').trim() };
}

function quoteOk(values) {
  for (const v of values) if (/["%\r\n^&|<>]/.test(String(v))) throw new Error('Unsupported character in dev_app start argument');
}

export function startCommandLine(start, args = []) {
  if (start.uri) return `start "" "${start.uri}"`;
  quoteOk([start.exe, ...args]);
  return `start "" /D "${dirname(start.exe)}" "${start.exe}" ${args.map((a) => `"${a}"`).join(' ')}`.trim();
}

export async function startInteractiveTask(commandLine, { sleep, dir = tmpdir() } = {}) {
  const id = randomUUID();
  const cmd = join(dir, `uefn-devapp-${id}.cmd`);
  const task = `uefn-mcp-devapp-${id}`;
  writeFileSync(cmd, `@echo off\r\n${commandLine}\r\n`);
  const st = (a) => spawnSync('schtasks', a, { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  try {
    const c = st(['/Create', '/TN', task, '/TR', `"${cmd}"`, '/SC', 'ONCE', '/ST', '23:59', '/IT', '/F']);
    if (c.status !== 0) return { ok: false, error: `scheduled task create failed: ${String(c.stderr || c.stdout).trim()}` };
    const r = st(['/Run', '/TN', task]);
    if (r.status !== 0) return { ok: false, error: `scheduled task run failed (is the user logged on?): ${String(r.stderr || r.stdout).trim()}` };
    await sleep(4000);
    return { ok: true, via: 'scheduled_task_interactive' };
  } finally {
    st(['/Delete', '/TN', task, '/F']);
    try { rmSync(cmd, { force: true }); } catch { /* best effort */ }
  }
}

function startDirect(commandLine) {
  const child = spawn('cmd.exe', ['/d', '/s', '/c', commandLine], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
  child.unref();
  return { ok: true, via: 'direct' };
}

// ---------------------------------------------------------------------------

export async function devApp(opts = {}, deps = {}) {
  const {
    platform = process.platform,
    env = process.env,
    selfPid = process.pid,
    listProcesses = listProcessesWindows,
    kill = taskkill,
    sessionId = sessionIdWindows,
    idleSeconds = idleSecondsWindows,
    runTask = startInteractiveTask,
    runDirect = startDirect,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    pathExists = existsSync,
  } = deps;
  const action = opts.action || 'status';
  const spec = appSpec(opts.app, env);
  const base = { action, app: opts.app, asked: false };
  if (!spec) return { ...base, ok: false, error: `Unknown app. Known: ${Object.keys(APPS).join(', ')}` };
  if (!['status', 'start', 'stop', 'restart'].includes(action)) return { ...base, ok: false, error: 'action must be status|start|stop|restart' };
  if (platform !== 'win32') return { ...base, ok: false, error: 'dev_app requires Windows' };
  const graceSec = Number.isInteger(opts.graceSec) ? Math.min(Math.max(opts.graceSec, 1), 300) : 20;
  const humanIdleSec = Number.isInteger(opts.humanIdleSec) ? opts.humanIdleSec : Number(env.UEFN_LIFECYCLE_HUMAN_IDLE_SEC || 60);

  let processes = listProcesses();
  const result = { ...base, ok: true, running: matchProcesses(spec, processes).map((p) => ({ pid: p.pid, name: p.name, exe: p.exe, sessionId: p.sessionId })) };
  if (action === 'status') return result;

  if (action === 'stop' || action === 'restart') {
    const plan = planStop(spec, processes, selfPid);
    result.blocked = plan.blocked;
    if (plan.blocked.length) {
      return { ...result, ok: false, error: 'Refused: BrainMon/agent processes would be killed. Close those first or stop the app manually.' };
    }
    if (plan.targets.length && spec.editor && !opts.force) {
      const idle = await idleSeconds();
      result.idleSeconds = idle;
      if (idle != null && idle < humanIdleSec) {
        return { ...result, ok: false, error: `A person used this desktop ${Math.round(idle)}s ago (< ${humanIdleSec}s); the human at the editor comes first. Retry later or pass force=true.` };
      }
    }
    const stopped = [];
    for (const p of plan.targets) stopped.push({ pid: p.pid, name: p.name, graceful: kill(p.pid, false) });
    const deadline = Date.now() + graceSec * 1000;
    const alive = () => { processes = listProcesses(); const live = new Set(processes.map((x) => Number(x.pid))); return plan.targets.filter((p) => live.has(Number(p.pid))); };
    let left = plan.targets.length ? alive() : [];
    while (left.length && Date.now() < deadline) { await sleep(1000); left = alive(); }
    for (const p of left) {
      const entry = stopped.find((s) => s.pid === p.pid);
      entry.force = kill(p.pid, true);
    }
    if (left.length) { await sleep(1500); left = alive(); }
    result.stopped = stopped.map((s) => ({ ...s, how: s.force ? 'force' : 'graceful', exited: !left.some((p) => p.pid === s.pid) }));
    if (left.length) return { ...result, ok: false, error: 'Some processes are still running after a forced kill', stillRunning: left.map((p) => p.pid) };
    if (action === 'stop') return result;
  }

  // start / restart
  if (!spec.start) return { ...result, ok: false, error: `${opts.app} has no start command (CLI tool)` };
  if (action === 'start' && result.running.length && !opts.allowSecondInstance) {
    return { ...result, alreadyRunning: true };
  }
  const start = { ...spec.start };
  if (opts.exe) start.exe = opts.exe;
  if (!start.uri && !start.exe) return { ...result, ok: false, error: `No executable for ${opts.app}; pass exe or set UEFN_DEVAPP_${opts.app.toUpperCase()}_EXE` };
  if (start.exe && !pathExists(start.exe)) return { ...result, ok: false, error: `Executable not found: ${start.exe}` };
  const args = [...(opts.args || [])];
  if (start.projectArg) {
    const project = opts.projectPath || env.UEFN_PROJECT_PATH || '';
    if (project) args.unshift(project);
  }
  let line;
  try { line = startCommandLine(start, args); } catch (err) { return { ...result, ok: false, error: err.message }; }
  const session = opts.useScheduledTask === true ? 0 : (opts.useScheduledTask === false ? 1 : sessionId());
  const started = session === 0 ? await runTask(line, { sleep }) : runDirect(line);
  result.started = started;
  if (!started.ok) return { ...result, ok: false, error: started.error };
  if (spec.editor) result.note = 'Editor started. Use launch_editor action=launch to verify the Python relay and Verse workflow are ready.';
  return result;
}

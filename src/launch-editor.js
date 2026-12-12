// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// launch_editor — CLIENT wrapper around client/relaunch_editor.ps1.
// BMON-1293 (owner order 2026-11-16): no operator approval file. The Windows
// helper journals its own per-operation intent, closes normally (force: then
// kills), and verifies functional relay readiness. No automatic retry.

import { spawn, spawnSync } from 'child_process';
import { createConnection } from 'net';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { basename, dirname, extname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { CONFIG } from './config.js';
import { randomUUID } from 'node:crypto';
import { resolveRepoRoot } from './client-update.js';

export const DEFAULT_TIMEOUT_SEC = 300;
export const RELAUNCH_SCRIPT = 'client/relaunch_editor.ps1';


function defaultRepoRoot() {
  return resolveRepoRoot(join(dirname(fileURLToPath(import.meta.url)), '..'));
}

export function powershellExe(env = process.env, platform = process.platform) {
  if (env.UEFN_POWERSHELL) return env.UEFN_POWERSHELL;
  return platform === 'win32' ? 'powershell.exe' : 'pwsh';
}

export function relaunchScriptPath(repoRoot = defaultRepoRoot()) {
  return join(repoRoot, ...RELAUNCH_SCRIPT.split('/'));
}

export function resolveProjectFile(projectPath, io = {}) {
  const exists = io.existsSync || existsSync;
  const readdir = io.readdirSync || readdirSync;
  const stat = io.statSync || statSync;
  if (!projectPath || !String(projectPath).trim()) {
    throw new Error('projectPath is required (or set UEFN_PROJECT_PATH / UEFN_PROJECT_NAME\'s island folder)');
  }
  const raw = resolve(String(projectPath).trim());
  if (!exists(raw)) {
    throw new Error(`ProjectPath not found: ${raw}`);
  }
  const isDir = io.isDirectory != null ? io.isDirectory(raw) : stat(raw).isDirectory();
  if (!isDir) {
    if (extname(raw).toLowerCase() !== '.uefnproject') {
      throw new Error(`ProjectPath is not a .uefnproject file: ${raw}`);
    }
    return raw;
  }
  const files = readdir(raw).filter((f) => String(f).toLowerCase().endsWith('.uefnproject'));
  if (files.length === 0) {
    throw new Error(`no .uefnproject in ${raw}`);
  }
  if (files.length > 1) {
    throw new Error(`${files.length} .uefnproject files in ${raw} — name one explicitly`);
  }
  return join(raw, files[0]);
}

export function projectNameFromFile(projectFile) {
  return basename(projectFile, extname(projectFile));
}

export function sameProject(liveName, wantedName) {
  if (!liveName || !wantedName) return false;
  return String(liveName).trim().toLowerCase() === String(wantedName).trim().toLowerCase();
}

export function pingPort(host, port, timeoutMs = 800) {
  return new Promise((resolvePing) => {
    const sock = createConnection({ host, port });
    const timer = setTimeout(() => { sock.destroy(); resolvePing(false); }, timeoutMs);
    sock.on('connect', () => { clearTimeout(timer); sock.destroy(); resolvePing(true); });
    sock.on('error', () => { clearTimeout(timer); resolvePing(false); });
  });
}

export function readWindowsSessionId({ spawnSyncFn = spawnSync, env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32') return 1;
  const exe = powershellExe(env, platform);
  const r = spawnSyncFn(
    exe,
    ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id $PID).SessionId'],
    { encoding: 'utf8', windowsHide: true, timeout: 8000 }
  );
  const n = Number.parseInt(String(r.stdout || '').trim(), 10);
  return Number.isFinite(n) ? n : null;
}

export function buildRelaunchArgs(opts) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', opts.scriptPath, '-ProjectPath', opts.projectPath,
    '-Action', opts.action || 'launch', '-OperationId', opts.operationId];
  for (const [key, flag] of [['timeoutSec','TimeoutSec'], ['relayPort','RelayPort'],
    ['versePort','VersePort'], ['editorExe','EditorExe'], ['approvalFile','ApprovalFile'],
    ['humanIdleSec','HumanIdleSec']]) {
    if (opts[key] != null && opts[key] !== '') args.push('-' + flag, String(opts[key]));
  }
  if (opts.force) args.push('-Force');
  if (opts.saveBeforeClose) args.push('-SaveBeforeClose');
  if (opts.allowSavedHungClose) args.push('-AllowSavedHungClose');
  if (opts.desktopUpdateRecovery) args.push('-DesktopUpdateRecovery', '-DesktopUpdateAttempt', opts.desktopUpdateAttempt, '-DesktopUpdateVersion', opts.desktopUpdateVersion);
  if (opts.secondDesktopSaveFailure) args.push('-SecondDesktopSaveFailure');
  if (opts.expectedEditorPid) args.push('-ExpectedEditorPid', String(opts.expectedEditorPid));
  if (opts.expectedStartFileTime) args.push('-ExpectedStartFileTime', opts.expectedStartFileTime);
  if (opts.whatIf) args.push('-WhatIf');
  return args;
}

// Only the exact invocation's structured evidence can establish success. Old
// scripts and truncated output are UNKNOWN, even if their process exits zero.
export function parseRelaunchResult({ stdout = '', stderr = '', exitCode = 0 } = {}, expected = {}) {
  const log = `${stdout}\n${stderr}`.replace(/\r/g, '').trim();
  const lines = String(stdout).split(/\r?\n/).filter(l => l.startsWith('UEFN_LIFECYCLE_RESULT='));
  const unknown = error => ({ ok:false, uncertain:true, launched:null, closed:null,
    alreadyOpen:false, pid:null, sessionId:null, relay:false, verseWorkflow:false,
    launchStartedVerified:false, retryAllowed:false, error, exitCode, log });
  if (lines.length !== 1) return unknown('Missing or duplicate lifecycle result; reconcile the retained operation before another attempt.');
  let doc;
  try { doc = JSON.parse(lines[0].slice('UEFN_LIFECYCLE_RESULT='.length)); }
  catch { return unknown('Malformed lifecycle result; outcome is unknown.'); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)
      || doc.operationId !== expected.operationId || doc.projectFile !== expected.projectFile
      || doc.action !== expected.action || typeof doc.ok !== 'boolean'
      || typeof doc.uncertain !== 'boolean' || typeof doc.launched !== 'boolean'
      || typeof doc.closed !== 'boolean' || typeof doc.alreadyOpen !== 'boolean') return unknown('Lifecycle result identity or shape mismatch.');
  const consistent = expected.action === 'relaunch'
    ? doc.closed && doc.launched && !doc.alreadyOpen
    : expected.action === 'launch'
      ? !doc.closed && doc.launched !== doc.alreadyOpen
      : expected.action === 'close'
        ? doc.closed && !doc.launched && !doc.alreadyOpen
        : !doc.closed && !doc.launched;
  if (doc.ok && !consistent) return unknown('Contradictory lifecycle result; reconcile actual process state.');
  const ready = expected.action === 'close'
    ? doc.closed === true && doc.launched === false
    : doc.relay === true && doc.verseWorkflow === true
      && doc.projectOpenVerified !== false && doc.launchedElevated !== true
      && Number.isInteger(doc.pid) && doc.pid > 0 && Number.isInteger(doc.sessionId) && doc.sessionId > 0;
  const ok = exitCode === 0 && doc.ok === true && doc.uncertain === false && ready;
  const launchStartedVerified = expected.action === 'launch' && exitCode === 1 && consistent &&
    doc.status === 'outcome_unknown_do_not_retry' && doc.ok === false && doc.uncertain &&
    doc.launchStartedVerified === true && doc.launched && !doc.alreadyOpen && doc.launchedElevated === false &&
    doc.projectOpenVerified === false && doc.relay === false && doc.verseWorkflow === false &&
    Number.isSafeInteger(doc.pid) && doc.pid > 0 && Number.isSafeInteger(doc.sessionId) && doc.sessionId > 0;
  return { ...doc, ok, launchStartedVerified, retryAllowed:false, exitCode, log,
    error: ok ? null : (doc.error || 'Lifecycle did not establish verified readiness.') };
}

function spawnCaptured(exe, args, { timeoutMs, spawnFn = spawn } = {}) {
  return new Promise((resolveSpawn, reject) => {
    const child = spawnFn(exe, args, { windowsHide: true });
    let stdout = '', stderr = '', settled = false;
    const finish = (fn, result) => { if (settled) return; settled=true; clearTimeout(timer); fn(result); };
    // The PowerShell operation owns its deadlines and journal. A transport
    // timeout does not authorize killing its editor or launching a replacement.
    const timer = setTimeout(() => finish(reject, new Error('Lifecycle helper timed out; outcome unknown. Do not replay.')), timeoutMs);
    child.stdout?.on('data', d => { if (stdout.length < 1024 * 1024) stdout += String(d).slice(0,1024*1024-stdout.length); });
    child.stderr?.on('data', d => { if (stderr.length < 1024 * 1024) stderr += String(d).slice(0,1024*1024-stderr.length); });
    child.on('error', err => finish(reject, err));
    child.on('close', code => finish(resolveSpawn, { stdout, stderr, exitCode:code ?? 1 }));
  });
}

// SSH-driven seats run in session 0 (no desktop). Run the same helper through a
// one-shot interactive (/IT) scheduled task in the logged-on user's session and
// read its captured stdout back. The task is deleted afterwards.
export function scheduledTaskWrapper({ exe, args, outFile, errFile, doneFile }) {
  for (const value of [exe, ...args, outFile, errFile, doneFile]) {
    if (/["%\r\n^&|<>]/.test(String(value))) throw new Error('Unsupported character in scheduled-task lifecycle argument');
  }
  const quoted = [exe, ...args].map((a) => `"${a}"`).join(' ');
  return `@echo off\r\n${quoted} > "${outFile}" 2> "${errFile}"\r\necho %ERRORLEVEL% > "${doneFile}"\r\n`;
}

export async function runViaScheduledTask(exe, args, { timeoutMs, operationId, spawnSyncFn = spawnSync,
  io = {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), dir = tmpdir() } = {}) {
  const write = io.writeFileSync || writeFileSync, read = io.readFileSync || readFileSync;
  const exists = io.existsSync || existsSync, remove = io.rmSync || rmSync;
  const base = join(dir, `uefn-lifecycle-${operationId}`);
  const files = { cmd: base + '.cmd', outFile: base + '.out', errFile: base + '.err', doneFile: base + '.done' };
  const task = `uefn-mcp-lifecycle-${operationId}`;
  write(files.cmd, scheduledTaskWrapper({ exe, args, ...files }));
  const schtasks = (a) => spawnSyncFn('schtasks', a, { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  try {
    const created = schtasks(['/Create', '/TN', task, '/TR', `"${files.cmd}"`, '/SC', 'ONCE', '/ST', '23:59', '/IT', '/RL', 'LIMITED', '/F']);
    if (created.status !== 0) throw new Error(`Interactive scheduled task could not be created: ${String(created.stderr || created.stdout).trim()}`);
    const ran = schtasks(['/Run', '/TN', task]);
    if (ran.status !== 0) throw new Error(`Interactive scheduled task could not start (is the user logged on?): ${String(ran.stderr || ran.stdout).trim()}`);
    const deadline = Date.now() + timeoutMs;
    while (!exists(files.doneFile)) {
      if (Date.now() >= deadline) throw new Error('Lifecycle helper timed out in the interactive task; outcome unknown. Do not replay.');
      await sleep(1000);
    }
    await sleep(200);
    const text = (f) => (exists(f) ? String(read(f, 'utf8')) : '');
    const code = Number.parseInt(text(files.doneFile).trim(), 10);
    return { stdout: text(files.outFile), stderr: text(files.errFile), exitCode: Number.isFinite(code) ? code : 1, viaScheduledTask: true };
  } finally {
    schtasks(['/Delete', '/TN', task, '/F']);
    for (const f of Object.values(files)) { try { remove(f, { force: true }); } catch { /* best effort */ } }
  }
}

/** The Windows helper journals its intent, checks process custody, and prepares
 * startup settings after editor exit. Recent desktop input blocks closing
 * unless force, which can also close a dirty/hung editor (graceful, then kill).
 */
export async function launchEditor(opts = {}) {
  const env = opts.env || process.env;
  const action = opts.killOnly ? 'close' : (opts.action || (opts.ifAlreadyOpen === 'relaunch' ? 'relaunch' : 'launch'));
  const operationId = randomUUID();
  const refused = error => ({ok:false, error, action, operationId, alreadyOpen:false,
    launched:false, closed:false, uncertain:false, retryAllowed:false});
  const timeoutSec = opts.timeoutSec ?? DEFAULT_TIMEOUT_SEC;
  const relayPort = opts.relayPort ?? CONFIG.relay.port;
  const versePort = opts.versePort ?? CONFIG.verseWorkflow.port;
  if ((opts.saveBeforeClose && (opts.force || action !== 'close')) || ((opts.allowSavedHungClose || opts.desktopUpdateRecovery) &&
      (!opts.saveBeforeClose || !Number.isInteger(opts.expectedEditorPid) || opts.expectedEditorPid <= 0 ||
        opts.expectedEditorPid > 0x7fffffff || !/^[1-9]\d{16,17}$/.test(opts.expectedStartFileTime || '')))) return refused('Verified save requires normal close.');
  if (!['skip','launch','relaunch','close'].includes(action)) return refused('Unsupported lifecycle action.');
  if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 600) return refused('timeoutSec must be an integer from 1 to 600.');
  if (opts.skipRelay || !Number.isInteger(relayPort) || relayPort < 1 || relayPort > 65535
    || !Number.isInteger(versePort) || versePort < 1 || versePort > 65535) return refused('Functional relay and Verse readiness are required; skipRelay is not supported.');
  if ((opts.platform || process.platform) !== 'win32') return refused('launch_editor requires Windows.');
  let viaTask = opts.useScheduledTask === true;
  if (opts.useScheduledTask === undefined && !opts.spawn && env.UEFN_LIFECYCLE_AUTO_TASK !== '0') {
    viaTask = readWindowsSessionId({ env, platform: 'win32' }) === 0;
  }
  let projectFile;
  try { projectFile = resolveProjectFile(opts.projectPath || env.UEFN_PROJECT_PATH || env.UEFN_PROJECT || '', opts.io); }
  catch (err) { return refused(err.message); }
  const scriptPath = opts.scriptPath || relaunchScriptPath(opts.repoRoot);
  if (!(opts.io?.existsSync || existsSync)(scriptPath)) return refused(`Lifecycle script not found: ${scriptPath}`);
  const exe = opts.powershell || powershellExe(env, 'win32');
  const args = buildRelaunchArgs({scriptPath, projectPath:projectFile, timeoutSec,
    relayPort, versePort, editorExe:opts.editorExe, action, operationId,
    approvalFile:env.UEFN_EDITOR_LIFECYCLE_APPROVAL_FILE, whatIf:opts.whatIf,
    force:opts.force === true, saveBeforeClose:opts.saveBeforeClose === true, allowSavedHungClose:opts.allowSavedHungClose === true,
    desktopUpdateRecovery:opts.desktopUpdateRecovery === true, desktopUpdateAttempt:opts.desktopUpdateAttempt, desktopUpdateVersion:opts.desktopUpdateVersion, secondDesktopSaveFailure:opts.secondDesktopSaveFailure === true, expectedEditorPid:opts.expectedEditorPid, expectedStartFileTime:opts.expectedStartFileTime, humanIdleSec:opts.humanIdleSec});
  try {
    const timeoutMs = (timeoutSec+90)*1000;
    const result = viaTask
      ? await (opts.runViaScheduledTask || runViaScheduledTask)(exe, args, { timeoutMs, operationId })
      : await spawnCaptured(exe,args,{timeoutMs,spawnFn:opts.spawn || spawn});
    return { ...parseRelaunchResult(result,{operationId,projectFile,action}), operationId,
      project:projectNameFromFile(projectFile), projectFile, viaScheduledTask: viaTask };
  } catch (err) {
    return { ...refused(err.message), projectFile, launched:null, closed:null, uncertain:true };
  }
}

export function exitHint(code, log = '') {
  return (log.split('\n').findLast(l => /FAIL|Error/i.test(l)) || `Lifecycle helper exited ${code}; no automatic retry.`).trim();
}

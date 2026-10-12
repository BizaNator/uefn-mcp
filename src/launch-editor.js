// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// launch_editor — CLIENT wrapper around client/relaunch_editor.ps1.
// Opens a UEFN island in the live editor and waits until the Verse
// workflow port (and the Python relay, unless skipRelay) actually listen.
// A PID is not success. Session 0 auto-uses -UseScheduledTask so the
// editor lands on the interactive desktop instead of rubber-stamping.

import { spawn, spawnSync } from 'child_process';
import { createConnection } from 'net';
import { existsSync, readdirSync, statSync } from 'fs';
import { basename, dirname, extname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { CONFIG } from './config.js';
import { resolveRepoRoot } from './client-update.js';
import { runEditorPython } from './editor-python-client.js';
import { buildGetProjectInfo } from './get-project-info.js';
import { applyEpicEditorMcpSettings } from './epic-mcp-settings.js';

export const DEFAULT_TIMEOUT_SEC = 300;
export const RELAUNCH_SCRIPT = 'client/relaunch_editor.ps1';

const EXIT = {
  OK: 0,
  PROJECT: 2,
  EDITOR_EXE: 3,
  EXITED: 4,
  VERSE_PORT: 5,
  RELAY: 6,
  SESSION0: 7,
  SCHTASKS: 8,
  NO_CONSOLE_USER: 9,
  TERMINATE: 10,
};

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
  const args = [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', opts.scriptPath,
    '-ProjectPath', opts.projectPath,
  ];
  if (opts.timeoutSec != null) args.push('-TimeoutSec', String(opts.timeoutSec));
  if (opts.relayPort != null) args.push('-RelayPort', String(opts.relayPort));
  if (opts.versePort != null) args.push('-VersePort', String(opts.versePort));
  if (opts.editorExe) args.push('-EditorExe', opts.editorExe);
  if (opts.taskUser) args.push('-TaskUser', opts.taskUser);
  if (opts.noClearVerse) args.push('-NoClearVerse');
  if (opts.killOnly) args.push('-KillOnly');
  if (opts.useScheduledTask) args.push('-UseScheduledTask');
  if (opts.whatIf) args.push('-WhatIf');
  if (opts.epicMcpUrl) args.push('-EpicMcpUrl', String(opts.epicMcpUrl));
  return args;
}

export function parseRelaunchResult({ stdout = '', stderr = '', exitCode = 0 } = {}) {
  const log = `${stdout || ''}\n${stderr || ''}`.replace(/\r/g, '');
  const pid = Number.parseInt((/launched PID (\d+)/i.exec(log) || [])[1], 10);
  const sessionId = Number.parseInt((/in session (\d+)/i.exec(log) || [])[1], 10);
  return {
    ok: exitCode === 0,
    exitCode,
    pid: Number.isFinite(pid) ? pid : null,
    sessionId: Number.isFinite(sessionId) ? sessionId : null,
    verseWorkflow: /:\d+ up \(Verse workflow\)/.test(log) || /:1962 up/.test(log),
    relay: /:\d+ up \(Python relay armed\)/.test(log) || /:8765 up/.test(log),
    session0Refused: exitCode === EXIT.SESSION0 || /session 0/i.test(log),
    log: log.trim(),
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Unit tests set NODE_TEST_CONTEXT; never mutate the live Editor Preferences
 * INI from those. Pass applyEpicSettings / epicIniPath / skipEpicSettings=false
 * to exercise the write.
 */
export function shouldApplyEpicSettings(opts = {}) {
  if (opts.killOnly) return false;
  if (opts.skipEpicSettings === true) return false;
  if (typeof opts.applyEpicSettings === 'function') return true;
  if (opts.epicIniPath) return true;
  if (opts.skipEpicSettings === false) return true;
  if (process.env.NODE_TEST_CONTEXT) return false;
  return true;
}

export function applyEpicSettingsForLaunch(opts, projectFile, { write }) {
  const apply = typeof opts.applyEpicSettings === 'function'
    ? opts.applyEpicSettings
    : applyEpicEditorMcpSettings;
  const mcpJsonPath = opts.mcpJsonPath
    || join(dirname(projectFile), '.mcp.json');
  try {
    return apply({
      url: opts.epicUrl || opts.epicMcpUrl,
      mcpJsonPath,
      iniPath: opts.epicIniPath,
      env: opts.env || process.env,
      write,
    });
  } catch (err) {
    return { ok: false, error: err.message, written: false };
  }
}

async function defaultGetProjectInfo() {
  try {
    const out = await runEditorPython(buildGetProjectInfo(), { timeoutMs: 8000 });
    if (!out?.ok) return null;
    return out.result || null;
  } catch {
    return null;
  }
}

function spawnCaptured(exe, args, { timeoutMs, spawnFn = spawn } = {}) {
  return new Promise((resolveSpawn, reject) => {
    const child = spawnFn(exe, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`launch_editor timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout?.on('data', (d) => { stdout += d; });
    child.stderr?.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolveSpawn({ stdout, stderr, exitCode: code ?? 1 });
    });
  });
}

/**
 * Open a UEFN island. If the requested project is already armed, skip
 * unless ifAlreadyOpen === 'relaunch'. Otherwise spawn relaunch_editor.ps1
 * and wait until the ports it owns actually listen.
 */
export async function launchEditor(opts = {}) {
  const env = opts.env || process.env;
  const projectPath = opts.projectPath
    || env.UEFN_PROJECT_PATH
    || env.UEFN_PROJECT
    || '';
  const timeoutSec = opts.timeoutSec ?? DEFAULT_TIMEOUT_SEC;
  const ifAlreadyOpen = opts.ifAlreadyOpen || 'skip';
  const verseHost = CONFIG.verseWorkflow.host;
  const versePort = opts.versePort ?? CONFIG.verseWorkflow.port;
  const relayHost = CONFIG.relay.host;
  const relayPort = opts.skipRelay ? 0 : (opts.relayPort ?? CONFIG.relay.port);
  const ping = opts.ping || pingPort;
  const getInfo = opts.getProjectInfo || defaultGetProjectInfo;
  const spawnFn = opts.spawn || spawn;
  const scriptPath = opts.scriptPath || relaunchScriptPath(opts.repoRoot);
  const platform = opts.platform || process.platform;

  let projectFile;
  try {
    projectFile = resolveProjectFile(projectPath, opts.io);
  } catch (err) {
    return { ok: false, error: err.message, alreadyOpen: false };
  }
  const wantedName = opts.projectName || env.UEFN_PROJECT_NAME || projectNameFromFile(projectFile);

  if (ifAlreadyOpen !== 'relaunch' && !opts.killOnly) {
    const verseUp = await ping(verseHost, versePort);
    if (verseUp) {
      const waitMs = Math.min(Math.max(timeoutSec, 15), 60) * 1000;
      const deadline = Date.now() + waitMs;
      let relayUp = relayPort === 0 ? true : await ping(relayHost, relayPort);
      while (!relayUp && Date.now() < deadline) {
        await sleep(opts.pollMs || 2000);
        relayUp = await ping(relayHost, relayPort);
      }
      if (relayUp) {
        const info = await getInfo();
        const liveName = info?.project_name || info?.world_name || '';
        if (sameProject(liveName, wantedName)) {
          const already = {
            ok: true,
            alreadyOpen: true,
            launched: false,
            project: wantedName,
            projectFile,
            verseWorkflow: true,
            relay: relayPort === 0 ? null : true,
            projectInfo: info || null,
            note: 'Requested island is already open and armed. Pass ifAlreadyOpen=relaunch to kill and reopen.',
          };
          if (shouldApplyEpicSettings(opts)) {
            already.epicEditorSettings = applyEpicSettingsForLaunch(opts, projectFile, { write: false });
            if (already.epicEditorSettings && already.epicEditorSettings.matched === false) {
              already.note += ' Epic MCP Editor Preferences do not match uefn-epic; relaunch to apply after kill (GConfig would overwrite a live write).';
            }
          }
          return already;
        }
      }
    }
  }

  if (platform !== 'win32' && !opts.allowNonWindows) {
    return {
      ok: false,
      alreadyOpen: false,
      error: 'launch_editor requires Windows (UnrealEditorFortnite + client/relaunch_editor.ps1).',
      project: wantedName,
      projectFile,
    };
  }

  if (!existsSync(scriptPath) && !(opts.io?.existsSync?.(scriptPath))) {
    return {
      ok: false,
      alreadyOpen: false,
      error: `relaunch script not found: ${scriptPath}`,
      project: wantedName,
      projectFile,
    };
  }

  let sessionId = opts.sessionId;
  if (sessionId == null && !opts.killOnly) {
    sessionId = readWindowsSessionId({
      spawnSyncFn: opts.spawnSync || spawnSync,
      env,
      platform,
    });
  }
  const useScheduledTask = Boolean(opts.useScheduledTask || sessionId === 0);

  const exe = opts.powershell || powershellExe(env, platform);
  let epicEditorSettings = null;
  if (shouldApplyEpicSettings(opts)) {
    // Report/belt-and-suspenders write. The load-bearing apply is
    // relaunch_editor.ps1 AFTER kill (GConfig). A live editor can flush
    // this INI on exit and undo a pre-kill write.
    epicEditorSettings = applyEpicSettingsForLaunch(opts, projectFile, { write: true });
  }

  const args = buildRelaunchArgs({
    scriptPath,
    projectPath: projectFile,
    timeoutSec,
    relayPort,
    versePort,
    editorExe: opts.editorExe,
    taskUser: opts.taskUser,
    noClearVerse: opts.noClearVerse,
    killOnly: opts.killOnly,
    useScheduledTask,
    epicMcpUrl: opts.epicUrl || opts.epicMcpUrl,
  });

  const nodeTimeoutMs = (timeoutSec + 30) * 1000;
  let spawned;
  try {
    spawned = await spawnCaptured(exe, args, { timeoutMs: nodeTimeoutMs, spawnFn });
  } catch (err) {
    return {
      ok: false,
      alreadyOpen: false,
      launched: false,
      error: err.message,
      project: wantedName,
      projectFile,
      command: [exe, ...args],
    };
  }

  let parsed = parseRelaunchResult(spawned);

  // Session 0 without the flag: the script refuses (exit 7). Retry once via schtasks /IT.
  if (parsed.session0Refused && !useScheduledTask && !opts.killOnly) {
    const retryArgs = buildRelaunchArgs({
      scriptPath,
      projectPath: projectFile,
      timeoutSec,
      relayPort,
      versePort,
      editorExe: opts.editorExe,
      taskUser: opts.taskUser,
      noClearVerse: opts.noClearVerse,
      killOnly: opts.killOnly,
      useScheduledTask: true,
      epicMcpUrl: opts.epicUrl || opts.epicMcpUrl,
    });
    try {
      spawned = await spawnCaptured(exe, retryArgs, { timeoutMs: nodeTimeoutMs, spawnFn });
      parsed = parseRelaunchResult(spawned);
      parsed.retriedWithScheduledTask = true;
    } catch (err) {
      return {
        ok: false,
        alreadyOpen: false,
        launched: false,
        error: err.message,
        project: wantedName,
        projectFile,
        retriedWithScheduledTask: true,
        command: [exe, ...retryArgs],
      };
    }
  }

  const result = {
    ok: parsed.ok,
    alreadyOpen: false,
    // Launch evidence is an observed editor PID, not the intent to relaunch.
    // A post-start probe failure can still be launched:true with ok:false.
    launched: !opts.killOnly && Number.isInteger(parsed.pid) && parsed.pid > 0,
    project: wantedName,
    projectFile,
    pid: parsed.pid,
    sessionId: parsed.sessionId,
    verseWorkflow: parsed.verseWorkflow,
    relay: relayPort === 0 ? null : parsed.relay,
    usedScheduledTask: useScheduledTask || Boolean(parsed.retriedWithScheduledTask),
    retriedWithScheduledTask: Boolean(parsed.retriedWithScheduledTask),
    exitCode: parsed.exitCode,
    log: parsed.log,
    command: [exe, ...args],
    epicEditorSettings,
  };
  if (!parsed.ok) {
    result.error = exitHint(parsed.exitCode, parsed.log);
  }
  return result;
}

export function exitHint(code, log = '') {
  switch (code) {
    case EXIT.PROJECT: return 'ProjectPath not found or not a unique .uefnproject.';
    case EXIT.EDITOR_EXE: return 'UnrealEditorFortnite exe not found. Pass editorExe or install Fortnite/UEFN.';
    case EXIT.EXITED: return 'Editor process exited during startup — check UnrealEditorFortnite.log.';
    case EXIT.VERSE_PORT: return ':1962 never came up — editor is not usable for compile_project.';
    case EXIT.RELAY: return 'Editor is up but :8765 never armed. Python automation will not work. Run client_status / doctor.';
    case EXIT.SESSION0: return 'Refused to launch into session 0 (rubber-stamp compiles). Logged-on console user required for -UseScheduledTask.';
    case EXIT.SCHTASKS: return 'schtasks launch produced no editor process — is the console user logged on at the desktop?';
    case EXIT.NO_CONSOLE_USER: return 'Could not determine the console user. Pass taskUser.';
    case EXIT.TERMINATE: return 'Target processes could not be safely terminated; editor launch was not attempted. Inspect the log and surviving PIDs.';
    default: return (log.split('\n').filter((l) => /FAIL|Error/i.test(l)).pop() || `relaunch_editor.ps1 exited ${code}`).trim();
  }
}

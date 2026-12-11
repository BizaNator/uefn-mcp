// CLIENT epic_update_state.
// Read-only wrapper around Get-EpicUpdateState.ps1. Stops no process and writes no file.
// Windows PowerShell 5.1 writes UTF-16LE to a pipe; decode that before returning text.

import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { resolveRepoRoot } from './client-update.js';

export const SCRIPT_REL = 'skills/uefn-epic-update-troubleshooting/scripts/Get-EpicUpdateState.ps1';
export const DEFAULT_TIMEOUT_MS = 90_000;
export const MAX_TAIL = 200_000;
export const MAX_OUTPUT_CHARS = 200_000;

const MUTATING_ARG = /^(?:-Command|-EncodedCommand|-c)$/i;

export function scriptPath(repoRoot) {
  return join(repoRoot, ...SCRIPT_REL.split('/'));
}

export function powershellExe(env = process.env, platform = process.platform) {
  if (env.UEFN_POWERSHELL) return env.UEFN_POWERSHELL;
  return platform === 'win32' ? 'powershell.exe' : 'pwsh';
}

/**
 * Environment for a Windows PowerShell child. A client started from a PowerShell 7
 * window inherits PowerShell 7's PSModulePath; Windows PowerShell then cannot load
 * Microsoft.PowerShell.Security, Get-AuthenticodeSignature returns nothing, and a
 * correctly signed installer reads as unsigned. Without the variable, Windows
 * PowerShell builds its own default module path.
 */
export function windowsPowerShellEnv(base = process.env, extra = {}) {
  const env = { ...base, ...extra };
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  return env;
}

export function decodePowerShellOutput(buf) {
  if (buf == null) return '';
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf));
  if (b.length === 0) return '';
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) {
    return b.subarray(2).toString('utf16le');
  }
  if (b.length >= 4 && b[1] === 0 && b[3] === 0) {
    return b.toString('utf16le');
  }
  return b.toString('utf8');
}

/**
 * Arguments for `powershell -File <script>`. Switches that would run other
 * code (-Command / -EncodedCommand) are rejected.
 */
export function buildEpicUpdateStateArgs({ scriptPath: file, userProfile, tail } = {}) {
  if (!file || typeof file !== 'string') {
    throw new Error('scriptPath is required');
  }
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-File', file,
  ];
  if (userProfile) args.push('-UserProfile', String(userProfile));
  if (tail != null) args.push('-Tail', String(tail));
  if (args.some((a) => MUTATING_ARG.test(a))) {
    throw new Error('epic_update_state only runs Get-EpicUpdateState.ps1');
  }
  return args;
}

function validateInput(userProfile, tail) {
  if (userProfile != null && userProfile !== '') {
    if (typeof userProfile !== 'string' || /[\r\n\0]/.test(userProfile)) {
      throw new Error('userProfile must be a single-line path');
    }
  }
  if (tail != null && (!Number.isInteger(tail) || tail < 1 || tail > MAX_TAIL)) {
    throw new Error(`tail must be an integer from 1 to ${MAX_TAIL}`);
  }
}

function baseResult(extra) {
  return {
    ok: false,
    readOnly: true,
    stopsProcesses: false,
    writesFiles: false,
    script: SCRIPT_REL,
    ...extra,
  };
}

/**
 * Run the snapshot. On a non-Windows process this returns a structured error
 * and does not spawn. `opts.spawn` / `opts.existsSync` / `opts.platform` are
 * for tests.
 */
export function runEpicUpdateState(opts = {}) {
  try {
    validateInput(opts.userProfile, opts.tail);
  } catch (err) {
    return Promise.reject(err);
  }
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  if (platform !== 'win32') {
    return Promise.resolve(baseResult({
      platform,
      error: `epic_update_state reads the Epic Games Launcher on Windows. This process is ${platform}.`,
    }));
  }
  const root = opts.repoRoot || resolveRepoRoot(join(dirname(fileURLToPath(import.meta.url)), '..'));
  const file = opts.scriptPath || scriptPath(root);
  const exists = opts.existsSync || existsSync;
  if (!exists(file)) {
    return Promise.resolve(baseResult({
      error: `snapshot script not found: ${file}`,
    }));
  }
  const spawnFn = opts.spawn || spawn;
  const args = buildEpicUpdateStateArgs({
    scriptPath: file,
    userProfile: opts.userProfile || undefined,
    tail: opts.tail,
  });
  const exe = powershellExe(env, platform);
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnFn(exe, args, { windowsHide: true });
    } catch (err) {
      reject(err);
      return;
    }
    if (!child || typeof child.on !== 'function' || !child.stdout || !child.stderr) {
      reject(new Error('spawn did not return a process'));
      return;
    }
    const out = [];
    const errChunks = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* process already gone */ }
      reject(new Error(`epic_update_state timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    child.stdout.on('data', (d) => out.push(Buffer.from(d)));
    child.stderr.on('data', (d) => errChunks.push(Buffer.from(d)));
    child.on('error', (e) => {
      finish(reject, new Error(
        `Cannot run epic_update_state via ${exe}: ${e.message}. Windows PowerShell is required on this machine.`
      ));
    });
    child.on('close', (code) => {
      const stdout = decodePowerShellOutput(Buffer.concat(out)).replace(/\r/g, '');
      const stderr = decodePowerShellOutput(Buffer.concat(errChunks)).replace(/\r/g, '').trim();
      let output = stdout.trimEnd();
      let truncated = false;
      if (output.length > MAX_OUTPUT_CHARS) {
        output = output.slice(0, MAX_OUTPUT_CHARS);
        truncated = true;
      }
      finish(resolve, {
        ok: code === 0,
        readOnly: true,
        stopsProcesses: false,
        writesFiles: false,
        script: SCRIPT_REL,
        exitCode: code,
        truncated,
        ...(stderr ? { stderr } : {}),
        output,
      });
    });
  });
}

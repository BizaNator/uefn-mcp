// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// VISL-454 — read-only local `p4` CLI wrappers. Submit / edit / add / delete
// stay human-gated. Playbook: get_skill('uefn-p4') via call_hosted_mcp.

import { spawn } from 'child_process';
import { destructiveP4Allowed, submitAllowed } from './autonomy-policy.js';

export const P4_COMMAND_NAMES = Object.freeze(['info', 'opened', 'where', 'sync-preview', 'status']);

export const P4_READONLY_COMMANDS = Object.freeze({
  info: { verb: 'info', extraFlags: [] },
  opened: { verb: 'opened', extraFlags: [] },
  where: { verb: 'where', extraFlags: [] },
  'sync-preview': { verb: 'sync', extraFlags: ['-n'] },
  status: { verb: 'status', extraFlags: [] },
});

const BLOCKED = new Set([
  'submit',
  'edit',
  'add',
  'delete',
  'revert',
  'integrate',
  'resolve',
  'move',
  'reopen',
  'lock',
  'unlock',
  'populate',
  'clean',
  'rec',
  'reconcile',
  'copy',
  'merge',
  'unshelve',
  'shelve',
  'obliterate',
]);

export function sanitizeP4Paths(paths) {
  if (paths == null) return [];
  const list = Array.isArray(paths) ? paths : [paths];
  const out = [];
  for (const raw of list) {
    const p = String(raw ?? '').trim();
    if (!p) continue;
    if (p.startsWith('-') || p === '--') {
      throw new Error(`p4 path must not look like a flag: ${p}`);
    }
    out.push(p);
  }
  return out;
}

const WORKFLOW = new Set(['submit', 'edit', 'add', 'sync']);
const DESTRUCTIVE_P4 = new Set(['delete', 'revert', 'obliterate']);

export function buildP4Argv(command, { paths, env = process.env } = {}) {
  const name = String(command || '').trim();
  if (WORKFLOW.has(name) && submitAllowed(env)) {
    const args = name === 'sync' ? ['sync'] : [name];
    args.push(...sanitizeP4Paths(paths));
    return args;
  }
  if (DESTRUCTIVE_P4.has(name) && !destructiveP4Allowed(env)) {
    throw new Error(
      `p4 ${name} stays confirm (UEFN_MCP_AUTONOMY_P4_DESTRUCTIVE). Do not delete .lore.backup.`
    );
  }
  if (BLOCKED.has(name) || name === 'sync') {
    throw new Error(
      `p4 ${name} is not allowed from this client. Read-only: ${P4_COMMAND_NAMES.join(', ')}. Submit stays human-gated.`
    );
  }
  const spec = P4_READONLY_COMMANDS[name];
  if (!spec) {
    throw new Error(
      `unsupported p4 command: ${name || '(empty)'}. Read-only: ${P4_COMMAND_NAMES.join(', ')}. Submit stays human-gated.`
    );
  }
  const args = [spec.verb, ...spec.extraFlags];
  args.push(...sanitizeP4Paths(paths));
  if (spec.verb === 'sync' && !args.includes('-n')) {
    throw new Error('p4 sync must always be preview (-n). Submit stays human-gated.');
  }
  return args;
}

export function p4Cwd(opts = {}, env = process.env) {
  const cwd = (opts.cwd || env.UEFN_PROJECT_PATH || '').trim();
  return cwd || undefined;
}

export function p4Exe(opts = {}, env = process.env) {
  return (opts.exe || env.UEFN_P4 || 'p4').trim() || 'p4';
}

/**
 * Run one allow-listed read-only p4 command.
 * @param {string} command  info | opened | where | sync-preview | status
 * @param {{ paths?: string[], cwd?: string, exe?: string, timeoutMs?: number }} [opts]
 * @param {{ spawn?: typeof spawn }} [deps]
 */
export function runP4(command, opts = {}, deps = {}) {
  const spawnFn = deps.spawn || spawn;
  const exe = p4Exe(opts);
  const argv = buildP4Argv(command, opts);
  const cwd = p4Cwd(opts);
  const timeoutMs = opts.timeoutMs || 30_000;

  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(exe, argv, {
        windowsHide: true,
        cwd,
      });
    } catch (err) {
      resolve({
        ok: false,
        command,
        argv: [exe, ...argv],
        cwd: cwd || null,
        error: `Cannot run p4 (${exe}): ${err.message}. Install Helix P4 CLI or set UEFN_P4.`,
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
    }, timeoutMs);

    child.stdout?.on('data', (d) => { stdout += d; });
    child.stderr?.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        command,
        argv: [exe, ...argv],
        cwd: cwd || null,
        error: `Cannot run p4 (${exe}): ${err.message}. Install Helix P4 CLI or set UEFN_P4.`,
      });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const timedOut = signal === 'SIGTERM' && !stderr && !stdout;
      resolve({
        ok: code === 0,
        command,
        argv: [exe, ...argv],
        cwd: cwd || null,
        exitCode: code,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        error: timedOut ? `p4 timed out after ${timeoutMs}ms` : undefined,
        note:
          command === 'sync-preview'
            ? 'Preview only (p4 sync -n). Did not transfer files. Workflow submit, edit, add, and sync are autonomous. p4 delete, obliterate, and revert stay confirm.'
            : 'Workflow submit, edit, add, and sync are autonomous. p4 delete, obliterate, and revert stay confirm. Do not delete .lore.backup.',
      });
    });
  });
}

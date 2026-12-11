// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { parseAutoUpdateFlag, DEFAULT_DEBOUNCE_MS } from './client-update.js';
import { powershellExe } from './epic-update-state.js';

export const SELF_UPDATE_TICK_MS = 15 * 60_000;
export const SELF_UPDATE_FIRST_MS = 2 * 60_000;
const runFile = promisify(execFile);
const publicRemote = 'https://github.com/BizaNator/uefn-mcp.git';
const canonicalRemote = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)BizaNator\/uefn-mcp(?:\.git)?$/i;

function dependencyGraph(json) {
  const lock = JSON.parse(json);
  delete lock.version;
  if (lock.packages?.['']) delete lock.packages[''].version;
  return JSON.stringify(lock);
}

async function prepareGit(root, run = runFile) {
  const git = async (...args) => (await run('git', args, {
    cwd: root, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' }, windowsHide: true, timeout: 60_000,
  })).stdout.trim();
  const eligible = async () => canonicalRemote.test(await git('remote', 'get-url', 'origin'))
    && await git('symbolic-ref', '--short', 'HEAD') === 'main'
    && await git('status', '--porcelain', '--untracked-files=no') === '';
  if (!await eligible()) return null;
  const previous = await git('rev-parse', 'HEAD');
  await git('fetch', publicRemote, 'refs/heads/main:refs/remotes/origin/main');
  const candidate = await git('rev-parse', 'origin/main');
  if (candidate === previous) return null;
  if (await git('merge-base', previous, candidate) !== previous) return null;
  const sameDependencies = async () => dependencyGraph(await git('show', `${candidate}:package-lock.json`))
    === dependencyGraph(await readFile(join(root, 'package-lock.json'), 'utf8'));
  if (!await sameDependencies() || !existsSync(join(root, 'node_modules'))) return null;

  let applying = false;
  const exchange = await mkdtemp(join(tmpdir(), 'uefn-presence-update-'));
  return {
    exchange,
    async apply() {
      if (!await eligible() || await git('rev-parse', 'HEAD') !== previous || !await sameDependencies()) {
        throw new Error('update_checkout_changed');
      }
      // Merge the exact checked revision. The checkout and dependency configuration stay in place.
      applying = true;
      await git('merge', '--ff-only', candidate);
    },
    async commit() { await writeFile(join(exchange, 'activate'), '', { flag: 'wx' }); },
    async abort() {
      if (applying) {
        const head = await git('rev-parse', 'HEAD');
        if (head !== previous) {
          if (head !== candidate || !await eligible()) throw new Error('update_recovery_required');
          await git('reset', '--keep', previous);
        }
      }
      await this.finish();
    },
    async finish() { await rm(exchange, { recursive: true, force: true }); },
  };
}

async function prepareArchive(root, { env, nodeSpawn = spawn }) {
  const installer = join(root, 'install.ps1');
  // An old bundled installer must fail before doing anything with an unfamiliar mode.
  if (!(await readFile(installer, 'utf8')).includes('[string]$PresenceUpdateExchange')) return null;
  const current = (await readFile(join(root, 'VERSION'), 'utf8')).trim();
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  if (!/^v\d+\.\d+\.\d+$/.test(current) || current !== 'v' + manifest.version) return null;
  const exchange = await mkdtemp(join(tmpdir(), 'uefn-presence-update-'));
  let child;
  let done;
  let exited;
  const mark = name => writeFile(join(exchange, name), '', { flag: 'wx' });
  const marker = async (name, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (existsSync(join(exchange, name))) return true;
      if (exited !== undefined) return false;
      await wait(100);
    }
    throw new Error('update_timed_out');
  };
  const cleanup = () => rm(exchange, { recursive: true, force: true });
  const abort = async () => {
    try { await mark('abort'); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    await done;
    if (existsSync(join(exchange, 'recovery-required'))) throw new Error('update_recovery_required');
    await cleanup();
  };
  try {
    child = nodeSpawn(powershellExe(env, 'win32'), [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', installer,
      '-PresenceUpdateExchange', exchange,
    ], { cwd: root, env, windowsHide: true, stdio: 'ignore' });
    // A process that failed to spawn can be cleaned like any other failed prepare.
    done = new Promise(resolve => {
      child.once('error', () => { exited = -1; resolve(exited); });
      child.once('exit', code => { exited = code ?? -1; resolve(exited); });
    });
    if (!await marker('candidate', 180_000)) {
      await cleanup();
      if (exited !== 0) throw new Error('update_prepare_failed');
      return null;
    }
    return {
      exchange,
      async apply() {
        await mark('apply');
        if (!await marker('published', 45_000)) throw new Error('update_publish_failed');
      },
      async commit() {
        await mark('commit');
        if (await done !== 0) throw new Error('update_publish_failed');
      },
      abort,
      finish: cleanup,
    };
  } catch (error) {
    if (done) await abort();
    else await cleanup();
    throw error;
  }
}

function residentUpdateEnabled(env) {
  return env.UEFN_MACHINE_PRESENCE !== '0' && env.UEFN_MACHINE_TRAY !== 'app'
    && parseAutoUpdateFlag(env.UEFN_MCP_AUTO_UPDATE);
}

export function preparePresenceUpdate(root, { env = process.env, platform = process.platform, run, nodeSpawn } = {}) {
  if (platform !== 'win32' || !residentUpdateEnabled(env)) return null;
  if (existsSync(join(root, '.git'))) return prepareGit(root, run);
  if (existsSync(join(root, 'VERSION'))) return prepareArchive(root, { env, nodeSpawn });
  return null;
}

export function createPresenceSelfUpdate({ check, park, recheck = () => true, resume, restart, log = () => {},
  env = process.env, clock = Date.now, debounceMs = Number(env.UEFN_MCP_UPDATE_CHECK_MS) || DEFAULT_DEBOUNCE_MS }) {
  let busy = false;
  let nextCheck = 0;
  return async function tick() {
    if (!residentUpdateEnabled(env)) return { state: 'disabled' };
    if (busy) return { state: 'busy' };
    if (clock() < nextCheck) return { state: 'debounced' };
    busy = true;
    let transaction;
    let parked = false;
    try {
      // Freeze admission before touching a checkout or releasing the lock.
      parked = await park();
      if (!parked) return { state: 'waiting_idle' };
      nextCheck = clock() + debounceMs;
      transaction = await check();
      if (!transaction) return { state: 'current' };
      if (!await recheck()) {
        await transaction.abort();
        return { state: 'waiting_idle' };
      }
      await transaction.apply();
      await restart(transaction);
      parked = false;
      return { state: 'restarting' };
    } catch {
      try { await transaction?.abort(); }
      catch { parked = false; log('update=recovery_required'); return { state: 'recovery_required' }; }
      log('update=failed');
      return { state: 'failed' };
    } finally {
      if (parked) resume();
      busy = false;
    }
  };
}

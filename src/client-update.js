// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// VISL-444 — keep the Windows client checkout on origin/main.
//
// Hosted workers (uefnmcp.com) already auto-deploy from VerseIsland. This
// package only updates when someone pulls the git checkout. Prefer
// `git fetch origin` + fast-forward. Do NOT use `gh repo sync .` or
// `gh repo sync <filesystem-path>` — gh's destination is owner/repo, and
// BizaNator/uefn-mcp is not a fork (no parent to sync from).
//
// Default: auto ff-pull when safe (VISL-458). Opt out with
// UEFN_MCP_AUTO_UPDATE=0 / false / off / no. Never writes debounce
// state into the git work tree.

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

export const DEFAULT_BRANCH = 'main';
export const DEFAULT_REMOTE = 'origin';
export const DEFAULT_REPO_SLUG = 'BizaNator/uefn-mcp';
export const AUTO_UPDATE_ENV = 'UEFN_MCP_AUTO_UPDATE';
export const DAILY_UPDATE_TASK = 'UEFN-MCP-Update';
export const DEFAULT_DEBOUNCE_MS = 6 * 60 * 60 * 1000;

export const GH_SYNC_DOT_INVALID =
  'gh repo sync . is invalid (destination must be owner/repo). This repo is not a fork, so gh repo sync without --source also fails. Prefer: git fetch origin && git merge --ff-only origin/main';

/** Site one-liner: fresh download of install.ps1, then -UpdateOnly. Preferred ritual. */
export const SITE_UPDATE_ONLY =
  'iex "& { $(irm https://uefnmcp.com/install.ps1) } -UpdateOnly"';

export const UPDATE_COMMANDS = {
  preferred: SITE_UPDATE_ONLY,
  site: SITE_UPDATE_ONLY,
  npm: 'npm run update',
  ps1: 'powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -UpdateOnly',
};

/** Short line agents should read aloud when update.stale is true. */
export function staleAgentAction() {
  return (
    `Auto-update did not fast-forward. Continue other work. Recovery command, then reconnect/reload the MCP session: ${SITE_UPDATE_ONLY} ` +
    'Do not invent a different update path. Do not recommend gh repo sync .'
  );
}

let lastBootStatus = null;

/** Unset / empty defaults to ON. Explicit opt-out: 0 / false / off / no. */
export function parseAutoUpdateFlag(value) {
  const raw = arguments.length > 0 ? value : process.env[AUTO_UPDATE_ENV];
  if (raw == null || String(raw).trim() === '') return true;
  const v = String(raw).trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'off' || v === 'no');
}

export function resolveRepoRoot(start) {
  const fallback = join(dirname(fileURLToPath(import.meta.url)), '..');
  let dir = resolve(start || fallback);
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'index.js')) && existsSync(join(dir, 'package.json'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(start || fallback);
}

export function isGitCheckout(dir) {
  return existsSync(join(dir, '.git'));
}

/** State file lives next to the checkout, never inside the git work tree. */
export function defaultUpdateStatePath(env = process.env, platform = process.platform) {
  if (env.UEFN_MCP_UPDATE_STATE && String(env.UEFN_MCP_UPDATE_STATE).trim()) {
    return env.UEFN_MCP_UPDATE_STATE;
  }
  if (env.LOCALAPPDATA) {
    return join(env.LOCALAPPDATA, 'uefn-mcp-state', 'update-check.json');
  }
  if (env.XDG_STATE_HOME) {
    return join(env.XDG_STATE_HOME, 'uefn-mcp', 'update-check.json');
  }
  if (platform === 'win32') {
    return join(homedir(), 'AppData', 'Local', 'uefn-mcp-state', 'update-check.json');
  }
  return join(homedir(), '.local', 'state', 'uefn-mcp', 'update-check.json');
}

export function shouldFetch(cache, now = Date.now(), debounceMs = DEFAULT_DEBOUNCE_MS) {
  if (!cache || !cache.checkedAt) return true;
  const age = now - Number(cache.checkedAt);
  return !Number.isFinite(age) || age >= debounceMs;
}

export function readUpdateCache(path) {
  if (!path || !existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function writeUpdateCache(path, data) {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

export function getLastBootStatus() {
  return lastBootStatus;
}

export function setLastBootStatus(status) {
  lastBootStatus = status;
}

function defaultRunner(bin, args, opts = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env || {}) };
  try {
    const r = spawnSync(bin, args, {
      cwd: opts.cwd,
      encoding: 'utf8',
      env,
      timeout: opts.timeout ?? 60_000,
    });
    return {
      ok: r.status === 0,
      status: r.status ?? 1,
      stdout: (r.stdout || '').trim(),
      stderr: (r.stderr || r.error?.message || '').trim(),
    };
  } catch (err) {
    return { ok: false, status: 1, stdout: '', stderr: err.message };
  }
}

export function createGitRunner(run = defaultRunner) {
  return (args, cwd, extra = {}) => run('git', args, { cwd, ...extra });
}

function shortSha(full) {
  if (!full) return null;
  return full.length > 12 ? full.slice(0, 12) : full;
}

function parseAheadBehind(text) {
  const m = String(text || '').trim().match(/^(\d+)\s+(\d+)$/);
  if (!m) return { ahead: null, behind: null };
  return { ahead: Number(m[1]), behind: Number(m[2]) };
}

export function isSafeToFastForward(info) {
  if (!info || !info.git) return false;
  if (info.detached || info.dirtyTracked) return false;
  if (info.ahead !== 0) return false;
  if (!(info.behind > 0)) return false;
  if (!info.origin) return false;
  const wanted = info.wantedBranch || DEFAULT_BRANCH;
  return info.branch === wanted;
}

export function inspectCheckout(dir, opts = {}) {
  const repoRoot = resolveRepoRoot(dir);
  const remote = opts.remote || DEFAULT_REMOTE;
  const branch = opts.branch || DEFAULT_BRANCH;
  const run = opts.run || defaultRunner;
  const git = createGitRunner(run);
  const upstream = `${remote}/${branch}`;

  const base = {
    ok: true,
    repoRoot,
    git: isGitCheckout(repoRoot),
    remote,
    wantedBranch: branch,
    upstream,
    branch: null,
    detached: false,
    head: null,
    headFull: null,
    origin: null,
    originFull: null,
    ahead: null,
    behind: null,
    dirtyTracked: false,
    fetched: false,
    fetchError: null,
    safeToFastForward: false,
    note: null,
    syncHint: GH_SYNC_DOT_INVALID,
  };

  if (!base.git) {
    base.ok = false;
    base.note = 'Checkout has no .git (unpacked copy). Re-run irm https://uefnmcp.com/install.ps1 | iex to replace it.';
    return base;
  }

  const head = git(['rev-parse', 'HEAD'], repoRoot);
  if (head.ok) {
    base.headFull = head.stdout;
    base.head = shortSha(head.stdout);
  }

  const abb = git(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot);
  if (abb.ok) {
    base.branch = abb.stdout;
    base.detached = abb.stdout === 'HEAD';
  }

  const dirty = git(['status', '--porcelain=v1', '--untracked-files=no'], repoRoot);
  base.dirtyTracked = dirty.ok && dirty.stdout.length > 0;
  if (!head.ok || !abb.ok || !dirty.ok) {
    base.ok = false;
    base.fetchError = 'Could not inspect HEAD, branch, or tracked changes; checkout was not updated.';
    base.note = base.fetchError;
    return base;
  }

  if (opts.fetch) {
    const fetched = fetchOrigin(repoRoot, { run, remote, branch, slug: opts.slug || DEFAULT_REPO_SLUG });
    base.fetched = fetched.ok;
    base.fetchError = fetched.ok ? null : (fetched.error || 'fetch failed');
  }

  const origin = git(['rev-parse', upstream], repoRoot);
  if (origin.ok) {
    base.originFull = origin.stdout;
    base.origin = shortSha(origin.stdout);
    const counts = git(['rev-list', '--left-right', '--count', `HEAD...${upstream}`], repoRoot);
    if (counts.ok) {
      const parsed = parseAheadBehind(counts.stdout);
      base.ahead = parsed.ahead;
      base.behind = parsed.behind;
    }
  } else if (!base.fetchError) {
    base.fetchError = `no ${upstream} ref (fetch to compare)`;
  }

  base.safeToFastForward = isSafeToFastForward(base);
  base.note = statusNote(base);
  return base;
}

export function fetchOrigin(dir, opts = {}) {
  const run = opts.run || defaultRunner;
  const git = createGitRunner(run);
  const remote = opts.remote || DEFAULT_REMOTE;
  const branch = opts.branch || DEFAULT_BRANCH;
  const refspec = `refs/heads/${branch}:refs/remotes/${remote}/${branch}`;
  const first = git(['fetch', remote, refspec], dir);
  if (first.ok) return { ok: true, method: 'git' };

  // VISL-491: a GitHub token cannot authenticate an SSH URL. Retry over HTTPS without
  // changing the configured remote or syncing a branch before safety checks.
  const url = git(['remote', 'get-url', remote], dir);
  const github = url.ok && url.stdout.match(
    /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i,
  );
  const token = github ? (opts.ghToken != null ? opts.ghToken : readGhAuthToken(run)) : null;
  let fallback = null;
  if (token) {
    fallback = git(['fetch', `https://github.com/${github[1]}.git`, refspec], dir, {
      env: {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'http.extraHeader',
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: bearer ${token}`,
      },
    });
    if (fallback.ok) return { ok: true, method: 'git+gh-token' };
  }

  let error = String(fallback?.stderr || first.stderr || 'git fetch failed');
  if (token) error = error.split(token).join('[redacted]');
  return {
    ok: false,
    method: null,
    error,
  };
}

function readGhAuthToken(run) {
  const r = run('gh', ['auth', 'token']);
  if (!r.ok || !r.stdout) return null;
  const token = r.stdout.split(/\r?\n/)[0].trim();
  return token || null;
}

export function lockfileChangedBetween(dir, oldSha, newSha, opts = {}) {
  if (!oldSha || !newSha || oldSha === newSha) return false;
  const git = createGitRunner(opts.run || defaultRunner);
  const diff = git(['diff', '--name-only', oldSha, newSha, '--', 'package-lock.json', 'package.json'], dir);
  if (!diff.ok) return true;
  return diff.stdout.length > 0;
}

export function applyUpdate(dir, opts = {}) {
  const repoRoot = resolveRepoRoot(dir);
  const run = opts.run || defaultRunner;
  const git = createGitRunner(run);
  const branch = opts.branch || DEFAULT_BRANCH;
  const remote = opts.remote || DEFAULT_REMOTE;
  const inspect = opts.inspect || inspectCheckout(repoRoot, {
    fetch: opts.fetch !== false,
    run,
    branch,
    remote,
    slug: opts.slug,
  });
  const oldSha = inspect.headFull || inspect.head;
  const result = {
    ok: false,
    dryRun: Boolean(opts.dryRun),
    applied: false,
    oldSha: inspect.head,
    oldShaFull: inspect.headFull,
    newSha: inspect.head,
    newShaFull: inspect.headFull,
    npmInstalled: false,
    lockfileChanged: false,
    inspect,
    error: null,
    restartHint: null,
    note: inspect.note,
  };

  if (!inspect.git) {
    result.error = inspect.note;
    return result;
  }
  if (inspect.fetchError) {
    result.error = inspect.fetchError;
    result.note = inspect.fetchError;
    return result;
  }
  if (inspect.detached || inspect.branch !== branch || inspect.dirtyTracked || inspect.ahead > 0) {
    result.error = inspect.detached
      ? 'Checkout is detached; leaving HEAD and files unchanged.'
      : inspect.branch !== branch
        ? `Checkout is on ${inspect.branch}; update requires ${branch}. Leaving HEAD and files unchanged.`
        : inspect.dirtyTracked
          ? 'Working tree has tracked changes; leaving the checkout as-is.'
          : 'Checkout has local commits; refusing a non-ff update.';
    result.note = result.error;
    return result;
  }
  if (!inspect.head || !inspect.origin || inspect.ahead == null || inspect.behind == null) {
    result.error = `Could not compare HEAD to ${remote}/${branch}; leaving the checkout as-is.`;
    result.note = result.error;
    return result;
  }
  if (inspect.behind === 0) {
    result.ok = true;
    result.note = inspect.note || `Already on ${remote}/${branch} (${inspect.head}).`;
    return result;
  }

  if (opts.dryRun) {
    result.ok = true;
    result.note = `Dry run: would fast-forward ${inspect.head} -> ${inspect.origin} (${inspect.behind} commit(s)).`;
    return result;
  }

  const merge = git(['merge', '--ff-only', `${remote}/${branch}`], repoRoot);
  if (!merge.ok) {
    result.error = merge.stderr || 'git merge --ff-only failed';
    result.note = result.error;
    return result;
  }

  const head = git(['rev-parse', 'HEAD'], repoRoot);
  result.newShaFull = head.ok ? head.stdout : inspect.originFull;
  result.newSha = shortSha(result.newShaFull);
  result.applied = result.newShaFull && result.newShaFull !== oldSha;
  result.lockfileChanged = lockfileChangedBetween(repoRoot, oldSha, result.newShaFull, { run });
  result.ok = true;
  result.restartHint = result.applied
    ? 'Checkout fast-forwarded. Restart the MCP client (reload window / reconnect uefn-mcp) to load the new code.'
    : null;
  result.note = result.applied
    ? `Updated ${result.oldSha} -> ${result.newSha}.`
    : inspect.note;

  const needNpm = result.lockfileChanged || !existsSync(join(repoRoot, 'node_modules'));
  if (needNpm && !opts.skipNpm && opts.npm !== false) {
    // npm reads the shipped lockfile without writing to the checkout.
    const npmArgs = ['install', '--no-save', '--package-lock=true'];
    const npmOptions = { cwd: repoRoot, timeout: 300_000 };
    const npm = process.platform === 'win32'
      ? run('cmd.exe', ['/d', '/c', 'npm.cmd', ...npmArgs], npmOptions)
      : run('npm', npmArgs, npmOptions);
    result.npmInstalled = npm.ok;
    if (!npm.ok) {
      result.note = `${result.note} npm install failed: ${npm.stderr || npm.stdout || npm.status}`;
    }
  }

  return result;
}

export function toPublicStatus(info, extra = {}) {
  const applied = Boolean(extra.applied);
  const rawBehind = info?.behind;
  const behind = applied ? 0 : rawBehind;
  const stale = behind > 0;
  return {
    git: Boolean(info?.git),
    repoRoot: info?.repoRoot || null,
    branch: info?.branch || null,
    head: extra.head || info?.head || null,
    origin: info?.origin || null,
    ahead: applied ? 0 : (info?.ahead ?? null),
    behind: behind ?? null,
    stale,
    dirtyTracked: Boolean(info?.dirtyTracked),
    detached: Boolean(info?.detached),
    safeToFastForward: Boolean(info?.safeToFastForward),
    fetched: Boolean(info?.fetched),
    fetchError: info?.fetchError || null,
    autoUpdate: extra.autoUpdate ?? parseAutoUpdateFlag(),
    applied,
    npmInstalled: Boolean(extra.npmInstalled),
    restartHint: extra.restartHint || null,
    note: extra.note || info?.note || null,
    howToUpdate: stale ? UPDATE_COMMANDS : null,
    agentAction: stale ? staleAgentAction() : null,
    syncHint: GH_SYNC_DOT_INVALID,
  };
}

function statusNote(info) {
  if (!info.git) return info.note;
  if (info.fetchError && info.behind == null) {
    return `Could not compare to ${info.upstream}: ${info.fetchError}`;
  }
  if (info.behind > 0) {
    const extra = info.dirtyTracked
      ? ' Tracked local changes -- resolve those before updating.'
      : info.ahead > 0
        ? ' Local commits would diverge -- not fast-forwardable.'
        : '';
    return `Checkout is ${info.behind} commit(s) behind ${info.upstream} (${info.head} vs ${info.origin}). Preferred: ${UPDATE_COMMANDS.preferred}  Alternates: ${UPDATE_COMMANDS.npm}  or  ${UPDATE_COMMANDS.ps1}.${extra}`;
  }
  if (info.ahead > 0) {
    return `Checkout is ${info.ahead} commit(s) ahead of ${info.upstream}.`;
  }
  if (info.head) {
    return `Checkout matches ${info.upstream} (${info.head}).`;
  }
  return 'Checkout SHA unknown.';
}

export function getUpdateStatus(opts = {}) {
  const repoRoot = resolveRepoRoot(opts.repoRoot);
  const env = opts.env || process.env;
  const last = getLastBootStatus();
  const cheap = inspectCheckout(repoRoot, {
    fetch: Boolean(opts.fetch),
    run: opts.run,
    branch: opts.branch,
    remote: opts.remote,
  });
  const status = toPublicStatus(cheap, {
    autoUpdate: parseAutoUpdateFlag(env[AUTO_UPDATE_ENV]),
    applied: last?.applied,
    npmInstalled: last?.npmInstalled,
    restartHint: last?.restartHint,
    note: cheap.note,
  });
  status.lastCheckAt = last?.checkedAt || null;
  if (last?.fetched && cheap.behind == null && last.behind != null) {
    status.origin = last.origin || status.origin;
    status.note = last.note || status.note;
    if (last.applied) {
      status.applied = true;
      status.behind = 0;
      status.stale = false;
      status.howToUpdate = null;
      status.agentAction = null;
      status.restartHint = last.restartHint || status.restartHint;
    } else {
      status.behind = last.behind;
      status.stale = last.behind > 0;
      if (status.stale) {
        status.howToUpdate = last.howToUpdate || UPDATE_COMMANDS;
        status.agentAction = last.agentAction || staleAgentAction();
      }
    }
  }
  return status;
}

function logUpdate(msg, log) {
  if (typeof log === 'function') {
    try { log(msg); } catch { /* ignore test logger errors */ }
    return;
  }
  try {
    process.stderr.write(`[uefn-mcp update] ${msg}\n`);
  } catch {
    // stdio MCP: never write this to stdout
  }
}

export async function runBootUpdateCheck(opts = {}) {
  const env = opts.env || process.env;
  const now = opts.now ?? Date.now();
  const debounceMs = Number(env.UEFN_MCP_UPDATE_CHECK_MS) || DEFAULT_DEBOUNCE_MS;
  const repoRoot = resolveRepoRoot(opts.repoRoot);
  const statePath = opts.statePath || defaultUpdateStatePath(env);
  const cache = opts.cache !== undefined ? opts.cache : readUpdateCache(statePath);
  const auto = parseAutoUpdateFlag(env[AUTO_UPDATE_ENV]);
  const fetchDue = opts.fetch != null ? Boolean(opts.fetch) : shouldFetch(cache, now, debounceMs);

  const inspect = inspectCheckout(repoRoot, {
    fetch: fetchDue,
    run: opts.run,
    branch: opts.branch,
    remote: opts.remote,
    slug: opts.slug,
  });

  let applied = null;
  if (auto && isSafeToFastForward(inspect) && !opts.notifyOnly) {
    applied = applyUpdate(repoRoot, {
      inspect,
      run: opts.run,
      skipNpm: opts.skipNpm,
      npm: opts.npm,
    });
    if (applied.applied) {
      logUpdate(`${applied.oldSha} -> ${applied.newSha}. ${applied.restartHint}`, opts.log);
    } else if (applied.error) {
      logUpdate(`auto-update skipped: ${applied.error}. Preferred: ${SITE_UPDATE_ONLY}`, opts.log);
    }
  } else if (inspect.behind > 0) {
    logUpdate(inspect.note, opts.log);
  }

  const status = toPublicStatus(inspect, {
    autoUpdate: auto,
    applied: Boolean(applied?.applied),
    npmInstalled: Boolean(applied?.npmInstalled),
    restartHint: applied?.restartHint || null,
    note: applied?.note || inspect.note,
    head: applied?.applied ? applied.newSha : undefined,
  });
  status.checkedAt = now;
  status.fetched = inspect.fetched;
  writeUpdateCache(statePath, status);
  setLastBootStatus(status);
  return status;
}

export function parseUpdateArgs(argv) {
  const out = {
    dryRun: false,
    json: false,
    fetch: true,
    dir: '',
    branch: DEFAULT_BRANCH,
    skipNpm: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--dry-run' || a === '-n') out.dryRun = true;
    else if (a === '--json') out.json = true;
    else if (a === '--no-fetch') out.fetch = false;
    else if (a === '--fetch') out.fetch = true;
    else if (a === '--skip-npm') out.skipNpm = true;
    else if ((a === '--dir' || a === '--repo') && next) { out.dir = next; i++; }
    else if (a === '--branch' && next) { out.branch = next; i++; }
  }
  return out;
}

export function runUpdateCli(argv = process.argv.slice(2), opts = {}) {
  const args = parseUpdateArgs(argv);
  const dir = args.dir || opts.repoRoot || resolveRepoRoot();
  const result = applyUpdate(dir, {
    dryRun: args.dryRun,
    fetch: args.fetch,
    branch: args.branch,
    skipNpm: args.skipNpm,
    run: opts.run,
    npm: opts.npm,
  });
  const payload = {
    ok: result.ok,
    dryRun: result.dryRun,
    applied: result.applied,
    oldSha: result.oldSha,
    newSha: result.newSha,
    npmInstalled: result.npmInstalled,
    lockfileChanged: result.lockfileChanged,
    restartHint: result.restartHint,
    note: result.note,
    error: result.error,
    inspect: toPublicStatus(result.inspect, {
      applied: result.applied,
      npmInstalled: result.npmInstalled,
      restartHint: result.restartHint,
      note: result.note,
    }),
    syncHint: GH_SYNC_DOT_INVALID,
  };
  return { args, result, payload };
}

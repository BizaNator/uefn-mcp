// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Node wrapper around client/local_digest_db.py — the local SQLite digest
// index (VISL-277). Exact lookup against the live UEFN install. No Vectorize,
// no hosted KB, no packed DB.
//
// The Python CLI prints one JSON object. We spawn it so the parser lives in
// one place (the same contract as a sibling uefn_diff.py).

import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { homedir } from 'os';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { deriveProjectName } from './log-identity.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PY = join(HERE, '..', 'client', 'local_digest_db.py');

function pythonExe() {
  return process.env.UEFN_DIGEST_PYTHON
    || process.env.UEFN_CU_PYTHON
    || process.env.ICON_PYTHON
    || (process.platform === 'win32' ? 'python' : 'python3');
}

/** Directory that holds state.json plus versions/ after a verified manifest swap. */
export function defaultDigestCacheDir(env = process.env, platform = process.platform) {
  if (env.UEFN_DIGEST_CACHE && String(env.UEFN_DIGEST_CACHE).trim()) {
    return String(env.UEFN_DIGEST_CACHE).trim();
  }
  if (env.LOCALAPPDATA) return join(env.LOCALAPPDATA, 'uefn-mcp', 'digests');
  if (platform === 'win32') return join(homedir(), 'AppData', 'Local', 'uefn-mcp', 'digests');
  return join(homedir(), '.local', 'share', 'uefn-mcp', 'digests');
}

function resolveDigestCacheArg(opts) {
  if (opts.digestCache === '' || opts.digestCache === false) return '';
  if (opts.digestCache) return String(opts.digestCache);
  const dir = defaultDigestCacheDir();
  return existsSync(join(dir, 'state.json')) ? dir : '';
}

function extraArgs(opts = {}) {
  const args = [];
  if (opts.db) args.push('--db', opts.db);
  if (opts.project) args.push('--project', opts.project);
  if (opts.digestDir) args.push('--digest-dir', opts.digestDir);
  if (opts.verseProjectDir) args.push('--verse-project-dir', opts.verseProjectDir);
  const cache = resolveDigestCacheArg(opts);
  if (cache) args.push('--platform-cache', cache);
  if (opts.noSettle) args.push('--no-settle');
  return args;
}

export function digestProjectName() {
  const named = (process.env.UEFN_PROJECT_NAME || process.env.UEFN_PROJECT || '').trim();
  if (named) return named;
  return deriveProjectName() || '';
}

/**
 * Run a local_digest_db.py command and parse JSON stdout.
 * @param {string[]} cmd  e.g. ['search', 'button_device', '--limit', '10']
 */
export function runDigestDb(cmd, opts = {}) {
  const exe = pythonExe();
  const args = [PY, ...extraArgs(opts), ...cmd];
  const timeoutMs = opts.timeoutMs || 30_000;
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`digest-db timed out after ${timeoutMs}ms (${cmd[0]})`));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(
        `Cannot run digest-db via ${exe}: ${err.message}. ` +
        `Set UEFN_DIGEST_PYTHON to a Python 3 interpreter.`
      ));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`digest-db exited ${code}: ${(stderr || stdout).trim()}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (e) {
        reject(new Error(`digest-db returned non-JSON: ${stdout.slice(0, 400)}`));
      }
    });
  });
}

export function indexDigests(opts = {}) {
  return runDigestDb(['index'], {
    ...opts,
    project: opts.project || digestProjectName(),
    timeoutMs: opts.timeoutMs || 120_000,
  });
}

/** In-flight coalesce. content_hash inside the Python indexer is the real no-op. */
let reindexInflight = null;

/**
 * Explicit rebuild of digest.sqlite from the live *.digest.verse files.
 * Same path as the Python `index` command (BuiltIn-preferring).
 */
export function reindexDigests(opts = {}) {
  if (reindexInflight) return reindexInflight;
  reindexInflight = indexDigests(opts).finally(() => {
    reindexInflight = null;
  });
  return reindexInflight;
}

/**
 * Post-compile hook. Never throws — compile_project / watch_build stay green
 * even if Python or the digest files are missing.
 */
export async function reindexDigestsAfterCompile(opts = {}) {
  try {
    return await reindexDigests(opts);
  } catch (err) {
    return {
      ok: false,
      error: err.message,
      assets_refresh: {
        rewritten_by_verse_compile: false,
        note:
          'Assets.digest.verse is not rewritten by a Verse-only compile. ' +
          'Local reindex failed; search tools still lazy-index on next read.',
      },
    };
  }
}

export function searchDigest(query, { digest, limit, ...opts } = {}) {
  const cmd = ['search', query];
  if (digest) cmd.push('--digest', digest);
  if (limit) cmd.push('--limit', String(limit));
  return runDigestDb(cmd, opts);
}

export function getSymbol(name, { digest, ...opts } = {}) {
  const cmd = ['get', name];
  if (digest) cmd.push('--digest', digest);
  return runDigestDb(cmd, opts);
}

export function listMembers(classOrModule, opts = {}) {
  return runDigestDb(['members', classOrModule], opts);
}

export function listModules({ digest, ...opts } = {}) {
  const cmd = ['modules'];
  if (digest) cmd.push('--digest', digest);
  return runDigestDb(cmd, opts);
}

export function validateSymbol(name, opts = {}) {
  return runDigestDb(['validate', name], opts);
}

export function listDevices(opts = {}) {
  return runDigestDb(['devices'], opts);
}

/** Read-only SQL against the same local digest SQLite. No embeddings. */
export function sqlDigest(query, { limit, ...opts } = {}) {
  const cmd = ['sql', query];
  if (limit) cmd.push('--limit', String(limit));
  return runDigestDb(cmd, opts);
}

export function discoverDigests(opts = {}) {
  return runDigestDb(['discover'], opts);
}

export function mcpJson(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export async function digestTool(fn) {
  try {
    const result = await fn();
    const failed = result && result.ok === false;
    return mcpJson(result, !!failed);
  } catch (err) {
    return mcpJson({ error: err.message, hint: 'Local digest search needs Python 3 and UEFN digest files. Set UEFN_DIGEST_DIR / UEFN_PROJECT_NAME.' }, true);
  }
}

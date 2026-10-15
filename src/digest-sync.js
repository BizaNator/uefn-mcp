// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Keep the local Fortnite / Verse / UnrealEngine digests on the published
// manifest (GET /digest/latest). Startup is never blocked. A failed download,
// hash, or reindex leaves the previous digest in place. Assets.digest.verse
// stays on this machine — it is per project and is not part of the manifest.

import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { defaultDigestCacheDir, discoverDigests, reindexDigests } from './digest-db.js';
import {
  PLATFORM_FILES,
  SHA256_RE,
  VERSION_RE,
  compareRelease,
  releaseFromLabel,
} from './digest-release.js';
import { hostedMcpConfigured, resolveHostedMcpUrl } from './hosted-mcp-client.js';

export const DIGEST_SYNC_ENV = 'UEFN_DIGEST_SYNC';
export const DEFAULT_SYNC_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_MAX_BYTES = 80 * 1024 * 1024;

const inflight = new Map();

export function parseDigestSyncFlag(value) {
  const raw = arguments.length > 0 ? value : process.env[DIGEST_SYNC_ENV];
  if (raw == null || String(raw).trim() === '') return true;
  const v = String(raw).trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'off' || v === 'no');
}

export function manifestUrlFromEnv(env = process.env) {
  const explicit = env.UEFN_DIGEST_MANIFEST_URL;
  if (explicit != null && String(explicit).trim() === '') return null;
  if (explicit && String(explicit).trim()) return String(explicit).trim();
  const hosted = resolveHostedMcpUrl(env.HOSTED_MCP_URL);
  if (!hostedMcpConfigured(hosted)) return null;
  try {
    return new URL('/digest/latest', new URL(hosted).origin).toString();
  } catch {
    return null;
  }
}

export function allowedDownloadUrl(fileUrl, manifestUrl) {
  let file;
  let manifest;
  try {
    file = new URL(fileUrl);
    manifest = new URL(manifestUrl);
  } catch {
    return false;
  }
  if (file.username || file.password) return false;
  if (file.protocol !== 'https:' && file.protocol !== 'http:') return false;
  if (manifest.protocol === 'https:' && file.protocol !== 'https:') return false;
  if (file.protocol === 'http:' && manifest.protocol !== 'http:') return false;
  return true;
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function emptySnapshot() {
  return {
    version: null,
    published_at: null,
    appliedAt: null,
    files: {},
  };
}

export function readState(cacheDir) {
  if (!cacheDir) return null;
  const path = join(cacheDir, 'state.json');
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !VERSION_RE.test(parsed.version || '')) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function readCheck(cacheDir) {
  if (!cacheDir) return null;
  const path = join(cacheDir, 'check.json');
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function healthCheck(input = {}) {
  const phase = input.phase || 'absent';
  const version = input.version || null;
  const remoteVersion = input.remoteVersion || null;
  let stale = null;
  if (version && remoteVersion && VERSION_RE.test(version) && VERSION_RE.test(remoteVersion)) {
    stale = compareRelease(version, remoteVersion) < 0;
  }
  const keptPrevious = phase === 'offline' || phase === 'kept-previous';
  const ok = phase !== 'kept-previous';
  return {
    ok,
    enabled: input.enabled !== false,
    phase,
    version,
    remoteVersion,
    stale,
    offline: phase === 'offline',
    keptPrevious,
    lastError: input.lastError || null,
    lastCheckAt: input.lastCheckAt || null,
    published_at: input.published_at || null,
  };
}

export function getSnapshot(input = {}) {
  const files = {};
  const src = input.files || {};
  for (const name of PLATFORM_FILES) {
    const meta = src[name];
    if (!meta || !meta.sha256) continue;
    files[name] = {
      sha256: meta.sha256,
      size: Number(meta.size),
    };
  }
  return {
    version: input.version || null,
    published_at: input.published_at || null,
    appliedAt: input.appliedAt || null,
    files,
  };
}

export function readDigestSyncReport(opts = {}) {
  const env = opts.env || process.env;
  const enabled = opts.enabled != null ? opts.enabled : parseDigestSyncFlag(env[DIGEST_SYNC_ENV]);
  const cacheDir = opts.cacheDir || defaultDigestCacheDir(env, opts.platform);
  const state = readState(cacheDir);
  const check = readCheck(cacheDir);
  if (!enabled) {
    return {
      health_check: healthCheck({
        enabled: false,
        phase: 'disabled',
        version: state?.version || null,
        published_at: state?.published_at || null,
        lastCheckAt: check?.lastCheckAt || null,
      }),
      get_snapshot: getSnapshot(state || emptySnapshot()),
    };
  }
  const phase = check?.lastResult || (state?.version ? 'current' : 'absent');
  return {
    health_check: healthCheck({
      enabled: true,
      phase,
      version: state?.version || null,
      remoteVersion: check?.remoteVersion || null,
      published_at: state?.published_at || check?.remotePublishedAt || null,
      lastError: check?.lastError || null,
      lastCheckAt: check?.lastCheckAt || null,
    }),
    get_snapshot: getSnapshot(state || emptySnapshot()),
  };
}

async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(tmp, path);
}

async function writeCheck(cacheDir, fields) {
  const prev = readCheck(cacheDir) || {};
  await writeJsonAtomic(join(cacheDir, 'check.json'), {
    ...prev,
    ...fields,
    lastCheckAt: fields.lastCheckAt || new Date().toISOString(),
  });
}

function filesSha(files) {
  const out = {};
  for (const name of PLATFORM_FILES) {
    const meta = files && files[name];
    if (meta && meta.sha256) out[name] = String(meta.sha256).toLowerCase();
  }
  return out;
}

export function planSync({ appliedVersion, editorVersion, remoteVersion, appliedFiles, editorFiles, remoteFiles }) {
  if (!remoteVersion || !VERSION_RE.test(remoteVersion)) return 'keep';
  let local = null;
  for (const v of [appliedVersion, editorVersion]) {
    if (!v || !VERSION_RE.test(v)) continue;
    if (!local || compareRelease(v, local) > 0) local = v;
  }
  if (!local) return 'download';
  const cmp = compareRelease(local, remoteVersion);
  if (cmp > 0) return 'keep-newer-local';
  if (cmp < 0) return 'download';
  const remoteSha = filesSha(remoteFiles);
  const appliedIsLocal = appliedVersion && compareRelease(appliedVersion, local) === 0;
  const localSha = appliedIsLocal ? filesSha(appliedFiles) : filesSha(editorFiles);
  const haveLocalSha = PLATFORM_FILES.every((name) => localSha[name]);
  if (!haveLocalSha) return 'current';
  const mismatch = PLATFORM_FILES.some((name) => localSha[name] !== remoteSha[name]);
  return mismatch ? 'download' : 'current';
}

function validateManifest(body, manifestUrl) {
  if (!body || typeof body !== 'object') throw new Error('manifest is not an object');
  if (!VERSION_RE.test(body.version || '')) throw new Error('manifest version is not Release-XX.YY-CL-N');
  if (!body.files || typeof body.files !== 'object') throw new Error('manifest has no files');
  const files = {};
  for (const name of PLATFORM_FILES) {
    const meta = body.files[name];
    if (!meta) throw new Error(`manifest missing ${name}`);
    const sha256hex = String(meta.sha256 || '').toLowerCase();
    if (!SHA256_RE.test(sha256hex)) throw new Error(`manifest sha256 invalid for ${name}`);
    const size = Number(meta.size);
    if (!Number.isFinite(size) || size < 0) throw new Error(`manifest size invalid for ${name}`);
    const url = meta.url ? String(meta.url) : '';
    if (!url || !allowedDownloadUrl(url, manifestUrl)) throw new Error(`manifest download URL rejected for ${name}`);
    files[name] = { sha256: sha256hex, size, url };
  }
  return {
    version: body.version,
    published_at: body.published_at || null,
    files,
  };
}

async function fetchResponse(fetchImpl, url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { redirect: 'manual', signal: ctrl.signal });
    if (res.status >= 300 && res.status < 400) {
      throw Object.assign(new Error(`redirect refused for ${url}`), { code: 'redirect' });
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, ok: res.ok, buf };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBuf(fetchImpl, url, timeoutMs, maxBytes) {
  const res = await fetchResponse(fetchImpl, url, timeoutMs);
  if (!res.ok) {
    throw Object.assign(new Error(`download ${res.status} for ${url}`), { code: 'http', status: res.status });
  }
  if (res.buf.length > maxBytes) {
    throw Object.assign(new Error(`download exceeds ${maxBytes} bytes`), { code: 'too_large' });
  }
  return res.buf;
}

function isOfflineError(err) {
  if (!err) return false;
  const name = err.name || '';
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  const msg = String(err.message || err);
  return /ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ECONNRESET|ETIMEDOUT|network|fetch failed|aborted/i.test(msg);
}

async function hashFile(path) {
  const buf = await readFile(path);
  return { sha256: sha256(buf), size: buf.length };
}

export async function probeEditorDigests(opts = {}) {
  const found = await discoverDigests({
    digestCache: '',
    digestDir: opts.digestDir,
    project: opts.project,
    verseProjectDir: opts.verseProjectDir,
    timeoutMs: opts.timeoutMs || DEFAULT_TIMEOUT_MS,
  });
  const platform = found && found.platform ? found.platform : {};
  let version = null;
  const files = {};
  for (const stem of ['Fortnite', 'Verse', 'UnrealEngine']) {
    const path = platform[stem];
    if (!path) continue;
    let head = '';
    try {
      const fh = await readFile(path);
      head = fh.subarray(0, 8192).toString('utf8');
      const hashed = { sha256: sha256(fh), size: fh.length };
      files[`${stem}.digest.verse`] = hashed;
    } catch {
      continue;
    }
    const rel = releaseFromLabel(head);
    if (rel && (!version || compareRelease(rel, version) > 0)) version = rel;
  }
  return { version, files };
}

function stateDir(state) {
  const files = state && state.files;
  if (!files) return null;
  for (const name of PLATFORM_FILES) {
    const path = files[name] && files[name].path;
    if (path) return dirname(path);
  }
  return null;
}

async function downloadBundle(remote, cacheDir, fetchImpl, timeoutMs, maxBytes, liveDir) {
  const stamp = sha256(Buffer.from(PLATFORM_FILES.map((name) => remote.files[name].sha256).join('\n'))).slice(0, 16);
  const dir = join(cacheDir, 'versions', `${remote.version}-${stamp}`);
  await mkdir(dir, { recursive: true });
  const written = {};
  try {
    for (const name of PLATFORM_FILES) {
      const meta = remote.files[name];
      if (meta.size > maxBytes) throw new Error(`${name} size ${meta.size} exceeds ${maxBytes}`);
      const buf = await fetchBuf(fetchImpl, meta.url, timeoutMs, maxBytes);
      if (buf.length !== meta.size) {
        throw new Error(`${name} size ${buf.length} != manifest ${meta.size}`);
      }
      const got = sha256(buf);
      if (got !== meta.sha256) throw new Error(`${name} sha256 mismatch`);
      const part = join(dir, `${name}.partial`);
      const dest = join(dir, name);
      await writeFile(part, buf);
      await rename(part, dest);
      written[name] = { sha256: got, size: buf.length, path: dest };
    }
  } catch (err) {
    if (dir !== liveDir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
  return { dir, files: written };
}

async function defaultInspect(opts, cacheDir) {
  const state = readState(cacheDir);
  let editorVersion = null;
  let editorFiles = null;
  if (opts.probeEditor !== false) {
    try {
      const probed = await (opts.probeEditorDigests || probeEditorDigests)(opts);
      editorVersion = probed && probed.version ? probed.version : null;
      editorFiles = probed && probed.files ? probed.files : null;
    } catch {
      editorVersion = null;
      editorFiles = null;
    }
  }
  return { state, editorVersion, editorFiles };
}

async function doSync(opts) {
  const env = opts.env || process.env;
  const enabled = opts.enabled != null ? opts.enabled : parseDigestSyncFlag(env[DIGEST_SYNC_ENV]);
  const cacheDir = opts.cacheDir || defaultDigestCacheDir(env, opts.platform);
  if (!enabled) {
    return readDigestSyncReport({ env, cacheDir, enabled: false, platform: opts.platform });
  }
  const url = opts.manifestUrl || manifestUrlFromEnv(env);
  const now = new Date().toISOString();
  if (!url) {
    await writeCheck(cacheDir, { lastResult: 'disabled', lastError: null, remoteVersion: null, lastCheckAt: now });
    return readDigestSyncReport({ env, cacheDir, platform: opts.platform });
  }
  const fetchImpl = opts.fetch || globalThis.fetch;
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes || DEFAULT_MAX_BYTES;
  const previous = readState(cacheDir);
  let remote;
  try {
    const res = await fetchResponse(fetchImpl, url, timeoutMs);
    if (res.buf.length > maxBytes) throw new Error('manifest exceeds size cap');
    let parsed = null;
    try {
      parsed = JSON.parse(res.buf.toString('utf8'));
    } catch {
      if (!res.ok) {
        throw Object.assign(new Error(`manifest ${res.status}`), { code: 'http', status: res.status });
      }
      throw new Error('manifest was not JSON');
    }
    if (!res.ok || (parsed && parsed.ok === false)) {
      const code = parsed && parsed.error && parsed.error.code ? parsed.error.code : `http_${res.status}`;
      if (code === 'no_manifest' || res.status === 404) {
        await writeCheck(cacheDir, {
          lastResult: previous?.version ? 'current' : 'absent',
          lastError: null,
          remoteVersion: null,
          lastCheckAt: now,
        });
        return readDigestSyncReport({ env, cacheDir, platform: opts.platform });
      }
      const message = parsed && parsed.error && parsed.error.message ? parsed.error.message : `manifest ${res.status}`;
      throw new Error(message);
    }
    remote = validateManifest(parsed, url);
  } catch (err) {
    const offline = isOfflineError(err);
    await writeCheck(cacheDir, {
      lastResult: offline ? 'offline' : 'kept-previous',
      lastError: err.message,
      remoteVersion: null,
      lastCheckAt: now,
    });
    return readDigestSyncReport({ env, cacheDir, platform: opts.platform });
  }

  const inspected = opts.inspectLocal
    ? await opts.inspectLocal({ cacheDir, previous })
    : await defaultInspect(opts, cacheDir);
  const state = inspected.state || previous;
  const action = planSync({
    appliedVersion: state?.version || null,
    editorVersion: inspected.editorVersion || null,
    remoteVersion: remote.version,
    appliedFiles: state?.files || null,
    editorFiles: inspected.editorFiles || null,
    remoteFiles: remote.files,
  });
  if (action !== 'download') {
    await writeCheck(cacheDir, {
      lastResult: action === 'keep-newer-local' ? 'keep-newer-local' : 'current',
      lastError: null,
      remoteVersion: remote.version,
      remotePublishedAt: remote.published_at,
      lastCheckAt: now,
    });
    return readDigestSyncReport({ env, cacheDir, platform: opts.platform });
  }

  let bundle;
  try {
    bundle = await downloadBundle(remote, cacheDir, fetchImpl, timeoutMs, maxBytes, stateDir(previous));
  } catch (err) {
    await writeCheck(cacheDir, {
      lastResult: 'kept-previous',
      lastError: err.message,
      remoteVersion: remote.version,
      remotePublishedAt: remote.published_at,
      lastCheckAt: now,
    });
    return readDigestSyncReport({ env, cacheDir, platform: opts.platform });
  }

  const reindex = opts.reindex || reindexDigests;
  try {
    const indexed = await reindex({
      digestDir: bundle.dir,
      digestCache: '',
      noSettle: true,
      project: opts.project || '',
      verseProjectDir: opts.verseProjectDir,
      db: opts.db,
      timeoutMs: opts.indexTimeoutMs || 120_000,
    });
    const platform = indexed && indexed.index && indexed.index.platform ? indexed.index.platform : {};
    for (const stem of ['Fortnite', 'Verse', 'UnrealEngine']) {
      if (!platform[stem] || platform[stem].ok === false) {
        throw new Error(`reindex did not accept ${stem}`);
      }
    }
  } catch (err) {
    if (bundle && bundle.dir && bundle.dir !== stateDir(previous)) {
      await rm(bundle.dir, { recursive: true, force: true }).catch(() => {});
    }
    await writeCheck(cacheDir, {
      lastResult: 'kept-previous',
      lastError: err.message,
      remoteVersion: remote.version,
      remotePublishedAt: remote.published_at,
      lastCheckAt: now,
    });
    return readDigestSyncReport({ env, cacheDir, platform: opts.platform });
  }

  const appliedAt = new Date().toISOString();
  await writeJsonAtomic(join(cacheDir, 'state.json'), {
    active: true,
    version: remote.version,
    published_at: remote.published_at,
    appliedAt,
    files: bundle.files,
  });
  await writeCheck(cacheDir, {
    lastResult: 'updated',
    lastError: null,
    remoteVersion: remote.version,
    remotePublishedAt: remote.published_at,
    lastCheckAt: appliedAt,
  });
  if (previous && previous.files) {
    const oldDirs = new Set();
    for (const name of PLATFORM_FILES) {
      const p = previous.files[name] && previous.files[name].path;
      if (p) oldDirs.add(dirname(p));
    }
    for (const dir of oldDirs) {
      if (dir && dir !== bundle.dir && dir.startsWith(join(cacheDir, 'versions'))) {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
  return readDigestSyncReport({ env, cacheDir, platform: opts.platform });
}

export function runDigestSync(opts = {}) {
  const cacheDir = opts.cacheDir || defaultDigestCacheDir(opts.env || process.env, opts.platform);
  const key = String(cacheDir);
  if (inflight.has(key)) return inflight.get(key);
  const pending = doSync({ ...opts, cacheDir }).finally(() => inflight.delete(key));
  inflight.set(key, pending);
  return pending;
}

export function startDigestSync(opts = {}) {
  const env = opts.env || process.env;
  if (!parseDigestSyncFlag(env[DIGEST_SYNC_ENV])) return { started: false, reason: 'disabled' };
  const interval = Math.max(60_000, Number(opts.intervalMs || env.UEFN_DIGEST_SYNC_MS || DEFAULT_SYNC_MS));
  const run = () => {
    runDigestSync(opts).then((report) => {
      const health = report && report.health_check;
      if (!health) return;
      if (health.phase === 'current' || health.phase === 'disabled' || health.phase === 'absent') return;
      const version = health.version || health.remoteVersion || '';
      const err = health.lastError ? ` ${health.lastError}` : '';
      try {
        process.stderr.write(`[uefn-mcp digest] ${health.phase} ${version}${err}\n`);
      } catch { /* ignore */ }
    }).catch((err) => {
      try { process.stderr.write(`[uefn-mcp digest] ${err.message}\n`); } catch { /* ignore */ }
    });
  };
  const kick = setTimeout(run, 0);
  const timer = setInterval(run, interval);
  if (kick.unref) kick.unref();
  if (timer.unref) timer.unref();
  return { started: true, intervalMs: interval };
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// extract_pak_icons — CLIENT tool. Reads Fortnite pak icons on the machine
// that has the game install, then uploads PNGs through the same outbound
// hosted sign-in as share_screenshot. No R2 credentials and no inbound port.
//
// Request shape matches the hosted contract (validatePakExtractRequest /
// pakResultKey): class device|character|item|prop, optional limit 1–500,
// optional prefix ≤180 with no "..", optional dry_run. Object keys are
// pak-extract/<class>/<slug>.png in the verseisland-media bucket. The hosted
// worker does not register this tool.
//
// The CUE4Parse extractor is external. Point UEFNMCP_PAK_EXTRACTOR at
// extract_assets.cmd, AssetExtractor.exe, AssetExtractor.dll, or a directory
// that contains one of those. A relative value resolves against
// UEFNMCP_FORTNITE_ROOT (or the install inferred from UEFN_EDITOR_EXE).
// Pak files default to <Fortnite>/FortniteGame/Content/Paks
// (UEFNMCP_PAK_DIR overrides). UEFNMCP_PAK_AES, when set, is inherited by the
// child process and is never placed on the command line or in errors.

import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, readFileSync, statSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, posix, relative, resolve, win32 } from 'path';
import { resolveHostedAccessToken, resolveHostedMcpUrl, hostedMcpConfigured } from './hosted-mcp-client.js';

export const PAK_EXTRACT_CLASSES = Object.freeze(['device', 'character', 'item', 'prop']);
export const PAK_EXTRACT_BUCKET = 'verseisland-media';
export const PAK_EXTRACT_API_PATH = '/mcp-api/pak-extract';
export const PAK_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const PAK_LIMIT_MIN = 1;
export const PAK_LIMIT_MAX = 500;
export const PAK_PREFIX_MAX = 180;
export const PAK_EXTRACT_DEFAULT_LIMIT = 100;
export const MAX_PAK_PNG_BYTES = 10 * 1024 * 1024;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EXTRACTOR_NAMES = Object.freeze([
  'extract_assets.cmd',
  'extract_assets.bat',
  'AssetExtractor.exe',
  'AssetExtractor.dll',
  'AssetExtractor',
]);
const DEFAULT_TIMEOUT_MS = 600_000;
const UPLOAD_TIMEOUT_MS = 60_000;

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

/** R2 object key. Null when class or slug would not match the contract. */
export function pakResultKey(cls, slug) {
  if (!PAK_EXTRACT_CLASSES.includes(cls)) return null;
  if (typeof slug !== 'string' || !PAK_SLUG_RE.test(slug)) return null;
  return `pak-extract/${cls}/${slug}.png`;
}

/** Leaf asset or file name → contract slug, or null when it cannot. */
export function slugFromAssetPath(assetPath) {
  const norm = String(assetPath || '').replace(/\\/g, '/');
  const base = norm.split('/').pop() || '';
  const stem = base.replace(/\.(uasset|uexp|ubulk|png|tga|dds)$/i, '');
  let slug = stem.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (slug.length > 81) slug = slug.slice(0, 81).replace(/-+$/g, '');
  return PAK_SLUG_RE.test(slug) ? slug : null;
}

export function validatePakExtractRequest(input) {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) {
    return fail('bad_request', 'request must be an object');
  }
  const cls = input.class;
  if (cls == null || cls === '') {
    return fail('bad_class', `class is required (${PAK_EXTRACT_CLASSES.join(', ')})`);
  }
  if (typeof cls !== 'string' || !PAK_EXTRACT_CLASSES.includes(cls)) {
    return fail('bad_class', `class must be one of ${PAK_EXTRACT_CLASSES.join(', ')}`);
  }
  let limit;
  if (input.limit != null) {
    if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit < PAK_LIMIT_MIN || input.limit > PAK_LIMIT_MAX) {
      return fail('bad_limit', `limit must be an integer from ${PAK_LIMIT_MIN} to ${PAK_LIMIT_MAX}`);
    }
    limit = input.limit;
  }
  let prefix;
  if (input.prefix != null && input.prefix !== '') {
    if (typeof input.prefix !== 'string') return fail('bad_prefix', 'prefix must be a string');
    if (input.prefix.length > PAK_PREFIX_MAX) {
      return fail('bad_prefix', `prefix must be at most ${PAK_PREFIX_MAX} characters`);
    }
    if (input.prefix.includes('..')) return fail('bad_prefix', 'prefix must not contain ..');
    const trimmed = input.prefix.trim();
    if (trimmed) prefix = trimmed;
  }
  let dry_run = false;
  if (input.dry_run != null) {
    if (typeof input.dry_run !== 'boolean') return fail('bad_dry_run', 'dry_run must be a boolean');
    dry_run = input.dry_run;
  }
  return { ok: true, value: { class: cls, limit, prefix, dry_run } };
}

export function fortniteRootFromEditorExe(exe) {
  if (!exe || typeof exe !== 'string') return null;
  return dirname(dirname(dirname(dirname(exe))));
}

function fileState(path, io) {
  const exists = io.existsSync || existsSync;
  const stat = io.statSync || statSync;
  if (!path || !exists(path)) return null;
  try {
    const st = stat(path);
    return st.isDirectory() ? 'dir' : 'file';
  } catch {
    return null;
  }
}

function extractorInDir(dir, io) {
  for (const name of EXTRACTOR_NAMES) {
    const candidate = join(dir, name);
    if (fileState(candidate, io) === 'file') return candidate;
  }
  return null;
}

/**
 * Locate the extractor executable.
 * @returns {{ exe?: string, error?: string }}
 */
export function resolvePakExtractor(env = process.env, io = {}) {
  const explicit = env.UEFNMCP_PAK_EXTRACTOR;
  const root = env.UEFNMCP_FORTNITE_ROOT || fortniteRootFromEditorExe(env.UEFN_EDITOR_EXE);
  const tryPath = (p) => {
    const kind = fileState(p, io);
    if (kind === 'file') return p;
    if (kind === 'dir') return extractorInDir(p, io);
    return null;
  };
  if (explicit) {
    const direct = tryPath(explicit);
    if (direct) return { exe: direct };
    if (root && !win32.isAbsolute(explicit) && !posix.isAbsolute(explicit)) {
      const fromRoot = tryPath(join(root, explicit));
      if (fromRoot) return { exe: fromRoot };
    }
    return { error: `UEFNMCP_PAK_EXTRACTOR not found: ${explicit}` };
  }
  if (env.UEFNMCP_PAK_EXTRACTOR_ROOT) {
    const found = extractorInDir(env.UEFNMCP_PAK_EXTRACTOR_ROOT, io);
    if (found) return { exe: found };
    return { error: `UEFNMCP_PAK_EXTRACTOR_ROOT has no extract_assets.cmd or AssetExtractor: ${env.UEFNMCP_PAK_EXTRACTOR_ROOT}` };
  }
  return {
    error: 'Set UEFNMCP_PAK_EXTRACTOR to the CUE4Parse extractor (extract_assets.cmd or AssetExtractor).',
  };
}

/**
 * Pak directory. An explicit UEFNMCP_PAK_DIR that is missing is an error.
 * Discovery may return dir: null when the install is not on this machine.
 */
export function resolvePakDir(env = process.env, io = {}) {
  const exists = io.existsSync || existsSync;
  if (env.UEFNMCP_PAK_DIR) {
    if (!exists(env.UEFNMCP_PAK_DIR)) {
      return { error: `UEFNMCP_PAK_DIR is not a directory: ${env.UEFNMCP_PAK_DIR}` };
    }
    return { dir: env.UEFNMCP_PAK_DIR };
  }
  const roots = [];
  if (env.UEFNMCP_FORTNITE_ROOT) roots.push(env.UEFNMCP_FORTNITE_ROOT);
  const fromExe = fortniteRootFromEditorExe(env.UEFN_EDITOR_EXE);
  if (fromExe) roots.push(fromExe);
  if (process.platform === 'win32') roots.push('C:\\Program Files\\Epic Games\\Fortnite');
  for (const install of roots) {
    const dir = join(install, 'FortniteGame', 'Content', 'Paks');
    if (exists(dir)) return { dir };
  }
  return { dir: null };
}

export function extractorLaunch(exePath, env = process.env) {
  const lower = String(exePath).toLowerCase();
  if (lower.endsWith('.dll')) {
    return { command: env.UEFNMCP_DOTNET || 'dotnet', prefix: [exePath] };
  }
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return { command: env.UEFNMCP_NODE || process.execPath, prefix: [exePath] };
  }
  if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
    return { command: env.ComSpec || 'cmd.exe', prefix: ['/d', '/s', '/c', exePath] };
  }
  return { command: exePath, prefix: [] };
}

export function buildExtractorArgs({ cls, limit, prefix, pakDir, outDir, dryRun }) {
  const args = ['--class', cls, '--limit', String(limit)];
  if (prefix) args.push('--prefix', prefix);
  if (pakDir) args.push('--paks', pakDir);
  if (dryRun) args.push('--dry-run');
  else args.push('--out', outDir);
  return args;
}

function redact(text, env) {
  let out = String(text || '');
  const secret = env && env.UEFNMCP_PAK_AES;
  if (secret && String(secret).length >= 4) out = out.split(String(secret)).join('[redacted]');
  return out.trim().slice(0, 500);
}

function parseExtractorStdout(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!raw) return { error: 'extractor returned an empty manifest' };
  try {
    return { data: JSON.parse(raw) };
  } catch { /* last JSON line */ }
  const lines = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{') && !lines[i].startsWith('[')) continue;
    try {
      return { data: JSON.parse(lines[i]) };
    } catch { /* keep scanning */ }
  }
  return { error: 'extractor manifest was not JSON' };
}

function normalizeEntries(data, dryRun) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const list = dryRun ? (data.paths || data.icons) : (data.icons || data.paths);
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    if (typeof item === 'string') out.push({ path: item, file: null });
    else if (item && typeof item === 'object' && typeof item.path === 'string') {
      out.push({ path: item.path, file: typeof item.file === 'string' ? item.file : null });
    }
  }
  return out;
}

export function pathMatchesPrefix(assetPath, prefix) {
  if (!prefix) return true;
  const pathNorm = String(assetPath || '').replace(/\\/g, '/');
  const pre = String(prefix).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!pre) return true;
  const lowerPath = pathNorm.toLowerCase();
  const lowerPre = pre.toLowerCase();
  if (lowerPath.startsWith(lowerPre) || lowerPath.startsWith(`/${lowerPre}`)) return true;
  if (lowerPath.includes(`/${lowerPre}`)) return true;
  const leaf = lowerPath.split('/').pop() || '';
  return leaf.startsWith(lowerPre);
}

function hasDotDot(value) {
  return String(value || '').includes('..');
}

function safeRelativeFile(file) {
  if (!file || typeof file !== 'string') return null;
  if (hasDotDot(file) || file.includes('\0')) return null;
  if (win32.isAbsolute(file) || posix.isAbsolute(file)) return null;
  return file.replace(/\\/g, '/');
}

function insideDir(root, abs) {
  const rel = relative(root, abs);
  return rel === '' || (!rel.startsWith('..') && !win32.isAbsolute(rel) && !posix.isAbsolute(rel));
}

export function runPakExtractor(spec, env = process.env, io = {}) {
  const located = resolvePakExtractor(env, io);
  if (!located.exe) return fail('extractor_missing', located.error);
  const launch = extractorLaunch(located.exe, env);
  let outDir = null;
  if (!spec.dryRun) {
    const mkdtemp = io.mkdtempSync || mkdtempSync;
    outDir = mkdtemp(join(tmpdir(), 'uefn-mcp-pak-'));
  }
  const args = [
    ...launch.prefix,
    ...buildExtractorArgs({
      cls: spec.class,
      limit: spec.limit,
      prefix: spec.prefix,
      pakDir: spec.pakDir || undefined,
      outDir,
      dryRun: spec.dryRun,
    }),
  ];
  const timeoutMs = Number(env.UEFNMCP_PAK_EXTRACT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const spawn = io.spawnSync || spawnSync;
  let result;
  try {
    result = spawn(launch.command, args, {
      encoding: 'utf8',
      windowsHide: true,
      shell: false,
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, ...env },
    });
  } catch (err) {
    if (outDir) { try { (io.rmSync || rmSync)(outDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    return fail('extractor_failed', redact(err?.message || 'extractor failed to start', env));
  }
  if (result.error || result.status !== 0) {
    const detail = redact(`${result.stderr || ''}\n${result.error?.message || ''}`, env);
    if (outDir) { try { (io.rmSync || rmSync)(outDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    const code = result.error?.code === 'ETIMEDOUT' ? 'extractor_timeout' : 'extractor_failed';
    return fail(code, detail || `extractor exit ${result.status}`);
  }
  const parsed = parseExtractorStdout(result.stdout);
  if (parsed.error) {
    if (outDir) { try { (io.rmSync || rmSync)(outDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    return fail('bad_manifest', parsed.error);
  }
  const entries = normalizeEntries(parsed.data, spec.dryRun);
  if (!entries) {
    if (outDir) { try { (io.rmSync || rmSync)(outDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    return fail('bad_manifest', 'extractor manifest needs a paths or icons array');
  }
  return { ok: true, entries, outDir };
}

function readPng(outDir, entry, slug, io) {
  const read = io.readFileSync || readFileSync;
  const stat = io.statSync || statSync;
  const names = [];
  const rel = safeRelativeFile(entry.file);
  if (entry.file && !rel) return { error: 'bad_path', message: 'extractor file path is not a relative path under the output directory' };
  if (rel) names.push(rel);
  const leaf = String(entry.path || '').replace(/\\/g, '/').split('/').pop() || '';
  if (/\.png$/i.test(leaf)) names.push(leaf);
  names.push(`${slug}.png`);
  const seen = new Set();
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    const abs = resolve(outDir, name);
    if (!insideDir(outDir, abs)) return { error: 'bad_path', message: 'extractor file escaped the output directory' };
    let st;
    try { st = stat(abs); } catch { continue; }
    if (!st.isFile()) continue;
    if (st.size > MAX_PAK_PNG_BYTES) {
      return { error: 'too_large', message: `png is ${st.size} bytes; limit is ${MAX_PAK_PNG_BYTES}` };
    }
    let buf;
    try { buf = read(abs); } catch (err) {
      return { error: 'read_failed', message: err?.message || 'cannot read png' };
    }
    if (!Buffer.isBuffer(buf) || buf.length < 8 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
      return { error: 'bad_png', message: 'extractor output is not a PNG' };
    }
    if (buf.length > MAX_PAK_PNG_BYTES) {
      return { error: 'too_large', message: `png is ${buf.length} bytes; limit is ${MAX_PAK_PNG_BYTES}` };
    }
    return { buf };
  }
  return { error: 'missing_file', message: 'extractor did not write a png for this path' };
}

export function pakExtractUploadUrl(hostedUrl, cls, slug) {
  const key = pakResultKey(cls, slug);
  if (!key) return null;
  const resolved = resolveHostedMcpUrl(hostedUrl);
  if (!hostedMcpConfigured(resolved)) return null;
  let origin;
  try {
    origin = new URL(resolved).origin;
  } catch {
    return null;
  }
  if (!origin || origin === 'null') return null;
  return `${origin}${PAK_EXTRACT_API_PATH}/${cls}/${slug}`;
}

async function uploadPakPng({ cls, slug, bytes, token, url, fetchImpl, timeoutMs }) {
  const key = pakResultKey(cls, slug);
  const endpoint = pakExtractUploadUrl(url, cls, slug);
  if (!endpoint || !key) return fail('bad_key', 'refusing to upload a key that fails pakResultKey');
  const impl = fetchImpl || globalThis.fetch;
  if (typeof impl !== 'function') return fail('network', 'fetch is not available in this runtime');
  const ac = new AbortController();
  const ms = Number.isFinite(timeoutMs) ? timeoutMs : UPLOAD_TIMEOUT_MS;
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const res = await impl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'image/png',
      },
      body: bytes,
      signal: ac.signal,
      redirect: 'manual',
    });
    const text = await res.text();
    let body = null;
    if (text && text.trim()) {
      try { body = JSON.parse(text); } catch { body = null; }
    }
    if (res.status === 409) return { ok: true, skipped: true, reason: 'exists', key };
    if (res.status < 200 || res.status >= 300) {
      const message = body?.error?.message || body?.error || `upload failed (${res.status})`;
      return fail('upload_failed', String(message).slice(0, 300));
    }
    const bodyKey = body && typeof body.key === 'string' ? body.key : key;
    if (bodyKey !== key) return fail('bad_key', `hosted key does not match ${key}`);
    return { ok: true, key };
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || /abort/i.test(err.message || ''));
    return fail(aborted ? 'timeout' : 'network', aborted ? `upload timed out after ${ms}ms` : (err?.message || 'upload failed'));
  } finally {
    clearTimeout(timer);
  }
}

function selectEntries(entries, { prefix, limit }) {
  const uploadedPlan = [];
  const skipped = [];
  const seen = new Set();
  for (const entry of entries) {
    if (uploadedPlan.length >= limit) break;
    const assetPath = entry?.path == null ? '' : String(entry.path);
    if (!assetPath || hasDotDot(assetPath) || assetPath.includes('\0')) {
      skipped.push({ path: assetPath, reason: 'bad_path' });
      continue;
    }
    if (!pathMatchesPrefix(assetPath, prefix)) continue;
    const slug = slugFromAssetPath(assetPath);
    if (!slug) {
      skipped.push({ path: assetPath, reason: 'bad_slug' });
      continue;
    }
    if (seen.has(slug)) {
      skipped.push({ path: assetPath, slug, reason: 'duplicate_slug' });
      continue;
    }
    seen.add(slug);
    uploadedPlan.push({ path: assetPath, slug, file: entry.file || null });
  }
  return { uploadedPlan, skipped };
}

export async function extractPakIcons(input, deps = {}) {
  const validated = validatePakExtractRequest(input);
  if (!validated.ok) return validated;
  const env = deps.env || process.env;
  const limit = validated.value.limit ?? PAK_EXTRACT_DEFAULT_LIMIT;
  const spec = { ...validated.value, limit };
  const pak = resolvePakDir(env, deps);
  if (pak.error) return fail('pak_dir_missing', pak.error);

  if (!spec.dry_run) {
    const endpoint = pakExtractUploadUrl(deps.url, spec.class, 'a');
    if (!endpoint) return fail('hosted_disabled', 'Hosted MCP URL is not configured (HOSTED_MCP_URL).');
    const auth = deps.token
      ? { ok: true, token: deps.token }
      : await resolveHostedAccessToken({ url: deps.url, key: deps.key, fetchImpl: deps.fetchImpl, oauth: deps.oauth });
    if (!auth?.ok || !auth.token) {
      return auth?.ok === false ? auth : fail('unauthorized', 'hosted sign-in failed');
    }
    spec.token = auth.token;
  }

  const run = deps.runExtractor || ((s) => runPakExtractor({
    class: s.class,
    limit: s.limit,
    prefix: s.prefix,
    dryRun: s.dry_run,
    pakDir: pak.dir,
  }, env, deps));
  let extracted;
  try {
    extracted = await run({
      class: spec.class,
      limit: spec.limit,
      prefix: spec.prefix,
      dry_run: spec.dry_run,
      pakDir: pak.dir,
    });
  } catch (err) {
    return fail('extractor_failed', err?.message || 'extractor failed');
  }
  if (!extracted?.ok) return extracted?.error ? extracted : fail('extractor_failed', 'extractor failed');

  const { uploadedPlan, skipped } = selectEntries(extracted.entries || [], spec);
  if (!spec.dry_run && !extracted.outDir) {
    return fail('extractor_failed', 'extractor did not provide an output directory');
  }
  const cleanup = () => {
    if (extracted.outDir && !deps.keepOutDir) {
      try { (deps.rmSync || rmSync)(extracted.outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  };

  if (spec.dry_run) {
    cleanup();
    return {
      ok: true,
      dry_run: true,
      paths: uploadedPlan.map((row) => ({
        path: row.path,
        slug: row.slug,
        key: pakResultKey(spec.class, row.slug),
      })),
      uploaded: [],
      skipped,
      errors: [],
    };
  }

  const uploaded = [];
  const errors = [];
  try {
    for (const row of uploadedPlan) {
      const key = pakResultKey(spec.class, row.slug);
      const png = readPng(extracted.outDir, row, row.slug, deps);
      if (png.error) {
        if (png.error === 'read_failed') errors.push({ path: row.path, message: png.message });
        else skipped.push({ path: row.path, slug: row.slug, reason: png.error });
        continue;
      }
      const send = deps.uploadPng || uploadPakPng;
      const posted = await send({
        cls: spec.class,
        slug: row.slug,
        bytes: png.buf,
        key,
        token: spec.token,
        url: deps.url,
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.timeoutMs,
      });
      if (posted?.skipped) {
        skipped.push({ path: row.path, slug: row.slug, key, reason: posted.reason || 'exists' });
      } else if (!posted?.ok) {
        errors.push({ path: row.path, message: posted?.error?.message || 'upload failed' });
      } else {
        uploaded.push({ path: row.path, slug: row.slug, key: posted.key || key });
      }
    }
  } finally {
    cleanup();
  }
  return { ok: true, dry_run: false, uploaded, skipped, errors };
}

export function formatPakExtractResult(result) {
  if (!result?.ok) {
    const code = result?.error?.code ? `${result.error.code}: ` : '';
    const message = result?.error?.message || 'extract_pak_icons failed';
    return { content: [{ type: 'text', text: `${code}${message}` }], isError: true };
  }
  const payload = {
    uploaded: result.uploaded,
    skipped: result.skipped,
    errors: result.errors,
  };
  if (result.dry_run) {
    payload.dry_run = true;
    payload.paths = result.paths;
  }
  const failed = !result.dry_run && payload.uploaded.length === 0 && payload.errors.length > 0;
  const content = [{ type: 'text', text: JSON.stringify(payload) }];
  return failed ? { content, isError: true } : { content };
}

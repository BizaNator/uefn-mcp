// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// CLIENT extract_pak_icons. The Fortnite install and the CUE4Parse icon
// extractor live on this machine. The default result is local PNG files.
// POST /mcp-api/pak-extract/<class>/<slug> (same bearer as share_screenshot,
// object keys pak-extract/<class>/<slug>.png, 4 MB cap) runs only when the
// caller sets upload and hosted sign-in already exists. A missing route or
// sign-in skips upload and does not fail the local extract. This process
// does not hold R2 or Cloudflare credentials and does not listen. The hosted
// worker must not register this tool: the isolate cannot read paks.
// dry_run and a local extract need a local CUE4Parse AssetExtractor
// (UEFNMCP_PAK_EXTRACTOR). Build it from the AssetExtractor project.
// See docs/PAK-EXTRACTOR.md. client/extract_assets.sh (.cmd on Windows)
// exits with those steps when the binary is missing.
// Icons only. Skeletons, character meshes, and materials are future
// extractor scope and are not selected here.

import { spawn } from 'child_process';
import { existsSync, statSync } from 'fs';
import { mkdir, readFile, readdir } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'path';
import { hostedMcpConfigured, hostedMcpKeyPresent, resolveHostedAccessToken, resolveHostedMcpKey, resolveHostedMcpUrl } from './hosted-mcp-client.js';
import { oauthTokenPresent } from './hosted-mcp-oauth.js';
import { currentCaller } from './request-context.js';

export const PAK_ICON_CLASSES = Object.freeze(['device', 'character', 'item', 'prop', 'sidekick']);
export const PAK_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const PAK_EXTRACT_API_PATH = '/mcp-api/pak-extract';
export const MAX_PAK_EXTRACT_LIMIT = 500;
export const MAX_PREFIX_LENGTH = 180;
export const MAX_OUT_LENGTH = 1024;
/** Same cap as the hosted pak-extract receive route. Pre-upload reads use it. */
export const MAX_PNG_BYTES = 4 * 1024 * 1024;
export const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Epic's default editor path. Override with UEFN_EDITOR_EXE. Not a studio path. */
export const DEFAULT_FORTNITE_EDITOR_EXE = join(
  'C:',
  'Program Files',
  'Epic Games',
  'Fortnite',
  'FortniteGame',
  'Binaries',
  'Win64',
  'UnrealEditorFortnite-Win64-Shipping.exe',
);

const MAX_STDIO_BYTES = 32 * 1024 * 1024;
const DEFAULT_EXTRACT_TIMEOUT_MS = 300_000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;

/**
 * Request rules shared with the hosted pak-extract contract
 * (validatePakExtractRequest).
 * @returns {{ ok: true, value: { class: string, limit?: number, prefix?: string, dry_run: boolean, upload: boolean, out?: string } } | { ok: false, error: string }}
 */
export function validatePakExtractRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'request must be an object' };
  }
  const body = input;
  const iconClass = body.class;
  if (typeof iconClass !== 'string' || !PAK_ICON_CLASSES.includes(iconClass)) {
    return { ok: false, error: `class must be one of ${PAK_ICON_CLASSES.join(', ')}` };
  }
  let limit;
  if (body.limit != null) {
    if (typeof body.limit !== 'number' || !Number.isInteger(body.limit) || body.limit < 1 || body.limit > MAX_PAK_EXTRACT_LIMIT) {
      return { ok: false, error: 'limit must be an integer from 1 to 500' };
    }
    limit = body.limit;
  }
  let prefix;
  if (body.prefix != null && body.prefix !== '') {
    if (typeof body.prefix !== 'string' || body.prefix.length > MAX_PREFIX_LENGTH || body.prefix.includes('..')) {
      return { ok: false, error: 'prefix must be a string of at most 180 characters and must not contain ..' };
    }
    prefix = body.prefix;
  }
  if (body.dry_run != null && typeof body.dry_run !== 'boolean') {
    return { ok: false, error: 'dry_run must be a boolean' };
  }
  if (body.upload != null && typeof body.upload !== 'boolean') {
    return { ok: false, error: 'upload must be a boolean' };
  }
  let out;
  if (body.out != null && body.out !== '') {
    if (typeof body.out !== 'string' || body.out.length > MAX_OUT_LENGTH || body.out.includes('\0')) {
      return { ok: false, error: 'out must be a path of at most 1024 characters' };
    }
    out = body.out.trim();
    if (!out) out = undefined;
  }
  return {
    ok: true,
    value: {
      class: iconClass,
      ...(limit != null ? { limit } : {}),
      ...(prefix != null ? { prefix } : {}),
      ...(out != null ? { out } : {}),
      dry_run: body.dry_run === true,
      upload: body.upload === true,
    },
  };
}

/** R2 object key: pak-extract/<class>/<slug>.png */
export function pakResultKey(iconClass, slug) {
  if (!PAK_ICON_CLASSES.includes(iconClass)) {
    throw new Error(`class must be one of ${PAK_ICON_CLASSES.join(', ')}`);
  }
  if (typeof slug !== 'string' || !PAK_SLUG_RE.test(slug)) {
    throw new Error('slug must match ^[a-z0-9][a-z0-9-]{0,80}$');
  }
  return `pak-extract/${iconClass}/${slug}.png`;
}

/** Filename stem → slug, or null when the result would be illegal. */
export function slugFromIconName(name) {
  let slug = String(name || '').trim().toLowerCase();
  slug = slug.replace(/\.png$/i, '');
  slug = slug.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (slug.length > 81) slug = slug.slice(0, 81).replace(/-+$/g, '');
  if (!PAK_SLUG_RE.test(slug)) return null;
  return slug;
}

export function isPng(buf) {
  return Buffer.isBuffer(buf) && buf.length >= PNG_MAGIC.length && buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
}

function fileStem(filePath) {
  const norm = String(filePath || '').replace(/\\/g, '/');
  const slash = norm.lastIndexOf('/');
  return slash >= 0 ? norm.slice(slash + 1) : norm;
}

export function normalizeIcon(raw) {
  const source = raw && raw.source != null ? String(raw.source) : '';
  const png = raw && raw.png != null ? String(raw.png) : '';
  let slug = raw && raw.slug != null ? String(raw.slug).trim() : '';
  if (!PAK_SLUG_RE.test(slug)) slug = slugFromIconName(png ? fileStem(png) : fileStem(source)) || '';
  return { slug, source, png };
}

export function matchesPrefix(icon, prefix) {
  if (!prefix) return true;
  const norm = String(prefix).replace(/\\/g, '/');
  if (icon.source) return icon.source.replace(/\\/g, '/').startsWith(norm);
  const name = icon.png ? fileStem(icon.png) : icon.slug;
  return String(name).replace(/\\/g, '/').startsWith(norm);
}

/**
 * Filter, slug-check, de-dupe, then apply limit.
 * @returns {{ chosen: Array<{slug:string,key:string,source:string,png:string}>, skipped: object[] }}
 */
export function selectPakIcons(rawIcons, { iconClass, prefix, limit } = {}) {
  const skipped = [];
  const chosen = [];
  const seen = new Set();
  const list = Array.isArray(rawIcons) ? rawIcons : [];
  for (const raw of list) {
    const icon = normalizeIcon(raw);
    if (!matchesPrefix(icon, prefix)) continue;
    if (!PAK_SLUG_RE.test(icon.slug)) {
      skipped.push({ slug: icon.slug || null, key: null, reason: 'bad_slug' });
      continue;
    }
    const key = pakResultKey(iconClass, icon.slug);
    if (seen.has(icon.slug)) {
      skipped.push({ slug: icon.slug, key, reason: 'duplicate' });
      continue;
    }
    seen.add(icon.slug);
    chosen.push({ slug: icon.slug, key, source: icon.source, png: icon.png });
    if (limit != null && chosen.length >= limit) break;
  }
  return { chosen, skipped };
}

export function parseExtractorStdout(stdout) {
  const text = String(stdout ?? '').trim();
  if (!text) return { ok: true, icons: [] };
  const parsed = parseJsonObject(text);
  if (!parsed.ok) return parsed;
  if (!parsed.value || typeof parsed.value !== 'object' || !Array.isArray(parsed.value.icons)) {
    return { ok: false, error: 'extractor JSON must be an object with an icons array' };
  }
  return { ok: true, icons: parsed.value.icons };
}

function parseJsonObject(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    /* last {...} block, so a wrapper may log before the manifest */
  }
  const breakAt = text.lastIndexOf('\n{');
  const brace = breakAt >= 0 ? breakAt + 1 : text.indexOf('{');
  if (brace < 0) return { ok: false, error: 'extractor stdout was not JSON' };
  try {
    return { ok: true, value: JSON.parse(text.slice(brace)) };
  } catch {
    return { ok: false, error: 'extractor stdout was not JSON' };
  }
}

export function extractorArgs({ iconClass, paks, outDir, limit, prefix, dryRun }) {
  const args = ['--class', iconClass, '--paks', paks, '--out', outDir];
  if (limit != null) args.push('--limit', String(limit));
  if (prefix) args.push('--prefix', prefix);
  if (dryRun) args.push('--dry-run');
  return args;
}

/** .cmd/.bat need cmd.exe. Node scripts run under this process's node. Arguments stay an argv array (no shell string). */
export function extractorSpawnSpec(extractorPath, args, env = process.env) {
  if (/\.(mjs|cjs|js)$/i.test(extractorPath)) {
    return { command: env.UEFNMCP_NODE || process.execPath, args: [extractorPath, ...args] };
  }
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(extractorPath)) {
    const comspec = env.ComSpec || 'cmd.exe';
    return { command: comspec, args: ['/d', '/s', '/c', extractorPath, ...args] };
  }
  return { command: extractorPath, args: [...args] };
}

function extractorEntryOrder() {
  if (process.platform === 'win32') {
    return ['extract_assets.cmd', 'extract_assets.bat', 'AssetExtractor.exe', 'AssetExtractor', 'extract_assets.sh'];
  }
  return ['extract_assets.sh', 'AssetExtractor', 'extract_assets.cmd', 'extract_assets.bat', 'AssetExtractor.exe'];
}

/**
 * UEFNMCP_PAK_EXTRACTOR is a file, or a directory containing extract_assets.* / AssetExtractor.
 */
export function resolvePakExtractor(env = process.env, io = {}) {
  const exists = io.existsSync || existsSync;
  const stat = io.statSync || statSync;
  const raw = String(env.UEFNMCP_PAK_EXTRACTOR || '').trim();
  if (!raw) {
    return {
      ok: false,
      code: 'extractor_unset',
      message: 'dry_run and a local extract need a local CUE4Parse AssetExtractor. Set UEFNMCP_PAK_EXTRACTOR to the executable, a script, or a directory that contains extract_assets.cmd, extract_assets.sh, or AssetExtractor. This client does not ship the binary. Build it from the AssetExtractor project (docs/PAK-EXTRACTOR.md). client/extract_assets.sh (client/extract_assets.cmd on Windows) prints the same steps when the binary is missing.',
    };
  }
  if (!exists(raw)) {
    return { ok: false, code: 'extractor_missing', message: `UEFNMCP_PAK_EXTRACTOR not found: ${raw}` };
  }
  let st;
  try {
    st = stat(raw);
  } catch (err) {
    return { ok: false, code: 'extractor_missing', message: err.message || String(raw) };
  }
  if (st.isFile()) return { ok: true, path: raw };
  if (!st.isDirectory()) {
    return { ok: false, code: 'extractor_missing', message: `UEFNMCP_PAK_EXTRACTOR is not a file or directory: ${raw}` };
  }
  const names = extractorEntryOrder();
  for (const name of names) {
    const candidate = join(raw, name);
    if (exists(candidate)) return { ok: true, path: candidate };
  }
  return {
    ok: false,
    code: 'extractor_missing',
    message: `No extractor entrypoint in ${raw}. Expected one of: ${names.join(', ')}.`,
  };
}

/** <install>/FortniteGame/Binaries/Win64/<exe> → install root. */
export function fortniteInstallFromEditorExe(editorExe) {
  if (!editorExe) return '';
  return dirname(dirname(dirname(dirname(String(editorExe)))));
}

export function resolveFortnitePaks(env = process.env) {
  const explicit = String(env.UEFNMCP_FORTNITE_PAKS || '').trim();
  if (explicit) return explicit;
  const dir = String(env.UEFNMCP_FORTNITE_DIR || '').trim();
  if (dir) return join(dir, 'FortniteGame', 'Content', 'Paks');
  const exe = String(env.UEFN_EDITOR_EXE || '').trim() || DEFAULT_FORTNITE_EDITOR_EXE;
  const install = fortniteInstallFromEditorExe(exe);
  if (!install) return '';
  return join(install, 'FortniteGame', 'Content', 'Paks');
}

/** Island folder, or the directory that contains a .uefnproject path. */
export function projectDirFrom(projectPath) {
  const p = String(projectPath || '').trim();
  if (!p) return '';
  return extname(p).toLowerCase() === '.uefnproject' ? dirname(p) : p;
}

/**
 * Local PNG directory. Explicit `out`, then UEFNMCP_PAK_OUT, then
 * <island>/.uefn-mcp/pak-extract/<class>, then a kept temp directory.
 */
export function resolvePakOutDir({ out, env = process.env, iconClass = 'device', tmp = tmpdir() } = {}) {
  const explicit = String(out || '').trim();
  if (explicit) return resolve(explicit);
  const fromEnv = String(env.UEFNMCP_PAK_OUT || '').trim();
  if (fromEnv) return resolve(fromEnv);
  const project = projectDirFrom(env.UEFN_PROJECT_PATH);
  if (project) return resolve(project, '.uefn-mcp', 'pak-extract', iconClass);
  return resolve(tmp, 'uefn-mcp-pak-extract', iconClass);
}

function resolveIconFile(icon, outDir) {
  const raw = icon && icon.png ? String(icon.png).trim() : '';
  if (!raw) return join(outDir, `${icon.slug}.png`);
  return isAbsolute(raw) ? raw : join(outDir, raw);
}

export function pathInside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  if (!rel || isAbsolute(rel)) return false;
  if (rel.split(/[/\\]/).includes('..')) return false;
  return true;
}

export function pakExtractUploadUrl(hostedUrl, iconClass, slug) {
  const resolved = resolveHostedMcpUrl(hostedUrl);
  if (!hostedMcpConfigured(resolved)) return null;
  let origin;
  try {
    origin = new URL(resolved).origin;
  } catch {
    return null;
  }
  if (!origin || origin === 'null') return null;
  if (!PAK_ICON_CLASSES.includes(iconClass) || typeof slug !== 'string' || !PAK_SLUG_RE.test(slug)) return null;
  // Path form matches the hosted receive route. Query class/slug is rejected there.
  const url = new URL(
    `${PAK_EXTRACT_API_PATH}/${encodeURIComponent(iconClass)}/${encodeURIComponent(slug)}`,
    origin,
  );
  return url.toString();
}

function baseResult(fields) {
  const result = {
    ok: fields.ok === true,
    class: fields.class ?? null,
    dry_run: fields.dry_run === true,
    upload: fields.upload === true,
    out: fields.out ?? null,
    extracted: fields.extracted || [],
    paths: fields.paths || [],
    uploaded: fields.uploaded || [],
    skipped: fields.skipped || [],
    errors: fields.errors || [],
  };
  if (fields.listing) result.listing = fields.listing;
  if (fields.upload_skipped) result.upload_skipped = fields.upload_skipped;
  return result;
}

function clip(text) {
  const s = String(text || '').trim();
  if (!s) return 'extractor failed';
  return s.length > 500 ? s.slice(0, 500) : s;
}

function childEnv(env, fields) {
  const child = { ...env };
  child.UEFNMCP_PAK_CLASS = fields.iconClass;
  child.UEFNMCP_FORTNITE_PAKS = fields.paks;
  child.UEFNMCP_PAK_OUT = fields.outDir;
  child.UEFNMCP_PAK_DRY_RUN = fields.dryRun ? '1' : '0';
  if (fields.limit != null) child.UEFNMCP_PAK_LIMIT = String(fields.limit);
  else delete child.UEFNMCP_PAK_LIMIT;
  if (fields.prefix) child.UEFNMCP_PAK_PREFIX = fields.prefix;
  else delete child.UEFNMCP_PAK_PREFIX;
  return child;
}

export function spawnCaptured(spec) {
  const timeoutMs = spec.timeoutMs ?? DEFAULT_EXTRACT_TIMEOUT_MS;
  return new Promise((resolvePromise) => {
    let child;
    try {
      child = spawn(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        windowsHide: true,
        shell: false,
      });
    } catch (err) {
      resolvePromise({ status: null, stdout: '', stderr: err.message || 'spawn failed' });
      return;
    }
    const out = [];
    const err = [];
    let outBytes = 0;
    let errBytes = 0;
    let overflow = false;
    const take = (bucket, chunk, count) => {
      if (overflow) return count;
      const next = count + chunk.length;
      if (next > MAX_STDIO_BYTES) {
        overflow = true;
        child.kill('SIGKILL');
        return count;
      }
      bucket.push(chunk);
      return next;
    };
    child.stdout?.on('data', (chunk) => {
      outBytes = take(out, chunk, outBytes);
    });
    child.stderr?.on('data', (chunk) => {
      errBytes = take(err, chunk, errBytes);
    });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({
        status: null,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: `extractor timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);
    child.on('error', (error) => {
      finish({ status: null, stdout: '', stderr: error.message || 'spawn failed' });
    });
    child.on('close', (status) => {
      const stderr = Buffer.concat(err).toString('utf8');
      finish({
        status,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: overflow ? `${stderr}\nextractor stdout exceeded ${MAX_STDIO_BYTES} bytes`.trim() : stderr,
      });
    });
  });
}

function authMessage(auth) {
  if (!auth) return 'hosted sign-in failed';
  if (typeof auth.error === 'string' && auth.error.trim()) return auth.error;
  if (auth.error && typeof auth.error === 'object' && auth.error.message) return String(auth.error.message);
  if (typeof auth.hint === 'string' && auth.hint.trim()) return auth.hint;
  return 'hosted sign-in failed';
}

async function readResponseJson(res) {
  const text = await res.text();
  if (!text || !text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { error: { code: 'bad_response', message: text.slice(0, 300) } };
  }
}

function classifyUpload(status, body, objectKey) {
  if (status >= 300 && status < 400) {
    return { status: 'error', code: 'redirect', message: `upload redirected (${status})` };
  }
  const reportedKey = body && typeof body.key === 'string' ? body.key : '';
  if (reportedKey && reportedKey !== objectKey) {
    return { status: 'error', code: 'key_mismatch', message: `host stored ${reportedKey}` };
  }
  const skippedFlag = body && (body.skipped === true || body.status === 'skipped' || body.status === 'exists');
  if (status === 409 || (skippedFlag && status >= 200 && status < 300)) {
    return { status: 'skipped', reason: 'exists' };
  }
  if (status >= 200 && status < 300) return { status: 'uploaded' };
  const err = body && typeof body.error === 'object' ? body.error : null;
  const message = err?.message || (typeof body?.error === 'string' ? body.error : `upload failed (${status})`);
  return { status: 'error', code: err?.code || `http_${status}`, message: String(message) };
}

async function uploadPakPng({ endpoint, token, bytes, fetchImpl, timeoutMs, objectKey }) {
  const impl = fetchImpl || globalThis.fetch;
  if (typeof impl !== 'function') return { status: 'error', code: 'network', message: 'fetch is not available' };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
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
    const body = await readResponseJson(res);
    return classifyUpload(res.status, body, objectKey);
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || /abort/i.test(err.message || ''));
    return {
      status: 'error',
      code: aborted ? 'timeout' : 'network',
      message: aborted ? `upload timed out after ${timeoutMs}ms` : (err?.message || 'upload failed'),
    };
  } finally {
    clearTimeout(timer);
  }
}

function listingOf(chosen, outDir) {
  return chosen.map((icon) => ({
    slug: icon.slug,
    key: icon.key,
    source: icon.source || '',
    path: join(outDir, `${icon.slug}.png`),
  }));
}

/** Key, LAN caller token, or a stored OAuth session. Does not open a browser. */
export function pakUploadCredentialsPresent(deps = {}) {
  const caller = currentCaller();
  if (caller && String(caller.token || '').trim()) return true;
  if (hostedMcpKeyPresent(resolveHostedMcpKey(deps.key))) return true;
  try {
    if (oauthTokenPresent(deps.oauth?.storePath)) return true;
  } catch {
    return false;
  }
  return false;
}

async function preparePakUpload(deps, iconClass) {
  const endpointReady = pakExtractUploadUrl(deps.url, iconClass, 'a');
  if (!endpointReady) {
    return {
      skip: {
        code: 'hosted_disabled',
        message: 'Hosted MCP URL is not configured. Local PNGs were kept.',
      },
    };
  }
  if (!pakUploadCredentialsPresent(deps)) {
    return {
      skip: {
        code: 'no_credentials',
        message: 'Hosted sign-in is not present. Local PNGs were kept. upload posts only when a uefn_sk_* key or an existing OAuth session is already available.',
      },
    };
  }
  const auth = await resolveHostedAccessToken({
    url: deps.url,
    key: deps.key,
    fetchImpl: deps.fetchImpl,
    oauth: { ...(deps.oauth || {}), interactive: false },
  });
  if (!auth?.ok || !auth.token) {
    return {
      skip: {
        code: 'unauthorized',
        message: authMessage(auth),
      },
    };
  }
  return { auth };
}

async function readPakPng(icon, outDir, readImpl) {
  const pngPath = resolveIconFile(icon, outDir);
  const fail = (code, message) => ({
    ok: false,
    error: { code, message, slug: icon.slug, key: icon.key },
  });
  if (!pathInside(outDir, pngPath)) {
    return fail('outside_out', 'extractor PNG path is outside the output directory');
  }
  let buf;
  try {
    buf = await readImpl(pngPath);
  } catch (err) {
    return fail('missing_png', err?.message || 'cannot read png');
  }
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length === 0) return fail('empty', 'png is empty');
  if (buf.length > MAX_PNG_BYTES) {
    return fail('too_large', `png is ${buf.length} bytes; limit is ${MAX_PNG_BYTES}`);
  }
  if (!isPng(buf)) return fail('not_png', 'file is not a png');
  return { ok: true, path: pngPath, bytes: buf };
}

async function namesIn(dir, readdirImpl) {
  try {
    return (await readdirImpl(dir)).slice().sort();
  } catch {
    return null;
  }
}

/**
 * Extract one icon class to a local directory.
 * upload:true also POSTs PNGs when hosted sign-in already exists.
 * deps.spawnImpl / fetchImpl / extractorPath / paksDir keep tests off a live pak.
 */
export async function extractPakIcons(input, deps = {}) {
  const env = deps.env || process.env;
  const validated = validatePakExtractRequest(input);
  if (!validated.ok) {
    return baseResult({
      ok: false,
      class: null,
      dry_run: false,
      errors: [{ code: 'bad_request', message: validated.error }],
    });
  }
  const req = validated.value;
  const extractor = deps.extractorPath
    ? { ok: true, path: deps.extractorPath }
    : resolvePakExtractor(env, deps);
  if (!extractor.ok) {
    return baseResult({
      ok: false,
      class: req.class,
      dry_run: req.dry_run,
      upload: req.upload,
      errors: [{ code: extractor.code, message: extractor.message }],
    });
  }
  const paks = deps.paksDir || resolveFortnitePaks(env);
  const exists = deps.existsSync || existsSync;
  if (!deps.paksDir && (!paks || !exists(paks))) {
    return baseResult({
      ok: false,
      class: req.class,
      dry_run: req.dry_run,
      upload: req.upload,
      errors: [{
        code: 'paks_missing',
        message: `Fortnite pak directory not found (${paks || 'unset'}). Set UEFNMCP_FORTNITE_PAKS to the install's FortniteGame/Content/Paks directory, or UEFN_EDITOR_EXE / UEFNMCP_FORTNITE_DIR.`,
      }],
    });
  }

  const outDir = resolve(deps.outDir || resolvePakOutDir({
    out: req.out,
    env,
    iconClass: req.class,
    tmp: deps.tmpDir || tmpdir(),
  }));
  const mkdirImpl = deps.mkdir || mkdir;
  const readdirImpl = deps.readdir || readdir;
  const existedBefore = exists(outDir);
  const beforeNames = req.dry_run && existedBefore ? await namesIn(outDir, readdirImpl) : null;
  if (!req.dry_run) {
    await mkdirImpl(outDir, { recursive: true });
  }
  const args = extractorArgs({
    iconClass: req.class,
    paks,
    outDir,
    limit: req.limit,
    prefix: req.prefix,
    dryRun: req.dry_run,
  });
  const timeoutMs = deps.timeoutMs
    ?? (Number(env.UEFNMCP_PAK_EXTRACT_TIMEOUT_MS) || DEFAULT_EXTRACT_TIMEOUT_MS);
  const spec = {
    ...extractorSpawnSpec(extractor.path, args, env),
    outDir,
    cwd: dirname(extractor.path),
    env: childEnv(env, {
      iconClass: req.class,
      paks,
      outDir,
      dryRun: req.dry_run,
      limit: req.limit,
      prefix: req.prefix,
    }),
    timeoutMs,
  };
  const spawnImpl = deps.spawnImpl || spawnCaptured;
  const ran = await spawnImpl(spec);
  if (!ran || ran.status !== 0) {
    return baseResult({
      ok: false,
      class: req.class,
      dry_run: req.dry_run,
      upload: req.upload && !req.dry_run,
      out: outDir,
      errors: [{ code: 'extractor_failed', message: clip(ran?.stderr || ran?.stdout || 'extractor failed') }],
    });
  }
  const parsed = parseExtractorStdout(ran.stdout);
  if (!parsed.ok) {
    return baseResult({
      ok: false,
      class: req.class,
      dry_run: req.dry_run,
      upload: req.upload && !req.dry_run,
      out: outDir,
      errors: [{ code: 'bad_listing', message: parsed.error }],
    });
  }
  const { chosen, skipped } = selectPakIcons(parsed.icons, {
    iconClass: req.class,
    prefix: req.prefix,
    limit: req.limit,
  });
  if (req.dry_run) {
    const createdDir = !existedBefore && exists(outDir);
    let changed = false;
    if (existedBefore) {
      const after = await namesIn(outDir, readdirImpl);
      changed = !beforeNames || !after || after.join('\n') !== beforeNames.join('\n');
    }
    if (createdDir || changed) {
      return baseResult({
        ok: false,
        class: req.class,
        dry_run: true,
        upload: false,
        out: outDir,
        listing: [],
        skipped,
        errors: [{ code: 'dry_run_wrote', message: 'dry_run must not write output' }],
      });
    }
    const listing = listingOf(chosen, outDir);
    return baseResult({
      ok: true,
      class: req.class,
      dry_run: true,
      upload: false,
      out: outDir,
      listing,
      paths: listing.map((row) => row.path),
      extracted: [],
      uploaded: [],
      skipped,
      errors: [],
    });
  }

  let uploadSkipped = null;
  let auth = null;
  if (req.upload) {
    const prepared = await preparePakUpload(deps, req.class);
    if (prepared.skip) uploadSkipped = prepared.skip;
    else auth = prepared.auth;
  }

  const readImpl = deps.readFile || readFile;
  const uploadTimeoutMs = deps.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
  const extracted = [];
  const uploaded = [];
  const localErrors = [];
  const uploadErrors = [];
  for (const icon of chosen) {
    const read = await readPakPng(icon, outDir, readImpl);
    if (!read.ok) {
      localErrors.push(read.error);
      continue;
    }
    extracted.push({ slug: icon.slug, key: icon.key, path: read.path });
    if (!auth) continue;
    const endpoint = pakExtractUploadUrl(auth.url || deps.url, req.class, icon.slug);
    const up = await uploadPakPng({
      endpoint,
      token: auth.token,
      bytes: read.bytes,
      fetchImpl: deps.fetchImpl,
      timeoutMs: uploadTimeoutMs,
      objectKey: icon.key,
    });
    if (up.status === 'uploaded') uploaded.push({ slug: icon.slug, key: icon.key });
    else if (up.status === 'skipped') skipped.push({ slug: icon.slug, key: icon.key, reason: up.reason || 'exists' });
    else {
      uploadErrors.push({
        code: up.code || 'upload_failed',
        message: up.message || 'upload failed',
        slug: icon.slug,
        key: icon.key,
      });
    }
  }
  return baseResult({
    ok: localErrors.length === 0 || extracted.length > 0,
    class: req.class,
    dry_run: false,
    upload: req.upload,
    out: outDir,
    extracted,
    paths: extracted.map((row) => row.path),
    uploaded,
    skipped,
    errors: [...localErrors, ...uploadErrors],
    ...(uploadSkipped ? { upload_skipped: uploadSkipped } : {}),
  });
}

export function formatPakExtractToolResult(result) {
  const payload = {
    extracted: result?.extracted || [],
    paths: result?.paths || [],
    uploaded: result?.uploaded || [],
    skipped: result?.skipped || [],
    errors: result?.errors || [],
  };
  if (result?.class) payload.class = result.class;
  if (result?.out) payload.out = result.out;
  if (result?.upload) payload.upload = true;
  if (result?.upload_skipped) payload.upload_skipped = result.upload_skipped;
  if (result?.dry_run) {
    payload.dry_run = true;
    payload.listing = result.listing || [];
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError: result?.ok === false,
  };
}

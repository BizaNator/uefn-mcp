// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// CLIENT extract_pak_icons. The Fortnite install and the CUE4Parse icon
// extractor live on this machine. PNGs go outbound to the hosted origin
// (POST /mcp-api/pak-extract, same bearer as share_screenshot). Object keys
// are pak-extract/<class>/<slug>.png in the verseisland-media bucket.
// This process does not hold R2 or Cloudflare credentials and does not listen.
// The hosted worker must not register this tool: the isolate cannot read paks.

import { spawn } from 'child_process';
import { randomBytes } from 'crypto';
import { existsSync, statSync } from 'fs';
import { mkdtemp, mkdir, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, isAbsolute, join, relative, resolve } from 'path';
import { hostedMcpConfigured, resolveHostedAccessToken, resolveHostedMcpUrl } from './hosted-mcp-client.js';

export const PAK_ICON_CLASSES = Object.freeze(['device', 'character', 'item', 'prop']);
export const PAK_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const PAK_EXTRACT_API_PATH = '/mcp-api/pak-extract';
export const MAX_PAK_EXTRACT_LIMIT = 500;
export const MAX_PREFIX_LENGTH = 180;
export const MAX_PNG_BYTES = 10 * 1024 * 1024;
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
 * @returns {{ ok: true, value: { class: string, limit?: number, prefix?: string, dry_run: boolean } } | { ok: false, error: string }}
 */
export function validatePakExtractRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'request must be an object' };
  }
  const body = input;
  const iconClass = body.class;
  if (typeof iconClass !== 'string' || !PAK_ICON_CLASSES.includes(iconClass)) {
    return { ok: false, error: 'class must be one of device, character, item, prop' };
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
  return {
    ok: true,
    value: {
      class: iconClass,
      ...(limit != null ? { limit } : {}),
      ...(prefix != null ? { prefix } : {}),
      dry_run: body.dry_run === true,
    },
  };
}

/** R2 object key: pak-extract/<class>/<slug>.png */
export function pakResultKey(iconClass, slug) {
  if (!PAK_ICON_CLASSES.includes(iconClass)) {
    throw new Error('class must be one of device, character, item, prop');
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

/** .cmd/.bat need cmd.exe. Arguments stay an argv array (no shell string). */
export function extractorSpawnSpec(extractorPath, args, env = process.env) {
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
      message: 'Set UEFNMCP_PAK_EXTRACTOR to the local CUE4Parse icon extractor (an executable, a script, or a directory that contains extract_assets.cmd, extract_assets.sh, or AssetExtractor).',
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
  const url = new URL(PAK_EXTRACT_API_PATH, origin);
  url.searchParams.set('class', iconClass);
  url.searchParams.set('slug', slug);
  return url.toString();
}

function baseResult(fields) {
  return {
    ok: false,
    class: fields.class ?? null,
    dry_run: fields.dry_run === true,
    uploaded: fields.uploaded || [],
    skipped: fields.skipped || [],
    errors: fields.errors || [],
    ...(fields.listing ? { listing: fields.listing } : {}),
    ...fields,
  };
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

function listingOf(chosen) {
  return chosen.map((icon) => ({
    slug: icon.slug,
    key: icon.key,
    source: icon.source || '',
  }));
}

/**
 * Extract one icon class and either list (dry_run) or upload.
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
      errors: [{
        code: 'paks_missing',
        message: `Fortnite pak directory not found (${paks || 'unset'}). Set UEFNMCP_FORTNITE_PAKS to the install's FortniteGame/Content/Paks directory, or UEFN_EDITOR_EXE / UEFNMCP_FORTNITE_DIR.`,
      }],
    });
  }

  const existsImpl = exists;
  let outDir = deps.outDir || join(tmpdir(), `pak-extract-plan-${randomBytes(8).toString('hex')}`);
  let created = null;
  const mkdtempImpl = deps.mkdtemp || mkdtemp;
  const mkdirImpl = deps.mkdir || mkdir;
  const rmImpl = deps.rm || rm;
  try {
    if (!req.dry_run) {
      if (deps.outDir) {
        await mkdirImpl(deps.outDir, { recursive: true });
        outDir = deps.outDir;
      } else {
        created = await mkdtempImpl(join(tmpdir(), 'pak-extract-'));
        outDir = created;
      }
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
        errors: [{ code: 'extractor_failed', message: clip(ran?.stderr || ran?.stdout || 'extractor failed') }],
      });
    }
    const parsed = parseExtractorStdout(ran.stdout);
    if (!parsed.ok) {
      return baseResult({
        ok: false,
        class: req.class,
        dry_run: req.dry_run,
        errors: [{ code: 'bad_listing', message: parsed.error }],
      });
    }
    const { chosen, skipped } = selectPakIcons(parsed.icons, {
      iconClass: req.class,
      prefix: req.prefix,
      limit: req.limit,
    });
    if (req.dry_run) {
      if (!deps.outDir && existsImpl(outDir)) {
        return baseResult({
          ok: false,
          class: req.class,
          dry_run: true,
          listing: [],
          skipped,
          errors: [{ code: 'dry_run_wrote', message: 'dry_run must not create output; extractor wrote a directory' }],
        });
      }
      return baseResult({
        ok: true,
        class: req.class,
        dry_run: true,
        listing: listingOf(chosen),
        uploaded: [],
        skipped,
        errors: [],
      });
    }

    const endpointReady = pakExtractUploadUrl(deps.url, req.class, 'placeholder');
    if (!endpointReady) {
      return baseResult({
        ok: false,
        class: req.class,
        dry_run: false,
        skipped,
        errors: [{ code: 'hosted_disabled', message: 'Hosted MCP URL is not configured (HOSTED_MCP_URL).' }],
      });
    }
    const auth = await resolveHostedAccessToken({
      url: deps.url,
      key: deps.key,
      fetchImpl: deps.fetchImpl,
      oauth: deps.oauth,
    });
    if (!auth?.ok || !auth.token) {
      return baseResult({
        ok: false,
        class: req.class,
        dry_run: false,
        skipped,
        errors: [{ code: 'unauthorized', message: authMessage(auth) }],
      });
    }

    const readImpl = deps.readFile || readFile;
    const uploadTimeoutMs = deps.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
    const uploaded = [];
    const errors = [];
    for (const icon of chosen) {
      const pngPath = icon.png || join(outDir, `${icon.slug}.png`);
      if (!pathInside(outDir, pngPath)) {
        errors.push({
          code: 'outside_out',
          message: 'extractor PNG path is outside the output directory',
          slug: icon.slug,
          key: icon.key,
        });
        continue;
      }
      let buf;
      try {
        buf = await readImpl(pngPath);
      } catch (err) {
        errors.push({
          code: 'missing_png',
          message: err?.message || 'cannot read png',
          slug: icon.slug,
          key: icon.key,
        });
        continue;
      }
      if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
      if (buf.length === 0) {
        errors.push({ code: 'empty', message: 'png is empty', slug: icon.slug, key: icon.key });
        continue;
      }
      if (buf.length > MAX_PNG_BYTES) {
        errors.push({
          code: 'too_large',
          message: `png is ${buf.length} bytes; limit is ${MAX_PNG_BYTES}`,
          slug: icon.slug,
          key: icon.key,
        });
        continue;
      }
      if (!isPng(buf)) {
        errors.push({ code: 'not_png', message: 'file is not a png', slug: icon.slug, key: icon.key });
        continue;
      }
      const endpoint = pakExtractUploadUrl(auth.url || deps.url, req.class, icon.slug);
      const up = await uploadPakPng({
        endpoint,
        token: auth.token,
        bytes: buf,
        fetchImpl: deps.fetchImpl,
        timeoutMs: uploadTimeoutMs,
        objectKey: icon.key,
      });
      if (up.status === 'uploaded') uploaded.push({ slug: icon.slug, key: icon.key });
      else if (up.status === 'skipped') skipped.push({ slug: icon.slug, key: icon.key, reason: up.reason || 'exists' });
      else errors.push({ code: up.code || 'upload_failed', message: up.message || 'upload failed', slug: icon.slug, key: icon.key });
    }
    return baseResult({
      ok: errors.length === 0 || uploaded.length > 0,
      class: req.class,
      dry_run: false,
      uploaded,
      skipped,
      errors,
    });
  } finally {
    if (created) {
      try {
        await rmImpl(created, { recursive: true, force: true });
      } catch {
        /* staging dir is best-effort */
      }
    }
  }
}

export function formatPakExtractToolResult(result) {
  const payload = {
    uploaded: result?.uploaded || [],
    skipped: result?.skipped || [],
    errors: result?.errors || [],
  };
  if (result?.class) payload.class = result.class;
  if (result?.dry_run) {
    payload.dry_run = true;
    payload.listing = result.listing || [];
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError: result?.ok === false,
  };
}

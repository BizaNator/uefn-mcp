// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Publish a viewport capture or a local image as a public, expiring link.
// Bytes go to the hosted shares API (POST/DELETE /mcp-api/shares) with the
// same bearer as search_hosted_kb / call_hosted_mcp. This process does not
// hold R2 or Cloudflare credentials.

import { extname } from 'path';
import { readFile, stat } from 'fs/promises';
import { takeScreenshot } from './screenshot.js';
import { resolveHostedAccessToken, resolveHostedMcpUrl, hostedMcpConfigured } from './hosted-mcp-client.js';

export const MAX_SHARE_BYTES = 10 * 1024 * 1024;
export const SHARE_API_PATH = '/mcp-api/shares';

/** Extension → Content-Type. Anything else is refused before the upload. */
export const SHARE_IMAGE_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
});

const DEFAULT_TIMEOUT_MS = 60_000;

export function contentTypeForImagePath(filePath) {
  const ext = extname(String(filePath || '')).toLowerCase();
  return SHARE_IMAGE_TYPES[ext] || null;
}

/** Origin of HOSTED_MCP_URL (default https://uefnmcp.com/mcp) plus /mcp-api/shares. */
export function sharesCollectionUrl(hostedUrl, { title, source, description, tags, gallery, gallery_id, project_id, project_name, org_id, studio_gallery, pin } = {}) {
  const resolved = resolveHostedMcpUrl(hostedUrl);
  if (!hostedMcpConfigured(resolved)) return null;
  let origin;
  try {
    origin = new URL(resolved).origin;
  } catch {
    return null;
  }
  if (!origin || origin === 'null') return null;
  const url = new URL(SHARE_API_PATH, origin);
  const trimmed = title == null ? '' : String(title).trim();
  if (trimmed) url.searchParams.set('title', trimmed);
  if (source) url.searchParams.set('source', source);
  const setText = (key, value) => {
    const v = value == null ? '' : String(value).trim();
    if (v) url.searchParams.set(key, v);
  };
  setText('description', description);
  setText('gallery', gallery);
  setText('project_id', project_id);
  setText('project_name', project_name);
  setText('org_id', org_id);
  setText('studio_gallery', studio_gallery);
  setText('gallery_id', gallery_id);
  if (pin === true) url.searchParams.set('pin', '1');
  for (const tag of normalizeTagList(tags)) url.searchParams.append('tag', tag);
  return url.toString();
}

/** Array or comma string -> trimmed, non-empty strings (server lowercases and validates). */
export function normalizeTagList(tags) {
  if (tags == null || tags === '') return [];
  const list = Array.isArray(tags) ? tags : String(tags).split(',');
  return list.map((t) => String(t).trim()).filter(Boolean).slice(0, 10);
}

function sharesSubUrl(hostedUrl, sub) {
  const collection = sharesCollectionUrl(hostedUrl);
  if (!collection) return null;
  return `${collection.split('?')[0]}/${sub}`;
}

export function shareResourceUrl(hostedUrl, id) {
  const collection = sharesCollectionUrl(hostedUrl);
  if (!collection || !id) return null;
  return `${collection.split('?')[0]}/${encodeURIComponent(id)}`;
}

function finiteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function localError(code, message) {
  return { ok: false, error: { code, message } };
}

function errorText(result) {
  const err = result?.error;
  const status = result?.status ? `${result.status} ` : '';
  if (err && typeof err === 'object') {
    const code = err.code ? `${err.code}: ` : '';
    return `${status}${code}${err.message || 'request failed'}`.trim();
  }
  if (typeof err === 'string' && err.trim()) return `${status}${err}`.trim();
  if (typeof result?.hint === 'string' && result.hint.trim()) return result.hint;
  return `${status}request failed`.trim();
}

function parseErrorBody(status, body) {
  const err = body && typeof body === 'object' ? body.error : null;
  if (err && typeof err === 'object') {
    return {
      code: err.code ? String(err.code) : `http_${status}`,
      message: err.message ? String(err.message) : `share request failed (${status})`,
    };
  }
  if (typeof err === 'string' && err.trim()) {
    return { code: `http_${status}`, message: err };
  }
  return { code: `http_${status}`, message: `share request failed (${status})` };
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

function normalizeShareId(id) {
  const s = String(id ?? '').trim();
  if (!s || s.length > 200) return null;
  if (s.includes('/') || s.includes('\\') || s.includes('..') || s.includes('%') || /\s/.test(s)) return null;
  return s;
}

async function loadPathImage(filePath) {
  const raw = filePath == null ? '' : String(filePath).trim();
  if (!raw) return localError('bad_path', 'path is required when source is path');
  const contentType = contentTypeForImagePath(raw);
  if (!contentType) {
    return localError('bad_extension', 'only .png, .jpg, .jpeg, and .webp images can be shared');
  }
  let st;
  try {
    st = await stat(raw);
  } catch (err) {
    const missing = err && (err.code === 'ENOENT' || err.code === 'ENOTDIR');
    return localError(
      'bad_path',
      missing ? `image not found: ${raw}` : `cannot read image: ${err.message || raw}`,
    );
  }
  if (!st.isFile()) return localError('bad_path', `not a file: ${raw}`);
  if (st.size > MAX_SHARE_BYTES) {
    return localError('too_large', `image is ${st.size} bytes; limit is ${MAX_SHARE_BYTES}`);
  }
  let buf;
  try {
    buf = await readFile(raw);
  } catch (err) {
    return localError('bad_path', `cannot read image: ${err.message || raw}`);
  }
  if (buf.length > MAX_SHARE_BYTES) {
    return localError('too_large', `image is ${buf.length} bytes; limit is ${MAX_SHARE_BYTES}`);
  }
  if (buf.length === 0) return localError('bad_path', `image is empty: ${raw}`);
  return { ok: true, buf, contentType, local_path: raw, width: null, height: null };
}

async function loadViewportImage(input, takeShot) {
  let shot;
  try {
    const shotOpts = {};
    const width = finiteNumber(input.width);
    const height = finiteNumber(input.height);
    if (width != null) shotOpts.width = width;
    if (height != null) shotOpts.height = height;
    shot = await takeShot(shotOpts);
  } catch (err) {
    return localError('capture_failed', err?.message || 'viewport screenshot failed');
  }
  let buf = null;
  const localPath = shot?.path ? String(shot.path) : '';
  if (localPath) {
    try {
      const st = await stat(localPath);
      if (st.isFile()) buf = await readFile(localPath);
    } catch {
      buf = null;
    }
  }
  if ((!buf || buf.length === 0) && shot?.base64) {
    buf = Buffer.from(String(shot.base64), 'base64');
  }
  if (!buf || buf.length === 0) {
    return localError('capture_failed', 'viewport screenshot was empty');
  }
  if (buf.length > MAX_SHARE_BYTES) {
    return localError('too_large', `screenshot is ${buf.length} bytes; limit is ${MAX_SHARE_BYTES}`);
  }
  return {
    ok: true,
    buf,
    contentType: 'image/png',
    local_path: localPath,
    width: finiteNumber(shot?.width),
    height: finiteNumber(shot?.height),
  };
}

async function hostedAuth(opts) {
  const auth = await resolveHostedAccessToken({
    url: opts.url,
    key: opts.key,
    fetchImpl: opts.oauthFetch,
    oauth: opts.oauth,
  });
  if (!auth?.ok || !auth.token) return auth?.ok === false ? auth : localError('unauthorized', 'hosted sign-in failed');
  return auth;
}

async function hostedFetch(url, { method, token, body, contentType, headers: extraHeaders, fetchImpl, timeoutMs }) {
  const impl = fetchImpl || globalThis.fetch;
  if (typeof impl !== 'function') return localError('network', 'fetch is not available in this runtime');
  const ac = new AbortController();
  const ms = finiteNumber(timeoutMs) ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };
    if (contentType) headers['Content-Type'] = contentType;
    if (extraHeaders) Object.assign(headers, extraHeaders);
    const res = await impl(url, {
      method,
      headers,
      body,
      signal: ac.signal,
      redirect: 'manual',
    });
    const parsed = await readResponseJson(res);
    return { ok: true, res, body: parsed };
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || /abort/i.test(err.message || ''));
    return localError(
      aborted ? 'timeout' : 'network',
      aborted ? `share request timed out after ${ms}ms` : (err?.message || 'share request failed'),
    );
  } finally {
    clearTimeout(timer);
  }
}

function pickShare(body, fallback) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (!body.url || !body.id) return null;
  return {
    ok: true,
    url: String(body.url),
    id: String(body.id),
    expires_at: body.expires_at == null ? null : String(body.expires_at),
    width: finiteNumber(body.width) ?? fallback.width,
    height: finiteNumber(body.height) ?? fallback.height,
    local_path: fallback.local_path,
    page_url: body.page_url ? String(body.page_url) : null,
    thumb_url: body.thumb_url ? String(body.thumb_url) : null,
    title: body.title ?? null,
    description: body.description ?? null,
    tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
    gallery_id: body.gallery_id ?? null,
    studio: body.studio ?? null,
    studio_error: body.studio_error ?? null,
  };
}

/**
 * Upload a viewport capture or a local image.
 * Resolves to { ok:true, url, id, expires_at, width, height, local_path }
 * or { ok:false, status?, error:{ code, message } }.
 * Image bytes and base64 are never part of the result.
 */
export async function shareScreenshot(input = {}, opts = {}) {
  const source = input?.source == null ? '' : String(input.source).trim();
  if (source !== 'viewport' && source !== 'path') {
    return localError('bad_source', "source must be 'viewport' or 'path'");
  }

  const image = source === 'viewport'
    ? await loadViewportImage(input, opts.takeScreenshot || takeScreenshot)
    : await loadPathImage(input.path);
  if (!image.ok) return image;

  const endpoint = sharesCollectionUrl(opts.url, {
    title: input.title,
    source,
    description: input.description,
    tags: input.tags,
    gallery: input.gallery,
    project_id: input.project_id,
    project_name: input.project_name,
    org_id: input.org_id,
    studio_gallery: input.studio_gallery,
  });
  if (!endpoint) {
    return localError('hosted_disabled', 'Hosted MCP URL is not configured (HOSTED_MCP_URL).');
  }

  const auth = await hostedAuth(opts);
  if (!auth.ok) return auth;

  const posted = await hostedFetch(endpoint, {
    method: 'POST',
    token: auth.token,
    body: image.buf,
    contentType: image.contentType,
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });
  if (!posted.ok) return posted;
  const { res, body } = posted;
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, status: res.status, error: parseErrorBody(res.status, body) };
  }
  const share = pickShare(body, image);
  if (!share) {
    return { ok: false, status: res.status, error: { code: 'bad_response', message: 'share response missing id or url' } };
  }
  return share;
}

/** Hosted cap for one video share (POST /mcp-api/shares with Content-Type video/mp4). */
export const MAX_VIDEO_SHARE_BYTES = 104_857_600;
/** Hosted cap for a video share poster (PUT /mcp-api/shares/:id/poster). */
export const MAX_POSTER_BYTES = 10 * 1024 * 1024;

/** True when bytes start with an MP4 ftyp box (QuickTime "qt  " brand excluded). */
export function isMp4Head(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  const size = buf.readUInt32BE(0);
  return size >= 8 && buf.toString('latin1', 4, 8) === 'ftyp' && buf.toString('latin1', 8, 12) !== 'qt  ';
}

function pickVideoShare(body, fallback) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const url = body.video_url || body.url;
  if (!url || !body.id) return null;
  const text = (v) => (v == null || v === '' ? null : String(v));
  return {
    ok: true,
    id: String(body.id),
    media_kind: text(body.media_kind) || 'video',
    url: String(url),
    video_url: String(url),
    poster_url: text(body.poster_url),
    thumb_url: text(body.thumb_url),
    page_url: text(body.page_url),
    video_bytes: finiteNumber(body.video_bytes) ?? fallback.bytes,
    expires_at: text(body.expires_at),
    poster_upload_url: text(body.poster_upload_url),
    title: body.title ?? null,
    tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
    gallery_id: body.gallery_id ?? null,
    studio: body.studio ?? null,
    studio_error: body.studio_error ?? null,
    local_path: fallback.local_path,
  };
}

/**
 * POST one finished MP4 to /mcp-api/shares as a video share.
 * input: { buf, local_path, title, description, tags, gallery, gallery_id,
 *   project_id, project_name, org_id, studio_gallery, pin }.
 * The size and ftyp checks run before any network call. Sends an exact
 * Content-Length; the hosted API returns 411 without it.
 */
export async function shareVideo(input = {}, opts = {}) {
  const buf = input.buf;
  if (!Buffer.isBuffer(buf) || buf.length === 0) return localError('bad_path', 'video is empty');
  if (buf.length > MAX_VIDEO_SHARE_BYTES) {
    return localError('too_large', `video is ${buf.length} bytes; limit is ${MAX_VIDEO_SHARE_BYTES}`);
  }
  if (!isMp4Head(buf)) return localError('unsupported_type', 'only MP4 video (ftyp box) can be shared');
  const endpoint = sharesCollectionUrl(opts.url, {
    title: input.title,
    source: input.source || 'playtest_clip',
    description: input.description,
    tags: input.tags,
    gallery: input.gallery,
    gallery_id: input.gallery_id,
    project_id: input.project_id,
    project_name: input.project_name,
    org_id: input.org_id,
    studio_gallery: input.studio_gallery,
    pin: input.pin,
  });
  if (!endpoint) return localError('hosted_disabled', 'Hosted MCP URL is not configured (HOSTED_MCP_URL).');
  const auth = await hostedAuth(opts);
  if (!auth.ok) return auth;
  const posted = await hostedFetch(endpoint, {
    method: 'POST',
    token: auth.token,
    body: buf,
    contentType: 'video/mp4',
    headers: { 'Content-Length': String(buf.length) },
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs ?? 300_000,
  });
  if (!posted.ok) return posted;
  const { res, body } = posted;
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, status: res.status, error: parseErrorBody(res.status, body) };
  }
  const share = pickVideoShare(body, { bytes: buf.length, local_path: input.local_path || null });
  if (!share) {
    return { ok: false, status: res.status, error: { code: 'bad_response', message: 'video share response missing id or url' } };
  }
  return share;
}

/**
 * PUT /mcp-api/shares/:id/poster. Always built from the configured hosted
 * origin (the bearer is never sent to a URL taken from a response).
 */
export async function uploadSharePoster(id, buf, contentType, opts = {}) {
  const clean = normalizeShareId(id);
  if (!clean) return localError('bad_id', 'share id is required');
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
    return localError('bad_extension', 'poster must be PNG, JPEG or WebP');
  }
  if (!Buffer.isBuffer(buf) || buf.length === 0) return localError('bad_path', 'poster is empty');
  if (buf.length > MAX_POSTER_BYTES) {
    return localError('too_large', `poster is ${buf.length} bytes; limit is ${MAX_POSTER_BYTES}`);
  }
  const base = shareResourceUrl(opts.url, clean);
  if (!base) return localError('hosted_disabled', 'Hosted MCP URL is not configured (HOSTED_MCP_URL).');
  const auth = await hostedAuth(opts);
  if (!auth.ok) return auth;
  const put = await hostedFetch(`${base}/poster`, {
    method: 'PUT',
    token: auth.token,
    body: buf,
    contentType,
    headers: { 'Content-Length': String(buf.length) },
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });
  if (!put.ok) return put;
  const { res, body } = put;
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, status: res.status, error: parseErrorBody(res.status, body) };
  }
  return { ok: true, id: clean, status: res.status, poster_url: body?.poster_url ?? null, poster: body?.poster ?? null };
}

/**
 * DELETE /mcp-api/shares/:id. Same bearer as shareScreenshot.
 */
export async function deleteSharedScreenshot(id, opts = {}) {
  const clean = normalizeShareId(id);
  if (!clean) return localError('bad_id', 'share id is required');
  const endpoint = shareResourceUrl(opts.url, clean);
  if (!endpoint) {
    return localError('hosted_disabled', 'Hosted MCP URL is not configured (HOSTED_MCP_URL).');
  }
  const auth = await hostedAuth(opts);
  if (!auth.ok) return auth;
  const posted = await hostedFetch(endpoint, {
    method: 'DELETE',
    token: auth.token,
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });
  if (!posted.ok) return posted;
  const { res, body } = posted;
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, status: res.status, error: parseErrorBody(res.status, body) };
  }
  return { ok: true, id: clean, status: res.status, body };
}

async function hostedJson(method, endpoint, payload, opts) {
  if (!endpoint) return localError('hosted_disabled', 'Hosted MCP URL is not configured (HOSTED_MCP_URL).');
  const auth = await hostedAuth(opts);
  if (!auth.ok) return auth;
  const posted = await hostedFetch(endpoint, {
    method,
    token: auth.token,
    body: payload == null ? undefined : JSON.stringify(payload),
    contentType: payload == null ? undefined : 'application/json',
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });
  if (!posted.ok) return posted;
  const { res, body } = posted;
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, status: res.status, error: parseErrorBody(res.status, body) };
  }
  return { ok: true, status: res.status, body };
}

/** GET /mcp-api/shares/mine — your shares (plus galleries and tag counts). Optional tag / gallery filter. */
export async function listSharedScreenshots(input = {}, opts = {}) {
  const base = sharesSubUrl(opts.url, 'mine');
  if (!base) return hostedJson('GET', null, null, opts);
  const url = new URL(base);
  for (const key of ['tag', 'gallery', 'gallery_id', 'limit']) {
    if (input[key] != null && String(input[key]).trim()) url.searchParams.set(key, String(input[key]).trim());
  }
  return hostedJson('GET', url.toString(), null, opts);
}

/** PATCH /mcp-api/shares/:id — title / description / tags / gallery / project_id on one of your shares. */
export async function updateSharedScreenshot(input = {}, opts = {}) {
  const id = normalizeShareId(input.id);
  if (!id) return localError('bad_id', 'share id is required');
  const patch = {};
  for (const key of ['title', 'description', 'gallery', 'gallery_id', 'project_id']) {
    if (input[key] !== undefined) patch[key] = input[key];
  }
  if (input.tags !== undefined) patch.tags = normalizeTagList(input.tags);
  return hostedJson('PATCH', shareResourceUrl(opts.url, id), patch, opts);
}

export const GALLERY_TOOL_ACTIONS = Object.freeze(['list', 'items', 'create', 'rename', 'delete', 'share', 'unshare', 'add', 'remove']);

/** POST /mcp-api/shares/galleries — personal or studio-scoped gallery management. */
export async function manageScreenshotGalleries(input = {}, opts = {}) {
  const action = String(input.action || 'list');
  if (!GALLERY_TOOL_ACTIONS.includes(action)) {
    return localError('bad_action', `action must be one of ${GALLERY_TOOL_ACTIONS.join(', ')}`);
  }
  const body = { action };
  for (const key of ['scope', 'gallery_id', 'name', 'kind', 'org_id', 'project_id', 'project_name']) {
    if (input[key] != null && input[key] !== '') body[key] = input[key];
  }
  if (Array.isArray(input.ids)) body.ids = input.ids.map(String);
  return hostedJson('POST', sharesSubUrl(opts.url, 'galleries'), body, opts);
}

export function formatJsonToolResult(result, label) {
  if (!result?.ok) {
    return { content: [{ type: 'text', text: errorText(result) }], isError: true };
  }
  return { content: [{ type: 'text', text: `${label}\n${JSON.stringify(result.body ?? {})}` }] };
}

/** Tool content: one line with the public link, then the result object. No image bytes. */
export function formatShareToolResult(result) {
  if (!result?.ok) {
    return { content: [{ type: 'text', text: errorText(result) }], isError: true };
  }
  const payload = {
    url: result.url,
    id: result.id,
    expires_at: result.expires_at,
    width: result.width,
    height: result.height,
    local_path: result.local_path,
  };
  for (const key of ['page_url', 'title', 'description', 'gallery_id']) {
    if (result[key] != null && result[key] !== '') payload[key] = result[key];
  }
  if (Array.isArray(result.tags) && result.tags.length) payload.tags = result.tags;
  if (result.studio) payload.studio = result.studio;
  if (result.studio_error) payload.studio_error = result.studio_error;
  const shareLine = result.page_url ? `\nShare page (preview card for Discord / X / Reddit): ${result.page_url}` : '';
  const line = `Public link (anyone with this link can view it; it expires): ${result.url}${shareLine}`;
  return { content: [{ type: 'text', text: `${line}\n${JSON.stringify(payload)}` }] };
}

export function formatDeleteShareToolResult(result) {
  if (!result?.ok) {
    return { content: [{ type: 'text', text: errorText(result) }], isError: true };
  }
  const payload = { id: result.id };
  return {
    content: [{ type: 'text', text: `Deleted public screenshot share ${result.id}\n${JSON.stringify(payload)}` }],
  };
}

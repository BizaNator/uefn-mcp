// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Route worker for the platform digest manifest.
//   GET  /digest/latest                         public
//   GET  /digest/files/:name?v=Release-…        public download
//   PUT  /digest/objects/:version/:name         Bearer DIGEST_PUBLISH_TOKEN
//   POST /digest/publish                        Bearer — commits the manifest
//   POST /digest/refresh                        Bearer — enqueue a HYDRA job
//   GET  /digest/refresh                        Bearer — outbound poll (claim)
//   POST /digest/refresh/:jobId/result          Bearer — ack
//
// R2 binding DIGEST_BUCKET. Secret DIGEST_PUBLISH_TOKEN.
// This is not the knowledge-base worker: no Vectorize, no metering, no OAuth.

import {
  PLATFORM_FILES,
  PUBLISH_TOKEN_SECRET,
  SHA256_RE,
  VERSION_RE,
  compareRelease,
  isPlatformFile,
} from '../../../src/digest-release.js';

export {
  PLATFORM_FILES,
  PUBLISH_TOKEN_SECRET,
  VERSION_RE,
  compareRelease,
};

const LATEST_KEY = 'manifest/latest.json';
const PENDING_KEY = 'queue/pending.json';
const LAST_ERROR_KEY = 'queue/last-error.json';
const DEFAULT_MAX_BYTES = 80 * 1024 * 1024;
const DEFAULT_CLAIM_MS = 30 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 8;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

function fail(status, code, message) {
  return json({ ok: false, error: { code, message } }, status);
}

function pathOf(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  return { url, path };
}

function intEnv(env, name, fallback) {
  const raw = env && env[name];
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function publicBase(request, env) {
  const configured = env && env.DIGEST_PUBLIC_BASE ? String(env.DIGEST_PUBLIC_BASE).trim() : '';
  if (configured) return configured.replace(/\/$/, '');
  return new URL(request.url).origin;
}

function fileDownloadUrl(base, name, version) {
  const url = new URL(`/digest/files/${encodeURIComponent(name)}`, `${base}/`);
  url.searchParams.set('v', version);
  return url.toString();
}

function bearer(request) {
  const header = request.headers.get('authorization') || '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

function safeEqual(a, b) {
  const left = String(a);
  const right = String(b);
  const len = Math.max(left.length, right.length);
  let out = left.length ^ right.length;
  for (let i = 0; i < len; i++) {
    out |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return out === 0;
}

function authorize(request, env) {
  const expected = env && env[PUBLISH_TOKEN_SECRET] ? String(env[PUBLISH_TOKEN_SECRET]) : '';
  if (!expected.trim()) {
    return fail(503, 'publish_disabled', `${PUBLISH_TOKEN_SECRET} is not set`);
  }
  const got = bearer(request);
  if (!got || !safeEqual(got, expected)) {
    return fail(401, 'unauthorized', 'bearer token rejected');
  }
  return null;
}

function bucket(env) {
  const b = env && env.DIGEST_BUCKET;
  if (!b || typeof b.get !== 'function' || typeof b.put !== 'function') return null;
  return b;
}

async function readBody(request, maxBytes) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    const err = new Error(`body exceeds ${maxBytes} bytes`);
    err.code = 'too_large';
    throw err;
  }
  const buf = new Uint8Array(await request.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    const err = new Error(`body exceeds ${maxBytes} bytes`);
    err.code = 'too_large';
    throw err;
  }
  return buf;
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function readJsonKey(store, key) {
  const obj = await store.get(key);
  if (!obj) return null;
  const text = typeof obj.text === 'function' ? await obj.text() : '';
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function objectKey(version, name) {
  return `objects/${version}/${name}`;
}

function metaKey(version, name) {
  return `objects/${version}/${name}.json`;
}

function manifestFor(version, publishedAt, metas, base) {
  const files = {};
  for (const name of PLATFORM_FILES) {
    const meta = metas[name];
    files[name] = {
      sha256: meta.sha256,
      size: meta.size,
      url: fileDownloadUrl(base, name, version),
    };
  }
  return {
    ok: true,
    version,
    published_at: publishedAt,
    files,
  };
}

async function getLatest(request, env) {
  const store = bucket(env);
  if (!store) return fail(500, 'no_bucket', 'DIGEST_BUCKET is not bound');
  const manifest = await readJsonKey(store, LATEST_KEY);
  if (!manifest || !manifest.version) return fail(404, 'no_manifest', 'no digest has been published');
  return json(manifest);
}

async function getFile(request, env, name) {
  const store = bucket(env);
  if (!store) return fail(500, 'no_bucket', 'DIGEST_BUCKET is not bound');
  let fileName;
  try {
    fileName = decodeURIComponent(name);
  } catch {
    return fail(400, 'bad_name', 'file name is not decodable');
  }
  if (!isPlatformFile(fileName)) return fail(404, 'not_found', 'unknown digest file');
  const url = new URL(request.url);
  let version = url.searchParams.get('v') || '';
  if (!version) {
    const latest = await readJsonKey(store, LATEST_KEY);
    version = latest && latest.version ? latest.version : '';
  }
  if (!VERSION_RE.test(version)) return fail(404, 'not_found', 'unknown digest version');
  const obj = await store.get(objectKey(version, fileName));
  if (!obj) return fail(404, 'not_found', 'digest file is not published');
  const bytes = new Uint8Array(await obj.arrayBuffer());
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': String(bytes.byteLength),
      'cache-control': url.searchParams.get('v')
        ? 'public, max-age=31536000, immutable'
        : 'no-store',
      'x-digest-version': version,
    },
  });
}

async function putObject(request, env, version, name) {
  const denied = authorize(request, env);
  if (denied) return denied;
  const store = bucket(env);
  if (!store) return fail(500, 'no_bucket', 'DIGEST_BUCKET is not bound');
  let fileName;
  let rel;
  try {
    rel = decodeURIComponent(version);
    fileName = decodeURIComponent(name);
  } catch {
    return fail(400, 'bad_name', 'path is not decodable');
  }
  if (!VERSION_RE.test(rel)) return fail(400, 'bad_version', 'version must be Release-XX.YY-CL-N');
  if (!isPlatformFile(fileName)) return fail(400, 'bad_name', 'file must be Fortnite, Verse, or UnrealEngine .digest.verse');
  const claimed = (request.headers.get('x-digest-sha256') || '').trim().toLowerCase();
  if (!SHA256_RE.test(claimed)) return fail(400, 'bad_sha256', 'X-Digest-Sha256 must be 64 hex chars');
  const maxBytes = intEnv(env, 'DIGEST_MAX_BYTES', DEFAULT_MAX_BYTES);
  let bytes;
  try {
    bytes = await readBody(request, maxBytes);
  } catch (err) {
    if (err && err.code === 'too_large') return fail(413, 'too_large', err.message);
    throw err;
  }
  const actual = await sha256Hex(bytes);
  if (!safeEqual(actual, claimed)) {
    return fail(400, 'sha256_mismatch', 'body sha256 does not match X-Digest-Sha256');
  }
  await store.put(objectKey(rel, fileName), bytes, {
    httpMetadata: { contentType: 'text/plain; charset=utf-8' },
  });
  await store.put(metaKey(rel, fileName), JSON.stringify({
    sha256: actual,
    size: bytes.byteLength,
  }));
  return json({ ok: true, version: rel, name: fileName, sha256: actual, size: bytes.byteLength });
}

async function publish(request, env) {
  const denied = authorize(request, env);
  if (denied) return denied;
  const store = bucket(env);
  if (!store) return fail(500, 'no_bucket', 'DIGEST_BUCKET is not bound');
  let body = {};
  const text = await request.text();
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return fail(400, 'bad_json', 'publish body must be JSON');
    }
  }
  const version = body && body.version ? String(body.version) : '';
  if (!VERSION_RE.test(version)) return fail(400, 'bad_version', 'version must be Release-XX.YY-CL-N');
  const metas = {};
  for (const name of PLATFORM_FILES) {
    const meta = await readJsonKey(store, metaKey(version, name));
    if (!meta || !SHA256_RE.test(meta.sha256 || '') || !Number.isFinite(Number(meta.size))) {
      return fail(400, 'incomplete', `missing staged ${name} for ${version}`);
    }
    metas[name] = { sha256: meta.sha256, size: Number(meta.size) };
  }
  const current = await readJsonKey(store, LATEST_KEY);
  if (current && current.version && VERSION_RE.test(current.version) && !body.force) {
    const cmp = compareRelease(version, current.version);
    if (cmp < 0) {
      return fail(409, 'older_version', `refusing to replace ${current.version} with ${version}`);
    }
    if (cmp === 0 && current.files) {
      const same = PLATFORM_FILES.every((name) => current.files[name]
        && current.files[name].sha256 === metas[name].sha256
        && Number(current.files[name].size) === metas[name].size);
      if (same) {
        return json({ ...current, unchanged: true });
      }
    }
  }
  const publishedAt = body.published_at && !Number.isNaN(Date.parse(body.published_at))
    ? new Date(body.published_at).toISOString()
    : new Date().toISOString();
  const manifest = manifestFor(version, publishedAt, metas, publicBase(request, env));
  await store.put(`manifests/${version}.json`, JSON.stringify(manifest));
  await store.put(LATEST_KEY, JSON.stringify(manifest));
  return json(manifest);
}

async function enqueueRefresh(request, env) {
  const denied = authorize(request, env);
  if (denied) return denied;
  const store = bucket(env);
  if (!store) return fail(500, 'no_bucket', 'DIGEST_BUCKET is not bound');
  let body = {};
  const text = await request.text();
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return fail(400, 'bad_json', 'refresh body must be JSON');
    }
  }
  const pending = await readJsonKey(store, PENDING_KEY);
  if (pending && pending.job_id) {
    return json({ ok: true, queued: true, existing: true, job_id: pending.job_id, reason: pending.reason || null });
  }
  const job = {
    job_id: crypto.randomUUID(),
    reason: body.reason ? String(body.reason).slice(0, 200) : 'refresh',
    source: body.source ? String(body.source).slice(0, 200) : null,
    requested_at: new Date().toISOString(),
    attempts: 0,
    claimed_at: null,
    claim_expires_at: null,
  };
  await store.put(PENDING_KEY, JSON.stringify(job));
  return json({ ok: true, queued: true, existing: false, job_id: job.job_id, reason: job.reason }, 202);
}

function claimExpired(job, now) {
  if (!job || !job.claimed_at) return true;
  const exp = Date.parse(job.claim_expires_at || '');
  return !Number.isFinite(exp) || exp <= now;
}

async function pollRefresh(request, env) {
  const denied = authorize(request, env);
  if (denied) return denied;
  const store = bucket(env);
  if (!store) return fail(500, 'no_bucket', 'DIGEST_BUCKET is not bound');
  const job = await readJsonKey(store, PENDING_KEY);
  if (!job || !job.job_id) return new Response(null, { status: 204 });
  const now = Date.now();
  if (!claimExpired(job, now)) return new Response(null, { status: 204 });
  const ttl = intEnv(env, 'DIGEST_REFRESH_CLAIM_MS', DEFAULT_CLAIM_MS);
  job.claimed_at = new Date(now).toISOString();
  job.claim_expires_at = new Date(now + ttl).toISOString();
  job.attempts = Number(job.attempts || 0) + 1;
  await store.put(PENDING_KEY, JSON.stringify(job));
  return json({
    job_id: job.job_id,
    reason: job.reason || null,
    source: job.source || null,
    requested_at: job.requested_at || null,
    attempt: job.attempts,
  });
}

async function finishRefresh(request, env, jobId) {
  const denied = authorize(request, env);
  if (denied) return denied;
  const store = bucket(env);
  if (!store) return fail(500, 'no_bucket', 'DIGEST_BUCKET is not bound');
  let id;
  try {
    id = decodeURIComponent(jobId);
  } catch {
    return fail(400, 'bad_job', 'job id is not decodable');
  }
  const job = await readJsonKey(store, PENDING_KEY);
  if (!job || job.job_id !== id) return fail(404, 'no_job', 'refresh job is not pending');
  let body = {};
  const text = await request.text();
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return fail(400, 'bad_json', 'result body must be JSON');
    }
  }
  if (body.ok === true) {
    if (typeof store.delete === 'function') await store.delete(PENDING_KEY);
    else await store.put(PENDING_KEY, '');
    return json({ ok: true, cleared: true, job_id: id, version: body.version || null });
  }
  const maxAttempts = intEnv(env, 'DIGEST_REFRESH_MAX_ATTEMPTS', DEFAULT_MAX_ATTEMPTS);
  const attempts = Number(job.attempts || 1);
  const error = body.error ? String(body.error).slice(0, 500) : 'refresh failed';
  if (attempts >= maxAttempts) {
    await store.put(LAST_ERROR_KEY, JSON.stringify({
      job_id: id,
      error,
      attempts,
      failed_at: new Date().toISOString(),
    }));
    if (typeof store.delete === 'function') await store.delete(PENDING_KEY);
    else await store.put(PENDING_KEY, '');
    return json({ ok: true, cleared: true, dead: true, job_id: id, attempts });
  }
  job.claimed_at = null;
  job.claim_expires_at = null;
  job.last_error = error;
  await store.put(PENDING_KEY, JSON.stringify(job));
  return json({ ok: true, cleared: false, retry: true, job_id: id, attempts });
}

export async function handleDigestRequest(request, env) {
  const { path } = pathOf(request);
  const method = request.method.toUpperCase();
  try {
    if (method === 'GET' && path === '/digest/latest') return await getLatest(request, env);
    if (method === 'GET' && path.startsWith('/digest/files/')) {
      return await getFile(request, env, path.slice('/digest/files/'.length));
    }
    const objectMatch = path.match(/^\/digest\/objects\/([^/]+)\/([^/]+)$/);
    if (method === 'PUT' && objectMatch) return await putObject(request, env, objectMatch[1], objectMatch[2]);
    if (method === 'POST' && path === '/digest/publish') return await publish(request, env);
    if (method === 'POST' && path === '/digest/refresh') return await enqueueRefresh(request, env);
    if (method === 'GET' && path === '/digest/refresh') return await pollRefresh(request, env);
    const resultMatch = path.match(/^\/digest\/refresh\/([^/]+)\/result$/);
    if (method === 'POST' && resultMatch) return await finishRefresh(request, env, resultMatch[1]);
    return fail(404, 'not_found', `${method} ${path} is not a digest route`);
  } catch (err) {
    return fail(500, 'internal', err && err.message ? err.message : 'internal error');
  }
}

export default {
  fetch(request, env) {
    return handleDigestRequest(request, env);
  },
};

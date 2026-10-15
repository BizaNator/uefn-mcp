import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'crypto';
import { handleDigestRequest, PUBLISH_TOKEN_SECRET } from '../workers/digest-manifest/src/index.js';
import { compareRelease } from '../src/digest-release.js';

const TOKEN = 'test-publish-token';

function memoryBucket() {
  const objects = new Map();
  return {
    objects,
    async put(key, value) {
      const buf = typeof value === 'string' ? Buffer.from(value) : Buffer.from(value);
      objects.set(key, buf);
    },
    async get(key) {
      const buf = objects.get(key);
      if (!buf) return null;
      return {
        size: buf.length,
        async text() { return buf.toString('utf8'); },
        async arrayBuffer() {
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      };
    },
    async delete(key) { objects.delete(key); },
  };
}

function env(extra = {}) {
  return {
    DIGEST_BUCKET: memoryBucket(),
    [PUBLISH_TOKEN_SECRET]: TOKEN,
    DIGEST_PUBLIC_BASE: 'https://uefnmcp.com',
    ...extra,
  };
}

function digestText(name, version) {
  return `# Generated from build: ++Fortnite+${version}\n${name}Pack<public> := module {}\n`;
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

async function call(state, method, path, { token = TOKEN, body, headers = {} } = {}) {
  const hdrs = new Headers(headers);
  if (token) hdrs.set('authorization', `Bearer ${token}`);
  const init = { method, headers: hdrs };
  if (body != null && method !== 'GET' && method !== 'HEAD') init.body = body;
  const res = await handleDigestRequest(new Request(`https://uefnmcp.com${path}`, init), state);
  const text = await res.text();
  let json = null;
  if (text) {
    try { json = JSON.parse(text); } catch { json = null; }
  }
  return { status: res.status, json, text, headers: res.headers };
}

const FILES = ['Fortnite.digest.verse', 'Verse.digest.verse', 'UnrealEngine.digest.verse'];

async function stage(state, version, texts) {
  for (const name of FILES) {
    const text = texts[name];
    const res = await call(state, 'PUT', `/digest/objects/${version}/${name}`, {
      body: text,
      headers: { 'x-digest-sha256': sha256(text) },
    });
    assert.equal(res.status, 200, res.text);
  }
}

describe('digest manifest worker', () => {
  it('compares release versions numerically', () => {
    assert.equal(compareRelease('Release-41.30-CL-1', 'Release-41.30-CL-2'), -1);
    assert.equal(compareRelease('Release-41.30-CL-56430492', 'Release-42.10-CL-1'), -1);
    assert.equal(compareRelease('Release-42.0-CL-1', 'Release-42.00-CL-1'), 0);
    assert.equal(compareRelease('Release-42.30-CL-9', 'Release-42.30-CL-9'), 0);
  });

  it('GET /digest/latest is public and 404 before the first publish', async () => {
    const state = env();
    const res = await call(state, 'GET', '/digest/latest', { token: null });
    assert.equal(res.status, 404);
    assert.equal(res.json.error.code, 'no_manifest');
  });

  it('rejects publish without the bearer and when the secret is unset', async () => {
    const open = env();
    const denied = await call(open, 'POST', '/digest/publish', {
      token: 'nope',
      body: JSON.stringify({ version: 'Release-42.30-CL-1' }),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(denied.status, 401);
    const disabled = env({ [PUBLISH_TOKEN_SECRET]: '' });
    const closed = await call(disabled, 'POST', '/digest/publish', {
      token: TOKEN,
      body: JSON.stringify({ version: 'Release-42.30-CL-1' }),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(closed.status, 503);
    assert.equal(closed.json.error.code, 'publish_disabled');
  });

  it('does not store a body whose sha256 does not match', async () => {
    const state = env();
    const version = 'Release-42.30-CL-9';
    const text = digestText('Fortnite', version);
    const res = await call(state, 'PUT', `/digest/objects/${version}/Fortnite.digest.verse`, {
      body: text,
      headers: { 'x-digest-sha256': sha256('other') },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'sha256_mismatch');
    assert.equal(state.DIGEST_BUCKET.objects.has(`objects/${version}/Fortnite.digest.verse`), false);
  });

  it('publishes three files and serves version, sha256, size, published_at, and a download URL', async () => {
    const state = env();
    const version = 'Release-42.30-CL-57819926';
    const texts = Object.fromEntries(FILES.map((name) => [name, digestText(name, version)]));
    await stage(state, version, texts);
    const incomplete = await call(state, 'POST', '/digest/publish', {
      body: JSON.stringify({ version: 'Release-42.30-CL-1' }),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(incomplete.status, 400);
    assert.equal(incomplete.json.error.code, 'incomplete');

    const published = await call(state, 'POST', '/digest/publish', {
      body: JSON.stringify({ version, published_at: '2026-10-15T03:00:00.000Z' }),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(published.status, 200);
    assert.equal(published.json.version, version);
    assert.equal(published.json.published_at, '2026-10-15T03:00:00.000Z');
    for (const name of FILES) {
      assert.equal(published.json.files[name].sha256, sha256(texts[name]));
      assert.equal(published.json.files[name].size, Buffer.byteLength(texts[name]));
      assert.equal(
        published.json.files[name].url,
        `https://uefnmcp.com/digest/files/${name}?v=${version}`,
      );
    }
    const latest = await call(state, 'GET', '/digest/latest', { token: null });
    assert.equal(latest.json.version, version);
    const file = await call(state, 'GET', `/digest/files/Fortnite.digest.verse?v=${version}`, { token: null });
    assert.equal(file.status, 200);
    assert.equal(file.text, texts['Fortnite.digest.verse']);
  });

  it('refuses an older version and keeps the current manifest', async () => {
    const state = env();
    const newer = 'Release-42.30-CL-20';
    const older = 'Release-41.30-CL-56430492';
    await stage(state, newer, Object.fromEntries(FILES.map((name) => [name, digestText(name, newer)])));
    await stage(state, older, Object.fromEntries(FILES.map((name) => [name, digestText(name, older)])));
    const first = await call(state, 'POST', '/digest/publish', {
      body: JSON.stringify({ version: newer }),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(first.status, 200);
    const back = await call(state, 'POST', '/digest/publish', {
      body: JSON.stringify({ version: older }),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(back.status, 409);
    assert.equal(back.json.error.code, 'older_version');
    const latest = await call(state, 'GET', '/digest/latest', { token: null });
    assert.equal(latest.json.version, newer);
  });

  it('queues one refresh, claims it once, and clears it on success', async () => {
    const state = env();
    const queued = await call(state, 'POST', '/digest/refresh', {
      body: JSON.stringify({ reason: 'epic-release', source: 'release-update' }),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(queued.status, 202);
    const again = await call(state, 'POST', '/digest/refresh', {
      body: JSON.stringify({ reason: 'again' }),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(again.json.existing, true);
    assert.equal(again.json.job_id, queued.json.job_id);
    const claimed = await call(state, 'GET', '/digest/refresh');
    assert.equal(claimed.status, 200);
    assert.equal(claimed.json.job_id, queued.json.job_id);
    assert.equal(claimed.json.reason, 'epic-release');
    const busy = await call(state, 'GET', '/digest/refresh');
    assert.equal(busy.status, 204);
    const done = await call(state, 'POST', `/digest/refresh/${claimed.json.job_id}/result`, {
      body: JSON.stringify({ ok: true, version: 'Release-42.30-CL-20' }),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(done.json.cleared, true);
    const idle = await call(state, 'GET', '/digest/refresh');
    assert.equal(idle.status, 204);
  });

  it('rejects path traversal and a non-release version', async () => {
    const state = env();
    const badName = await call(state, 'PUT', '/digest/objects/Release-42.30-CL-1/../secret', {
      body: 'x',
      headers: { 'x-digest-sha256': sha256('x') },
    });
    assert.equal(badName.status, 404);
    const badVersion = await call(state, 'PUT', '/digest/objects/not-a-release/Fortnite.digest.verse', {
      body: 'x',
      headers: { 'x-digest-sha256': sha256('x') },
    });
    assert.equal(badVersion.status, 400);
    assert.equal(badVersion.json.error.code, 'bad_version');
  });
});

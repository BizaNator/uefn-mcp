import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { spawn, spawnSync } from 'child_process';
import { handleDigestRequest, PUBLISH_TOKEN_SECRET } from '../workers/digest-manifest/src/index.js';
import { compareRelease } from '../src/digest-release.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const py = process.platform === 'win32' ? 'python' : 'python3';
const TOKEN = 'hydra-token';

function memoryBucket() {
  const objects = new Map();
  return {
    objects,
    async put(key, value) {
      objects.set(key, typeof value === 'string' ? Buffer.from(value) : Buffer.from(value));
    },
    async get(key) {
      const buf = objects.get(key);
      if (!buf) return null;
      return {
        async text() { return buf.toString('utf8'); },
        async arrayBuffer() {
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      };
    },
    async delete(key) { objects.delete(key); },
  };
}

function listenWorker(state) {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (value == null) continue;
          headers.set(key, Array.isArray(value) ? value.join(', ') : value);
        }
        const init = { method: req.method, headers };
        if (body.length && req.method !== 'GET' && req.method !== 'HEAD') init.body = body;
        const response = await handleDigestRequest(new Request(`http://127.0.0.1${req.url}`, init), state);
        const out = Buffer.from(await response.arrayBuffer());
        const rh = {};
        response.headers.forEach((value, key) => { rh[key] = value; });
        res.writeHead(response.status, rh);
        res.end(out);
      } catch (err) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(String(err && err.stack || err));
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function writeDigests(dir, version) {
  for (const stem of ['Fortnite', 'Verse', 'UnrealEngine']) {
    const folder = join(dir, stem);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, `${stem}.digest.verse`),
      `# Generated from build: ++Fortnite+${version}\n${stem}Pack<public> := module {}\n`,
    );
  }
}

function runPy(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(py, [join(ROOT, 'client', 'digest_publish.py'), ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

describe('HYDRA digest publish', () => {
  it('matches the worker release ordering', () => {
    const r = spawnSync(py, ['-c', [
      'import sys',
      'sys.path.insert(0, "client")',
      'from digest_publish import compare_release',
      'pairs = [("Release-41.30-CL-1","Release-41.30-CL-2"),("Release-41.30-CL-9","Release-42.0-CL-1"),("Release-42.0-CL-1","Release-42.00-CL-1")]',
      'print(" ".join(str(compare_release(a, b)) for a, b in pairs))',
    ].join('\n')], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const parts = r.stdout.trim().split(/\s+/).map(Number);
    const expected = [
      compareRelease('Release-41.30-CL-1', 'Release-41.30-CL-2'),
      compareRelease('Release-41.30-CL-9', 'Release-42.0-CL-1'),
      compareRelease('Release-42.0-CL-1', 'Release-42.00-CL-1'),
    ];
    assert.deepEqual(parts, expected);
  });

  it('fail-closed when DIGEST_PUBLISH_TOKEN is empty', async () => {
    const r = await runPy(['publish'], {
      ...process.env,
      DIGEST_PUBLISH_URL: 'http://127.0.0.1:9',
      DIGEST_PUBLISH_TOKEN: '',
      UEFN_INSTALL_VERSION: '',
    });
    assert.equal(r.status, 2);
    assert.match(`${r.stdout}${r.stderr}`, /DIGEST_PUBLISH_TOKEN/);
  });

  it('publishes the installed digests through the worker', async () => {
    const state = {
      DIGEST_BUCKET: memoryBucket(),
      [PUBLISH_TOKEN_SECRET]: TOKEN,
    };
    const { server, port } = await listenWorker(state);
    const dir = mkdtempSync(join(tmpdir(), 'uefn-hydra-'));
    const empty = join(dir, 'manifests');
    mkdirSync(empty);
    writeDigests(join(dir, 'digests'), 'Release-42.30-CL-20');
    try {
      const r = await runPy([
        '--base-url', `http://127.0.0.1:${port}`,
        '--token', TOKEN,
        '--digest-dir', join(dir, 'digests'),
        '--manifests-dir', empty,
        'publish',
      ], { ...process.env, UEFN_INSTALL_VERSION: '', EPIC_MANIFESTS_DIR: empty });
      assert.equal(r.status, 0, r.stderr || r.stdout);
      const doc = JSON.parse(r.stdout);
      assert.equal(doc.version, 'Release-42.30-CL-20');
      assert.equal(doc.files['Fortnite.digest.verse'].size > 0, true);
      const latest = await handleDigestRequest(new Request(`http://127.0.0.1:${port}/digest/latest`), state);
      const manifest = await latest.json();
      assert.equal(manifest.version, 'Release-42.30-CL-20');
      assert.match(manifest.files['Verse.digest.verse'].url, /\/digest\/files\/Verse\.digest\.verse\?v=Release-42\.30-CL-20/);
    } finally {
      server.close();
    }
  });

  it('does not publish when the digest is behind the installed build', async () => {
    const state = {
      DIGEST_BUCKET: memoryBucket(),
      [PUBLISH_TOKEN_SECRET]: TOKEN,
    };
    const { server, port } = await listenWorker(state);
    const dir = mkdtempSync(join(tmpdir(), 'uefn-hydra-behind-'));
    const manifests = join(dir, 'manifests');
    mkdirSync(manifests);
    writeFileSync(join(manifests, 'studio.item'), JSON.stringify({
      AppName: 'Fortnite_Studio',
      AppVersionString: '++Fortnite+Release-42.30-CL-99',
    }));
    writeDigests(join(dir, 'digests'), 'Release-41.30-CL-56430492');
    try {
      const r = await runPy([
        '--base-url', `http://127.0.0.1:${port}`,
        '--token', TOKEN,
        '--digest-dir', join(dir, 'digests'),
        '--manifests-dir', manifests,
        'publish',
      ], { ...process.env, UEFN_INSTALL_VERSION: '' });
      assert.equal(r.status, 3, r.stdout);
      const doc = JSON.parse(r.stdout);
      assert.equal(doc.code, 'digest_behind_install');
      assert.equal(state.DIGEST_BUCKET.objects.has('manifest/latest.json'), false);
    } finally {
      server.close();
    }
  });

  it('claims an outbound refresh job and publishes', async () => {
    const state = {
      DIGEST_BUCKET: memoryBucket(),
      [PUBLISH_TOKEN_SECRET]: TOKEN,
    };
    const { server, port } = await listenWorker(state);
    const dir = mkdtempSync(join(tmpdir(), 'uefn-hydra-poll-'));
    const empty = join(dir, 'manifests');
    mkdirSync(empty);
    writeDigests(join(dir, 'digests'), 'Release-42.30-CL-21');
    const queued = await handleDigestRequest(new Request(`http://127.0.0.1:${port}/digest/refresh`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'epic-release', source: 'release-update' }),
    }), state);
    assert.equal(queued.status, 202);
    try {
      const r = await runPy([
        '--base-url', `http://127.0.0.1:${port}`,
        '--token', TOKEN,
        '--digest-dir', join(dir, 'digests'),
        '--manifests-dir', empty,
        'poll-once',
      ], { ...process.env, UEFN_INSTALL_VERSION: '', EPIC_MANIFESTS_DIR: empty });
      assert.equal(r.status, 0, r.stderr || r.stdout);
      const doc = JSON.parse(r.stdout);
      assert.equal(doc.claimed, true);
      assert.equal(doc.version, 'Release-42.30-CL-21');
      const latest = await handleDigestRequest(new Request(`http://127.0.0.1:${port}/digest/latest`), state);
      assert.equal((await latest.json()).version, 'Release-42.30-CL-21');
      const idle = await handleDigestRequest(new Request(`http://127.0.0.1:${port}/digest/refresh`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      }), state);
      assert.equal(idle.status, 204);
    } finally {
      server.close();
    }
  });

  it('registers the weekly task only with /register and never ONSTART', () => {
    const cmd = readFileSync(join(ROOT, 'client', 'register_digest_refresh_task.cmd'), 'utf8');
    assert.match(cmd, /\/register/);
    assert.match(cmd, /UEFN-Digest-Refresh/);
    assert.match(cmd, /\/SC WEEKLY/);
    assert.match(cmd, /\/D THU/);
    assert.doesNotMatch(cmd, /ONSTART/);
    const createAt = cmd.indexOf('schtasks /Create');
    const gateAt = cmd.indexOf('/register');
    assert.ok(gateAt > 0 && gateAt < createAt);
    const remover = readFileSync(join(ROOT, 'client', 'remove_scheduled_tasks.cmd'), 'utf8');
    assert.match(remover, /UEFN-Digest-Refresh/);
  });
});

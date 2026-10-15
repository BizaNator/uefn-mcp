import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'crypto';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import {
  allowedDownloadUrl,
  planSync,
  readDigestSyncReport,
  runDigestSync,
} from '../src/digest-sync.js';
import { clientStatus } from '../src/client-status.js';
import { PLATFORM_FILES } from '../src/digest-release.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const py = process.platform === 'win32' ? 'python' : 'python3';

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function bodyFor(name, version) {
  return `# Generated from build: ++Fortnite+${version}\n${name}Pack<public> := module {}\n`;
}

function bundle(version, mutate) {
  const files = {};
  for (const name of PLATFORM_FILES) {
    let text = bodyFor(name.split('.')[0], version);
    if (mutate) text = mutate(name, text);
    const buf = Buffer.from(text);
    files[name] = {
      text,
      sha256: sha256(buf),
      size: buf.length,
      url: `http://127.0.0.1/digest/files/${name}?v=${encodeURIComponent(version)}`,
    };
  }
  const manifest = {
    ok: true,
    version,
    published_at: '2026-10-15T03:00:00.000Z',
    files: Object.fromEntries(PLATFORM_FILES.map((name) => [name, {
      sha256: files[name].sha256,
      size: files[name].size,
      url: files[name].url,
    }])),
  };
  return { files, manifest };
}

function fetchOf(pack, { fail, badFile } = {}) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    if (fail) throw new TypeError('fetch failed');
    if (String(url).includes('/digest/latest')) {
      return new Response(JSON.stringify(pack.manifest), { status: 200 });
    }
    const name = PLATFORM_FILES.find((n) => String(url).includes(n));
    if (!name) return new Response('missing', { status: 404 });
    const text = badFile === name ? 'not-the-digest' : pack.files[name].text;
    return new Response(text, { status: 200 });
  };
  return { fetch, calls };
}

function indexedOk() {
  return {
    ok: true,
    index: {
      platform: {
        Fortnite: { ok: true },
        Verse: { ok: true },
        UnrealEngine: { ok: true },
      },
    },
  };
}

describe('client digest sync', () => {
  it('plans a download only when the manifest is newer or the sha256 differs', () => {
    const remote = {
      'Fortnite.digest.verse': { sha256: 'aa' },
      'Verse.digest.verse': { sha256: 'bb' },
      'UnrealEngine.digest.verse': { sha256: 'cc' },
    };
    assert.equal(planSync({
      appliedVersion: 'Release-41.30-CL-1',
      remoteVersion: 'Release-42.30-CL-2',
      remoteFiles: remote,
    }), 'download');
    assert.equal(planSync({
      editorVersion: 'Release-42.30-CL-9',
      remoteVersion: 'Release-42.10-CL-1',
      remoteFiles: remote,
    }), 'keep-newer-local');
    assert.equal(planSync({
      appliedVersion: 'Release-42.30-CL-2',
      remoteVersion: 'Release-42.30-CL-2',
      appliedFiles: remote,
      remoteFiles: remote,
    }), 'current');
    assert.equal(planSync({
      appliedVersion: 'Release-42.30-CL-2',
      remoteVersion: 'Release-42.30-CL-2',
      appliedFiles: { ...remote, 'Verse.digest.verse': { sha256: 'ff' } },
      remoteFiles: remote,
    }), 'download');
  });

  it('rejects a non-https download when the manifest itself is https', () => {
    assert.equal(allowedDownloadUrl('https://cdn.example/a', 'https://uefnmcp.com/digest/latest'), true);
    assert.equal(allowedDownloadUrl('http://169.254.169.254/', 'https://uefnmcp.com/digest/latest'), false);
    assert.equal(allowedDownloadUrl('file:///etc/passwd', 'http://127.0.0.1/digest/latest'), false);
    assert.equal(allowedDownloadUrl('http://127.0.0.1/digest/files/Fortnite.digest.verse', 'http://127.0.0.1/digest/latest'), true);
  });

  it('downloads, verifies, swaps, and reindexes without blocking the caller', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-digest-sync-'));
    const version = 'Release-42.30-CL-20';
    const pack = bundle(version);
    const { fetch, calls } = fetchOf(pack);
    let indexed = 0;
    const pending = runDigestSync({
      cacheDir: dir,
      manifestUrl: 'http://127.0.0.1/digest/latest',
      fetch,
      probeEditor: false,
      db: join(dir, 'digest.sqlite'),
      project: 'SyncProj',
      verseProjectDir: join(dir, 'verse'),
      reindex: async (opts) => {
        indexed += 1;
        assert.equal(opts.digestCache, '');
        assert.equal(opts.noSettle, true);
        assert.ok(opts.digestDir.startsWith(dir));
        return indexedOk();
      },
    });
    assert.equal(existsSync(join(dir, 'state.json')), false);
    const report = await pending;
    assert.equal(indexed, 1);
    assert.equal(report.health_check.phase, 'updated');
    assert.equal(report.health_check.ok, true);
    assert.equal(report.health_check.version, version);
    assert.equal(report.get_snapshot.version, version);
    assert.equal(report.get_snapshot.files['Fortnite.digest.verse'].sha256, pack.files['Fortnite.digest.verse'].sha256);
    assert.equal(report.get_snapshot.published_at, '2026-10-15T03:00:00.000Z');
    const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
    assert.equal(state.active, true);
    assert.equal(readFileSync(state.files['Verse.digest.verse'].path, 'utf8'), pack.files['Verse.digest.verse'].text);
    assert.ok(calls.some((url) => url.includes('/digest/latest')));
  });

  it('keeps the previous digest when a sha256 does not match', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-digest-sync-'));
    const previous = {
      active: true,
      version: 'Release-41.30-CL-56430492',
      published_at: '2026-08-30T00:00:00.000Z',
      appliedAt: '2026-08-30T00:00:00.000Z',
      files: {
        'Fortnite.digest.verse': { sha256: '11', size: 1, path: join(dir, 'old', 'Fortnite.digest.verse') },
        'Verse.digest.verse': { sha256: '22', size: 1, path: join(dir, 'old', 'Verse.digest.verse') },
        'UnrealEngine.digest.verse': { sha256: '33', size: 1, path: join(dir, 'old', 'UnrealEngine.digest.verse') },
      },
    };
    mkdirSync(join(dir, 'old'), { recursive: true });
    writeFileSync(join(dir, 'state.json'), `${JSON.stringify(previous)}\n`);
    const before = readFileSync(join(dir, 'state.json'), 'utf8');
    const pack = bundle('Release-42.30-CL-20');
    const { fetch } = fetchOf(pack, { badFile: 'Verse.digest.verse' });
    let indexed = 0;
    const report = await runDigestSync({
      cacheDir: dir,
      manifestUrl: 'http://127.0.0.1/digest/latest',
      fetch,
      probeEditor: false,
      reindex: async () => { indexed += 1; return indexedOk(); },
    });
    assert.equal(indexed, 0);
    assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), before);
    assert.equal(report.health_check.phase, 'kept-previous');
    assert.equal(report.health_check.ok, false);
    assert.equal(report.health_check.keptPrevious, true);
    assert.equal(report.get_snapshot.version, 'Release-41.30-CL-56430492');
    assert.match(report.health_check.lastError, /sha256 mismatch|size/);
  });

  it('stays on the old digest when the manifest is unreachable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-digest-sync-'));
    const { fetch } = fetchOf(bundle('Release-42.30-CL-1'), { fail: true });
    const report = await runDigestSync({
      cacheDir: dir,
      manifestUrl: 'http://127.0.0.1/digest/latest',
      fetch,
      probeEditor: false,
      reindex: async () => { throw new Error('should not index'); },
    });
    assert.equal(report.health_check.phase, 'offline');
    assert.equal(report.health_check.offline, true);
    assert.equal(existsSync(join(dir, 'state.json')), false);
    assert.equal(report.get_snapshot.version, null);
  });

  it('does not replace a newer local editor build', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-digest-sync-'));
    const pack = bundle('Release-42.10-CL-2');
    const { fetch, calls } = fetchOf(pack);
    const report = await runDigestSync({
      cacheDir: dir,
      manifestUrl: 'http://127.0.0.1/digest/latest',
      fetch,
      inspectLocal: async () => ({
        state: null,
        editorVersion: 'Release-42.30-CL-9',
        editorFiles: null,
      }),
      reindex: async () => { throw new Error('should not index'); },
    });
    assert.equal(report.health_check.phase, 'keep-newer-local');
    assert.equal(calls.length, 1);
    assert.equal(existsSync(join(dir, 'state.json')), false);
  });

  it('reports health_check and get_snapshot from client_status', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-digest-sync-'));
    const version = 'Release-42.30-CL-20';
    const pack = bundle(version);
    mkdirSync(join(dir, 'versions'), { recursive: true });
    const files = {};
    for (const name of PLATFORM_FILES) {
      const path = join(dir, 'versions', name);
      writeFileSync(path, pack.files[name].text);
      files[name] = { sha256: pack.files[name].sha256, size: pack.files[name].size, path };
    }
    writeFileSync(join(dir, 'state.json'), `${JSON.stringify({
      active: true,
      version,
      published_at: pack.manifest.published_at,
      appliedAt: '2026-10-15T03:01:00.000Z',
      files,
    })}\n`);
    writeFileSync(join(dir, 'check.json'), `${JSON.stringify({
      lastCheckAt: '2026-10-15T03:01:00.000Z',
      lastResult: 'updated',
      lastError: null,
      remoteVersion: version,
    })}\n`);
    const direct = readDigestSyncReport({ cacheDir: dir, env: {} });
    assert.equal(direct.health_check.version, version);
    assert.equal(direct.get_snapshot.files['Fortnite.digest.verse'].size, pack.files['Fortnite.digest.verse'].size);
    const status = await clientStatus({
      digestCacheDir: dir,
      env: {},
      repoRoot: ROOT,
      project: '',
    });
    assert.equal(status.digestSync.health_check.version, version);
    assert.equal(status.digestSync.get_snapshot.published_at, pack.manifest.published_at);
  });

  it('prefers the verified cache over a stale editor digest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-digest-cache-'));
    const editor = join(dir, 'editor');
    const cache = join(dir, 'cache');
    const versionDir = join(cache, 'versions', 'Release-42.30-CL-9-abc');
    mkdirSync(versionDir, { recursive: true });
    const files = {};
    for (const stem of ['Fortnite', 'Verse', 'UnrealEngine']) {
      const legacy = join(editor, stem);
      mkdirSync(legacy, { recursive: true });
      writeFileSync(join(legacy, `${stem}.digest.verse`), `# Generated from build: ++Fortnite+Release-41.30-CL-1\nOld${stem}<public> := module {}\n`);
      const fresh = join(versionDir, `${stem}.digest.verse`);
      writeFileSync(fresh, `# Generated from build: ++Fortnite+Release-42.30-CL-9\nNew${stem}<public> := module {}\n`);
      files[`${stem}.digest.verse`] = { sha256: 'abc', size: 1, path: fresh };
    }
    writeFileSync(join(cache, 'state.json'), `${JSON.stringify({ active: true, version: 'Release-42.30-CL-9', files })}\n`);
    const r = spawnSync(py, [
      join(ROOT, 'client', 'local_digest_db.py'),
      '--digest-dir', editor,
      '--platform-cache', cache,
      '--no-settle',
      'discover',
    ], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const json = JSON.parse(r.stdout);
    assert.equal(json.platform_layout.Fortnite, 'synced');
    assert.match(json.platform.Fortnite, /Release-42\.30-CL-9/);
    assert.doesNotMatch(json.platform.Verse, /editor/);
  });
});

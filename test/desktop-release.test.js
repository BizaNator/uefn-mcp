import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { latestJson } from '../desktop/scripts/make-latest.mjs';
import { channelOf, feedUrl, publish } from '../desktop/scripts/publish.mjs';
import { releaseBundle } from '../desktop/scripts/release-bundle.mjs';

const version = '0.2.1-alpha.7';
const installer = `UEFNMCP_${version}_x64-setup.exe`;
const base = 'https://uefnmcp.com/download/desktop/';
const url = base + 'alpha/' + installer;
const alpha = base + 'alpha/latest.json';
const bytes = Buffer.from('synthetic fixture installer');
const signature = 'dGVzdA==';
const feed = latestJson({ version, installer, signature, now: new Date(0) });
const read = path => path.endsWith('latest.json') ? JSON.stringify(feed) : bytes;

test('channel grammar agrees with independent Site feeds and rejects unsupported versions', () => {
  assert.equal(channelOf('0.2.1'), 'release');
  assert.equal(channelOf('0.2.1-beta.0'), 'beta');
  assert.equal(channelOf(version), 'alpha');
  assert.equal(feedUrl('release'), base + 'latest.json');
  assert.equal(feedUrl('beta'), base + 'beta/latest.json');
  assert.equal(feed.platforms['windows-x86_64'].url, url);
  for (const bad of ['0.2.01', '0.2.1-preview.1', '0.2.1-beta.01', '0.2.1+local', '0.2.1-alpha.1.2']) {
    assert.throws(() => channelOf(bad));
  }
});

test('published installer bytes and the exact feed are read back; retry skips installer PUT', async () => {
  let stored = false, active = false;
  const trace = [];
  const send = async (target, init) => {
    trace.push([init.method, target]);
    assert.equal(init.redirect, 'error');
    if (init.method === 'PUT') {
      assert.equal(init.headers.Authorization, 'Bearer test-scoped-key');
      if (target === url) {
        assert.equal(init.headers['X-Desktop-Signature'], signature);
        assert.deepEqual(init.body, bytes);
        stored = true;
      } else {
        assert.equal(target, alpha);
        assert.ok(stored && /^[a-f0-9]{64}$/.test(init.headers['X-Desktop-Readback-SHA256']));
        active = true;
      }
      return new Response(null);
    }
    assert.equal(init.headers, undefined);
    if (target === url) return stored ? new Response(bytes) : new Response(null, { status: 404 });
    return active ? Response.json(feed) : new Response(null, { status: 204 });
  };
  const args = { dir: 'unused', channel: 'alpha', key: 'test-scoped-key', read, send };
  await publish(args);
  assert.deepEqual(trace.splice(0), [['GET',url],['PUT',url],['GET',url],['PUT',alpha],['GET',alpha]]);
  await publish(args);
  assert.deepEqual(trace, [['GET',url],['PUT',alpha],['GET',alpha]]);
});

test('different immutable bytes or an incorrect public feed fail without moving another channel', async () => {
  const list = [];
  const run = send => publish({ dir: 'unused', channel: 'alpha', key: 'test-scoped-key', read, send });
  await assert.rejects(run(async (target, init) => {
    list.push([init.method, target]);
    return new Response(Buffer.alloc(bytes.length));
  }), /digest differs/);
  assert.deepEqual(list.splice(0), [['GET',url]]);
  await assert.rejects(run(async (target, init) => {
    list.push([init.method, target]);
    return target === url ? new Response(bytes) : init.method === 'PUT' ? new Response(null) : Response.json({ ...feed, version: '0.2.2-alpha.0' });
  }), /feed readback differs/);
  assert.deepEqual(list, [['GET',url],['PUT',alpha],['GET',alpha]]);
  await assert.rejects(publish({ dir: 'unused', channel: 'beta', key: 'test-scoped-key', read, send: () => assert.fail() }), /not a beta/);
  await assert.rejects(publish({ dir: 'unused', channel: 'alpha', read, send: () => assert.fail() }), /not set/);
});

test('sealed release bundle pins source, updater key, URL, manifest and immutable bytes', async () => {
  const dir = await mkdtemp(join(tmpdir(),'desktop-release-fixture-'));
  try {
    await Promise.all([
      writeFile(join(dir, installer), bytes),
      writeFile(join(dir, 'UEFNMCP-setup.exe'), bytes),
      writeFile(join(dir, installer + '.sig'), signature + '\n'),
      writeFile(join(dir, 'latest.json'), JSON.stringify(feed)),
    ]);
    const source = 'a'.repeat(40);
    const sealed = releaseBundle(dir, version, source, 'fixture public key', true);
    assert.equal(sealed.source, source);
    assert.equal(sealed.channel, 'alpha');
    assert.equal(sealed.assets.length, 6);
    assert.deepEqual(releaseBundle(dir, version, source, 'fixture public key', false), sealed);
    assert.throws(() => releaseBundle(dir, version, 'b'.repeat(40), 'fixture public key', false), /provenance differs/);
    assert.throws(() => releaseBundle(dir, version, source, 'changed public key', false), /provenance differs/);
    await writeFile(join(dir, 'latest.json'), JSON.stringify({ ...feed, notes:'changed' }));
    assert.throws(() => releaseBundle(dir, version, source, 'fixture public key', false), /provenance differs/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

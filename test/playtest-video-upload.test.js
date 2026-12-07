import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PlaytestHostedClient, uploadPlaytestEvidence } from '../src/playtest-hosted.js';
import { sharePlaytestClip } from '../src/share-screenshot.js';

async function recording(t) {
  let available;
  try {
    execFileSync('ffprobe', ['-version']);
    available = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  } catch (error) {
    if (error.code === 'ENOENT') { t.skip('FFmpeg and ffprobe required'); return; }
    throw error;
  }
  if (!/\blibx264\b/.test(available)) { t.skip('FFmpeg with libx264 required'); return; }
  const dir = await mkdtemp(join(tmpdir(), 'playtest-video-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'clip.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
    '-t', '2', '-vf', 'setsar=1', '-c:v', 'libx264', '-threads:v', '1', '-pix_fmt', 'yuv420p', path]);
  const bytes = await readFile(path);
  return { path, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

test('checked MP4 uploads privately with exact bytes and separately to the explicit share route', async t => {
  const clip = await recording(t);
  if (!clip) return;
  const calls = [];
  const scope = { org_id: 'studio', project_id: 'island', run_id: 'run', client_id: 'seat' };
  const hosted = new PlaytestHostedClient({
    url: 'https://example.test/mcp', auth: async () => ({ ok: true, token: 'fixture' }),
    async fetchImpl(input, init) {
      const url = new URL(input);
      if (url.pathname === '/mcp') {
        const req = JSON.parse(init.body);
        return req.id ? Response.json({ jsonrpc: '2.0', id: req.id, result: {} }) : new Response(null, { status: 202 });
      }
      calls.push(url.pathname);
      assert.equal(url.pathname, '/mcp-api/playtests/evidence');
      assert.equal(url.searchParams.get('kind'), 'video');
      assert.equal(url.searchParams.get('sha256'), clip.sha256);
      assert.equal(init.redirect, 'error');
      assert.equal(new Headers(init.headers).get('content-length'), String(clip.bytes.length));
      assert.equal(new Headers(init.headers).get('content-type'), 'video/mp4');
      assert.deepEqual(init.body, clip.bytes);
      if (url.searchParams.get('project_id') !== scope.project_id) return new Response(null, { status: 403 });
      assert.deepEqual(Object.fromEntries([...url.searchParams].filter(([k]) => k in scope)), scope);
      return Response.json({ revision: 2, evidence: { id: 'evidence-1', sha256: clip.sha256, kind: 'video' } });
    },
  });
  const args = { ...scope, path: clip.path, sha256: clip.sha256, kind: 'video' };
  await assert.rejects(uploadPlaytestEvidence({ ...args, sha256: '0'.repeat(64) }, { hosted }), /checksum/);
  const canceled = new AbortController();
  canceled.abort();
  await assert.rejects(uploadPlaytestEvidence(args, { hosted, signal: canceled.signal }), { name: 'AbortError' });
  await assert.rejects(sharePlaytestClip(args, { url: 'https://example.test/mcp', signal: canceled.signal }), { name: 'AbortError' });
  assert.deepEqual(calls, []);
  const receipt = await uploadPlaytestEvidence(args, { hosted });
  assert.equal(receipt.evidence.id, 'evidence-1');
  await assert.rejects(uploadPlaytestEvidence({ ...args, project_id: 'wrong' }, { hosted }), /evidence_upload_http_403/);
  assert.deepEqual(calls, ['/mcp-api/playtests/evidence', '/mcp-api/playtests/evidence']);

  const share = await sharePlaytestClip({ path: clip.path, sha256: clip.sha256, studio_gallery: 'Playtest clips',
    project_id: scope.project_id, org_id: scope.org_id, poster_id: 'poster1' }, {
    url: 'https://example.test/mcp', key: 'fixture', async fetchImpl(input, init) {
      const url = new URL(input);
      assert.equal(url.pathname, '/mcp-api/shares');
      assert.equal(url.searchParams.get('studio_gallery'), 'Playtest clips');
      assert.equal(url.searchParams.get('project_id'), scope.project_id);
      assert.equal(url.searchParams.get('poster_id'), 'poster1');
      assert.equal(init.redirect, 'manual');
      assert.equal(new Headers(init.headers).get('content-length'), String(clip.bytes.length));
      assert.equal(new Headers(init.headers).get('content-type'), 'video/mp4');
      assert.deepEqual(init.body, clip.bytes);
      return Response.json({ id: 'video1', url: 'https://shots.example.test/video1.mp4', media_kind: 'video', bytes: clip.bytes.length,
        playback_url: 'https://shots.example.test/video1.mp4', studio_error: 'gallery ref failed' });
    },
  });
  assert.equal(share.ok, true);
  assert.equal(share.id, 'video1');
  assert.equal(share.studio_error, 'gallery ref failed');
  assert.equal(share.sha256, clip.sha256);
});

test('merged video receipt distinguishes media bytes and updates the existing share poster', async t => {
  const clip = await recording(t);
  if (!clip) return;
  const posterPath = join(clip.path, '..', 'poster.jpg');
  execFileSync('ffmpeg', ['-v', 'error', '-i', clip.path, '-frames:v', '1', '-threads:v', '1', posterPath]);
  const poster = await readFile(posterPath);
  const posterSha256 = createHash('sha256').update(poster).digest('hex');
  const id = 'A'.repeat(26);
  const mediaUrl = `https://shots.uefnmcp.com/${id}.mp4`;
  const posterUrl = `https://shots.uefnmcp.com/${id}.webp`;
  const calls = [];
  const args = { path: clip.path, sha256: clip.sha256, project_id: 'island', studio_gallery: 'Review clips',
    poster_path: posterPath, poster_sha256: posterSha256 };
  const share = await sharePlaytestClip(args, {
    url: 'https://preview.test/mcp', key: 'fixture', async fetchImpl(input, init) {
      const url = new URL(input);
      assert.equal(url.origin, 'https://preview.test');
      calls.push(init.method);
      if (init.method === 'POST') {
        assert.equal(url.pathname, '/mcp-api/shares');
        return Response.json({ id, media_kind: 'video', url: mediaUrl, video_url: mediaUrl, poster_url: posterUrl,
          video_bytes: clip.bytes.length, bytes: clip.bytes.length + 64, poster: 'generic',
          poster_upload_url: `https://other.test/mcp-api/shares/${id}/poster` });
      }
      assert.equal(url.pathname, `/mcp-api/shares/${id}/poster`);
      assert.equal(new Headers(init.headers).get('content-length'), String(poster.length));
      assert.equal(new Headers(init.headers).get('content-type'), 'image/jpeg');
      assert.deepEqual(init.body, poster);
      return Response.json({ error: { code: 'poster_refused', message: 'fixture refusal' } }, { status: 422 });
    },
  });
  assert.deepEqual(calls, ['POST', 'PUT']);
  assert.equal(share.ok, true);
  assert.equal(share.id, id);
  assert.equal(share.bytes, clip.bytes.length);
  assert.equal(share.playback_url, mediaUrl);
  assert.equal(share.poster_url, posterUrl);
  assert.equal(share.poster, 'generic');
  assert.equal(share.poster_error.code, 'poster_refused');
});

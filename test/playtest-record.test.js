import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  clampClipSeconds, recordClipArgs, posterArgs, selectCaptureWindow, recordPlaytestClip,
  uploadRecordedClip, videoVerdict, MAX_CLIP_SECONDS, DEFAULT_CLIP_SECONDS,
} from '../src/playtest-record.js';
import { shareVideo, uploadSharePoster, isMp4Head, MAX_VIDEO_SHARE_BYTES } from '../src/share-screenshot.js';
import { registerPlaytestClientTools } from '../src/playtest-tools.js';
import { TOOLSETS } from '../src/toolsets.js';

const SHARE_ID = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const mp4 = (n = 64) => { const b = Buffer.alloc(n); b.writeUInt32BE(24, 0); b.write('ftypisom', 4, 'latin1'); return b; };
const png = () => { const b = Buffer.alloc(32); Buffer.from('89504e470d0a1a0a', 'hex').copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(1280, 16); b.writeUInt32BE(720, 20); return b; };
const passCheck = { verdict: 'FAIL', findings: [{ code: 'mix_missing', detail: 'Declared final mix track is absent' }], video: { durationSeconds: 30, codec: 'h264', pixelFormat: 'yuv420p' } };

function fakeSpawn(calls, code = 0) {
  return (bin, args, opts) => {
    calls.push({ bin, args, opts });
    const child = new EventEmitter();
    child.stderr = new PassThrough();
    child.kill = () => {};
    setImmediate(() => child.emit('close', code));
    return child;
  };
}

function deps(overrides = {}) {
  const calls = [];
  const clip = overrides.clip ?? mp4(4096);
  const files = new Map();
  return {
    calls,
    deps: {
      env: {},
      spawn: fakeSpawn(calls),
      listWindows: async () => [{ pid: 7, hwnd: '1001', title: 'Fortnite' }],
      stat: async p => {
        if (!files.has(p)) { const e = new Error('nope'); e.code = 'ENOENT'; throw e; }
        return { isFile: () => true, size: files.get(p).length };
      },
      mkdir: async () => {},
      sleep: async () => {},
      readFile: async p => files.get(p),
      checkClip: async () => overrides.check ?? passCheck,
      ...overrides.deps,
    },
    // The fake ffmpeg "writes" files when the recorder and poster steps run.
    produce(path) { files.set(path, clip); files.set(path.replace(/\.mp4$/, '.poster.png'), png()); },
    files,
  };
}

test('recordClipArgs scopes gdigrab to one window title and writes H.264 yuv420p faststart MP4', () => {
  const args = recordClipArgs({ title: 'Fortnite', seconds: 30, fps: 30, out: 'C:/clips/a.mp4' });
  const at = flag => args[args.indexOf(flag) + 1];
  assert.equal(at('-f'), 'gdigrab');
  assert.equal(at('-i'), 'title=Fortnite');
  assert.equal(at('-t'), '30');
  assert.equal(at('-c:v'), 'libx264');
  assert.equal(at('-pix_fmt'), 'yuv420p');
  assert.equal(at('-movflags'), '+faststart');
  assert.equal(at('-draw_mouse'), '0');
  assert.ok(args.includes('-an'));
  assert.ok(args.includes('-n'), 'never overwrites an existing file');
  assert.ok(!args.includes('desktop') && !args.some(a => a === '-y'));
  assert.equal(args.at(-1), 'C:/clips/a.mp4');
  assert.throws(() => recordClipArgs({ title: 'a\nb', seconds: 30, out: 'x.mp4' }), /invalid_window_title/);
  assert.throws(() => recordClipArgs({ title: 'Fortnite', seconds: 121, out: 'x.mp4' }), /invalid_clip_duration/);
  assert.throws(() => recordClipArgs({ title: 'Fortnite', seconds: 30, out: 'x.mkv' }), /invalid_clip_path/);
});

test('posterArgs grabs exactly one PNG frame', () => {
  const args = posterArgs({ clip: 'a.mp4', at: 1, out: 'a.poster.png' });
  assert.equal(args[args.indexOf('-frames:v') + 1], '1');
  assert.equal(args[args.indexOf('-c:v') + 1], 'png');
  assert.equal(args[args.indexOf('-i') + 1], 'a.mp4');
});

test('duration defaults to 30 s and clamps to 2..120 s', () => {
  assert.equal(clampClipSeconds(undefined).seconds, DEFAULT_CLIP_SECONDS);
  assert.equal(clampClipSeconds(undefined).clamped, false);
  assert.deepEqual(clampClipSeconds(500), { requested: 500, seconds: MAX_CLIP_SECONDS, clamped: true });
  assert.equal(clampClipSeconds(0.5).seconds, 2);
  assert.equal(clampClipSeconds('nope').seconds, DEFAULT_CLIP_SECONDS);
  assert.equal(clampClipSeconds(45).seconds, 45);
});

test('window selection needs exactly one titled window of the target process', () => {
  const two = [{ pid: 1, hwnd: '10', title: 'Fortnite' }, { pid: 2, hwnd: '20', title: 'Fortnite' }, { pid: 3, hwnd: '30', title: '' }];
  assert.throws(() => selectCaptureWindow([]), /capture_window_not_found/);
  assert.throws(() => selectCaptureWindow(two), /capture_window_ambiguous/);
  assert.equal(selectCaptureWindow(two, { window: { hwnd: 20 } }).pid, 2);
  assert.equal(selectCaptureWindow(two, { window: { pid: 1 } }).hwnd, '10');
  assert.throws(() => selectCaptureWindow(two, { window: { hwnd: '30' } }), /capture_window_not_found/, 'untitled windows cannot be grabbed by title');
  assert.throws(() => selectCaptureWindow(two, { window_title: 'Other' }), /capture_window_not_found/);
});

test('videoVerdict ignores only the expected missing audio track', () => {
  assert.equal(videoVerdict(passCheck), 'PASS');
  assert.equal(videoVerdict({ verdict: 'FAIL', findings: [{ code: 'mix_missing' }, { code: 'black' }] }), 'FAIL');
  assert.equal(videoVerdict({ verdict: 'INDETERMINATE', findings: [] }), 'INDETERMINATE');
});

test('recordPlaytestClip clamps, records, checks, makes a poster and returns the clip receipt', async () => {
  const h = deps();
  const out = 'C:/clips/run.mp4';
  const spawnFn = h.deps.spawn;
  h.deps.spawn = (bin, args, opts) => { if (args.includes('gdigrab')) h.produce(out); return spawnFn(bin, args, opts); };
  let checked;
  h.deps.checkClip = async a => { checked = a; return passCheck; };
  const result = await recordPlaytestClip({ seconds: 999, output_path: out }, { ...h.deps, ffmpeg: 'ffmpeg-bin' });
  assert.equal(h.calls.length, 2);
  const [rec, poster] = h.calls;
  assert.equal(rec.bin, 'ffmpeg-bin');
  assert.equal(rec.args[rec.args.indexOf('-t') + 1], '120');
  assert.equal(rec.args[rec.args.indexOf('-i') + 1], 'title=Fortnite');
  assert.equal(rec.opts.windowsHide, true);
  assert.ok(poster.args.includes('-frames:v'));
  assert.equal(checked.path, out);
  assert.equal(checked.profile, 'playtest');
  assert.equal(result.ok, true);
  assert.equal(result.path, out);
  assert.equal(result.duration_seconds, 30);
  assert.equal(result.bytes, 4096);
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.mime_type, 'video/mp4');
  assert.deepEqual({ ok: result.poster.ok, width: result.poster.width, height: result.poster.height, path: result.poster.path }, { ok: true, width: 1280, height: 720, path: 'C:/clips/run.poster.png' });
  assert.deepEqual(result.recording.seconds, 120);
  assert.equal(result.recording.clamped, true);
  assert.equal(result.recording.audio, false);
  assert.equal(result.video_verdict, 'PASS');
  assert.equal(result.upload, undefined, 'no network without upload=true');
  assert.deepEqual(result.window, { source: 'fortnite', pid: 7, hwnd: '1001' });
});

test('recordPlaytestClip refuses unscoped sources, existing files and non-MP4 paths before recording', async () => {
  const h = deps();
  await assert.rejects(recordPlaytestClip({ source: 'desktop' }, h.deps), /scoped_capture_required/);
  await assert.rejects(recordPlaytestClip({ output_path: 'C:/clips/a.mkv' }, h.deps), /output_path_must_end_in_mp4/);
  await assert.rejects(recordPlaytestClip({ output_path: '\\\\server\\share\\a.mp4' }, h.deps), /network_paths_unsupported/);
  h.files.set('C:/clips/exists.mp4', mp4());
  await assert.rejects(recordPlaytestClip({ output_path: 'C:/clips/exists.mp4' }, h.deps), /output_path_exists/);
  assert.equal(h.calls.length, 0);
});

test('a failed ffmpeg run is reported without stderr', async () => {
  const h = deps();
  h.deps.spawn = fakeSpawn(h.calls, 1);
  await assert.rejects(recordPlaytestClip({ output_path: 'C:/clips/f.mp4' }, h.deps), /record_failed/);
});

test('an uninspectable clip is never uploaded', async () => {
  const h = deps({ check: { verdict: 'INDETERMINATE', findings: [{ code: 'inspection_incomplete' }] } });
  const out = 'C:/clips/i.mp4';
  const spawnFn = h.deps.spawn;
  h.deps.spawn = (b, a, o) => { if (a.includes('gdigrab')) h.produce(out); return spawnFn(b, a, o); };
  let shared = false;
  h.deps.shareVideo = async () => { shared = true; return { ok: true }; };
  const result = await recordPlaytestClip({ output_path: out, upload: true }, h.deps);
  assert.equal(shared, false);
  assert.equal(result.upload.ok, false);
  assert.equal(result.upload.error.code, 'clip_unverified');
});

test('size precheck: an oversized clip makes no network call and is not read', async () => {
  let touched = 0;
  const res = await uploadRecordedClip({ path: 'big.mp4', bytes: MAX_VIDEO_SHARE_BYTES + 1, sha256: 'x' }, { title: 't' }, {
    readFile: async () => { touched++; return Buffer.alloc(0); },
    shareVideo: async () => { touched++; return { ok: true }; },
    hosted: { upload: async () => { touched++; } },
  });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'too_large');
  assert.equal(touched, 0);
});

test('shareVideo checks size and the ftyp box before any request', async () => {
  let fetched = 0;
  const opts = { url: 'https://uefnmcp.com/mcp', key: 'k', fetchImpl: async () => { fetched++; } };
  assert.equal((await shareVideo({ buf: Buffer.allocUnsafe(MAX_VIDEO_SHARE_BYTES + 1) }, opts)).error.code, 'too_large');
  assert.equal((await shareVideo({ buf: Buffer.from('not a video at all') }, opts)).error.code, 'unsupported_type');
  const qt = mp4(); qt.write('qt  ', 8, 'latin1');
  assert.equal(isMp4Head(qt), false);
  assert.equal(isMp4Head(mp4()), true);
  assert.equal((await uploadSharePoster(SHARE_ID, Buffer.alloc(10 * 1024 * 1024 + 1), 'image/png', opts)).error.code, 'too_large');
  assert.equal(fetched, 0);
});

test('upload sequence: video share POST, poster PUT, then video evidence for run_id', async () => {
  const clip = mp4(2048);
  const poster = png();
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url: String(url), method: init.method, headers: init.headers, size: init.body?.length });
    if (init.method === 'POST') {
      return new Response(JSON.stringify({ id: SHARE_ID, media_kind: 'video', url: `https://shots.uefnmcp.com/v/${SHARE_ID}.mp4`, video_url: `https://shots.uefnmcp.com/v/${SHARE_ID}.mp4`, poster_url: `https://shots.uefnmcp.com/${SHARE_ID}.webp`, thumb_url: null, page_url: `https://uefnmcp.com/v/${SHARE_ID}`, video_bytes: 2048, expires_at: '2026-12-14T00:00:00.000Z', poster_upload_url: `https://elsewhere.example/${SHARE_ID}/poster`, studio: { gallery_id: 'g' } }), { status: 201 });
    }
    return new Response(JSON.stringify({ id: SHARE_ID, poster: 'client', poster_url: `https://shots.uefnmcp.com/${SHARE_ID}.webp` }), { status: 200 });
  };
  const evidence = [];
  const hosted = { upload: async (scope, value) => { evidence.push({ scope, value }); return { revision: 3, evidence: { id: 'ev1', sha256: 'a'.repeat(64) } }; } };
  const { createHash } = await import('node:crypto');
  const sha = createHash('sha256').update(clip).digest('hex');
  const files = new Map([['C:/clips/u.mp4', clip], ['C:/clips/u.poster.png', poster]]);
  const res = await uploadRecordedClip(
    { path: 'C:/clips/u.mp4', bytes: clip.length, sha256: sha, poster: { path: 'C:/clips/u.poster.png' } },
    { title: 'Round 1', tags: ['boss', 'arena'], gallery: 'Playtests', studio_gallery: 'Team reel', org_id: 'org1', project_id: 'proj1', pin: true, run_id: 'run1', client_id: 'client1' },
    { readFile: async p => files.get(p), hosted, shareOpts: { url: 'https://uefnmcp.com/mcp', key: 'k', fetchImpl } },
  );
  assert.equal(res.ok, true);
  assert.equal(requests.length, 2);
  const [post, put] = requests;
  const postUrl = new URL(post.url);
  assert.equal(post.method, 'POST');
  assert.equal(postUrl.origin + postUrl.pathname, 'https://uefnmcp.com/mcp-api/shares');
  assert.equal(post.headers['Content-Type'], 'video/mp4');
  assert.equal(post.headers['Content-Length'], '2048');
  assert.equal(post.size, 2048);
  assert.equal(postUrl.searchParams.get('title'), 'Round 1');
  assert.deepEqual(postUrl.searchParams.getAll('tag'), ['boss', 'arena']);
  assert.equal(postUrl.searchParams.get('gallery'), 'Playtests');
  assert.equal(postUrl.searchParams.get('studio_gallery'), 'Team reel');
  assert.equal(postUrl.searchParams.get('org_id'), 'org1');
  assert.equal(postUrl.searchParams.get('project_id'), 'proj1');
  assert.equal(postUrl.searchParams.get('pin'), '1');
  assert.equal(put.method, 'PUT');
  assert.equal(put.url, `https://uefnmcp.com/mcp-api/shares/${SHARE_ID}/poster`, 'poster PUT stays on the configured origin');
  assert.equal(put.headers['Content-Type'], 'image/png');
  assert.equal(put.headers['Content-Length'], String(poster.length));
  assert.equal(res.share.media_kind, 'video');
  assert.equal(res.share.page_url, `https://uefnmcp.com/v/${SHARE_ID}`);
  assert.equal(res.share.video_bytes, 2048);
  assert.deepEqual(res.share.studio, { gallery_id: 'g' });
  assert.equal(res.poster.ok, true);
  assert.equal(evidence.length, 1);
  assert.deepEqual(evidence[0].scope, { project_id: 'proj1', org_id: 'org1', run_id: 'run1', client_id: 'client1' });
  assert.equal(evidence[0].value.kind, 'video');
  assert.equal(evidence[0].value.contentType, 'video/mp4');
  assert.equal(evidence[0].value.filename, 'u.mp4');
  assert.equal(evidence[0].value.maxBytes, MAX_VIDEO_SHARE_BYTES);
  assert.deepEqual(res.evidence, { ok: true, id: 'ev1', sha256: 'a'.repeat(64), revision: 3 });
});

test('a failed share stops before the poster and evidence', async () => {
  const clip = mp4(128);
  const { createHash } = await import('node:crypto');
  let later = 0;
  const res = await uploadRecordedClip(
    { path: 'a.mp4', bytes: clip.length, sha256: createHash('sha256').update(clip).digest('hex'), poster: { path: 'a.poster.png' } },
    { run_id: 'r', project_id: 'p' },
    { readFile: async () => clip, shareVideo: async () => ({ ok: false, status: 413, error: { code: 'too_large', message: 'x' } }), uploadSharePoster: async () => { later++; }, hosted: { upload: async () => { later++; } } },
  );
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'too_large');
  assert.equal(later, 0);
});

test('record_playtest_clip is registered in the playtest toolset', () => {
  const tools = new Map();
  registerPlaytestClientTools({ tool(name, description, schema, handler) { tools.set(name, { description, schema, handler }); } });
  const tool = tools.get('record_playtest_clip');
  assert.ok(tool);
  for (const key of ['source', 'window', 'window_title', 'seconds', 'upload', 'title', 'tags', 'gallery', 'studio_gallery', 'org_id', 'project_id', 'pin', 'run_id']) assert.ok(tool.schema[key], key);
  assert.match(tool.description, /does not focus, close or move/i);
  const playtest = TOOLSETS.find(t => t.id === 'playtest');
  assert.ok(playtest.tools.includes('record_playtest_clip'));
  assert.equal(TOOLSETS.filter(t => t.tools.includes('record_playtest_clip')).length, 1);
});

test('hosted evidence upload honours maxBytes before connecting and sends Content-Length', async () => {
  const { PlaytestHostedClient } = await import('../src/playtest-hosted.js');
  const seen = [];
  const fetchImpl = async (url, init) => {
    const body = init.body;
    seen.push({ url: String(url), headers: new Headers(init.headers) });
    if (typeof body === 'string') {
      const message = JSON.parse(body);
      if (message.id === undefined) return new Response(null, { status: 202 });
      return Response.json({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-03-26', capabilities: {} } });
    }
    return Response.json({ revision: 1, evidence: { id: 'ev', sha256: (await import('node:crypto')).createHash('sha256').update(body).digest('hex') } });
  };
  const client = new PlaytestHostedClient({ url: 'https://uefnmcp.com/mcp', fetchImpl, auth: async () => ({ ok: true, token: 't' }) });
  await assert.rejects(client.upload({ project_id: 'p' }, { bytes: Buffer.alloc(16 * 1024 * 1024 + 1), kind: 'video', contentType: 'video/mp4', filename: 'a.mp4' }), /evidence_size_invalid/);
  assert.equal(seen.length, 0, 'size refused before any request');
  const big = Buffer.alloc(16 * 1024 * 1024 + 1);
  const receipt = await client.upload({ project_id: 'p', run_id: 'r' }, { bytes: big, kind: 'video', contentType: 'video/mp4', filename: 'a.mp4', maxBytes: MAX_VIDEO_SHARE_BYTES });
  assert.equal(receipt.evidence.id, 'ev');
  const upload = seen.at(-1);
  assert.equal(new URL(upload.url).pathname, '/mcp-api/playtests/evidence');
  assert.equal(new URL(upload.url).searchParams.get('kind'), 'video');
  assert.equal(upload.headers.get('content-type'), 'video/mp4');
  assert.equal(upload.headers.get('content-length'), String(big.length));
});

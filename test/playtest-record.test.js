import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkClip } from '../src/check-clip.js';
import { recordPlaytestClip } from '../src/playtest-record.js';
import { createUeFnMcpServer } from '../src/server.js';

const window = { hwnd: '8104', pid: 82, process_started: '134006034000000000' };
const args = { source: 'uefn', window: { hwnd: window.hwnd }, durationSeconds: 3 };
const frame = pinned => ({ out: { window: pinned, width: 640, height: 360 } });

async function fixture(t) {
  const outputRoot = await mkdtemp(join(tmpdir(), 'record-playtest-test-'));
  t.after(() => rm(outputRoot, { recursive: true, force: true }));
  return { outputRoot, platform: 'win32', capture: async () => frame(window) };
}

test('records, checks and hashes a bounded local MP4 and optional poster', async t => {
  try { execFileSync('ffprobe', ['-version']); }
  catch (error) { if (error.code === 'ENOENT') return t.skip('FFmpeg and ffprobe required'); throw error; }
  let encoders;
  try { encoders = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }); }
  catch (error) { if (error.code === 'ENOENT') return t.skip('FFmpeg and ffprobe required'); throw error; }
  if (!/\blibx264\b/.test(encoders)) return t.skip('FFmpeg with libx264 required');

  const deps = await fixture(t);
  let count = 0;
  deps.capture = async ({ target, window: selection }) => {
    assert.equal(target, 'uefn');
    assert.deepEqual(selection, { hwnd: window.hwnd });
    count++;
    return frame(window);
  };
  deps.launch = (bin, argv, options) => {
    assert.equal(options.windowsHide, true);
    if (argv.at(-1) === '--window-capture-video') {
      return spawn('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30',
        '-t', '3', '-pix_fmt', 'bgra', '-threads:v', '1', '-f', 'rawvideo', 'pipe:1'], options);
    }
    assert.equal(argv[argv.indexOf('-i') + 1], 'pipe:0');
    assert.equal(argv[argv.indexOf('-t') + 1], '3');
    assert.equal(argv[argv.indexOf('-video_size') + 1], '640x360');
    return spawn(bin, argv, options);
  };
  const clip = await recordPlaytestClip({ ...args, poster: true }, deps);
  assert.equal(clip.ok, true, JSON.stringify(clip));
  assert.equal(clip.check.verdict, 'PASS');
  assert.equal(clip.check.video.codec, 'h264');
  assert.equal(clip.check.video.pixelFormat, 'yuv420p');
  assert.deepEqual(clip.check.audioTracks, []);
  assert.equal(clip.durationSeconds, 3);
  assert.equal(clip.mimeType, 'video/mp4');
  assert.deepEqual(clip.window, window);
  assert.equal(count, 1);
  for (const media of [clip, clip.poster]) {
    const data = await readFile(media.path);
    assert.equal(media.bytes, data.length);
    assert.equal(media.sha256, createHash('sha256').update(data).digest('hex'));
  }
  const ordinary = await checkClip({ path: clip.path }, { freshlyFinalized: true });
  assert.ok(ordinary.findings.some(finding => finding.code === 'mix_missing'));
});

test('rejects unscoped and overlong requests before opening the recorder', async t => {
  const deps = await fixture(t);
  deps.capture = async () => assert.fail('invalid capture should never inspect a window');
  for (const overrides of [{ window: undefined }, { source: 'desktop' }, { durationSeconds: 121 }]) {
    await assert.rejects(recordPlaytestClip({ ...args, ...overrides }, deps));
  }
  await assert.rejects(recordPlaytestClip(args, { ...deps, platform: 'linux' }), /Windows/);
  assert.deepEqual(await readdir(deps.outputRoot), []);
});

test('refuses a mismatched window and discards an incomplete recording', async t => {
  const deps = await fixture(t);
  deps.capture = async () => frame({ ...window, process_started: '2' });
  deps.encode = async () => assert.fail('must not encode a mismatched process');
  await assert.rejects(recordPlaytestClip({ ...args, window }, deps), /verify the selected window identity/i);
  assert.deepEqual(await readdir(deps.outputRoot), []);

  deps.encode = async ({ path }) => {
    await writeFile(path, 'partial');
    throw new Error('FFmpeg encoder failed');
  };
  await assert.rejects(recordPlaytestClip(args, deps), /FFmpeg/);
  assert.deepEqual(await readdir(deps.outputRoot), []);
});

test('cancellation reaps the capture children and removes the unfinished clip', async t => {
  const deps = await fixture(t);
  const controller = new AbortController();
  const children = [];
  deps.signal = controller.signal;
  deps.launch = (_bin, _argv, options) => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume(); setInterval(() => {}, 10_000);'], options);
    children.push(child);
    if (children.length === 2) setImmediate(() => controller.abort());
    return child;
  };
  await assert.rejects(recordPlaytestClip(args, deps), { name: 'AbortError' });
  assert.equal(children.length, 2);
  assert.ok(children.every(child => child.exitCode !== null || child.signalCode !== null));
  assert.deepEqual(await readdir(deps.outputRoot), []);
});

test('recording belongs to the local stdio playtest toolset', () => {
  const local = createUeFnMcpServer({ localClipInspection: true });
  assert.equal(local._registeredTools.record_playtest_clip.enabled, false);
  assert.equal(local._registeredTools.share_playtest_clip.enabled, false);
  const lan = createUeFnMcpServer();
  assert.equal(lan._registeredTools.record_playtest_clip, undefined);
  assert.equal(lan._registeredTools.share_playtest_clip, undefined);
});

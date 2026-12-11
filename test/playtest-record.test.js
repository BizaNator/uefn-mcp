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

// The clip through the private recorder (VISL-562): a scripted recorder, and the window the bridge names exactly.
const TITLE = 'MyIsland - Unreal Editor for Fortnite';
const titled = (pinned, extra = {}) => ({ out: { window: pinned, width: 640, height: 360, title: TITLE, title_unique: true, ...extra } });

function scriptedRecorder({ status = {}, start = {}, stop, onStart, after } = {}) {
  const calls = { status: 0, start: [], stop: [], cut: [] };
  let opened = false;
  const recorder = {
    deps: { marker: 'recorder-deps' },
    async status(_args, deps) {
      assert.equal(deps.marker, 'recorder-deps');
      calls.status++;
      if (calls.status > 1 && after) return after;
      return { ok: true, installed: true, running: false, recording: false, ...status };
    },
    async start(args, deps) {
      calls.start.push({ args, take: deps.take });
      if (start.ok === false) { opened = true; return start; }
      await onStart?.(args);
      return { ok: true, recording: true, take_id: 'take-1', film_started_at: '2026-12-10T23:00:00.000Z', ...start };
    },
    async stop(args, deps) {
      assert.equal(deps.marker, 'recorder-deps');
      calls.stop.push(args);
      calls.cut.push(deps.copyDurationMs);
      if (opened && !stop) return { ok: false, code: 'not_recording', error: 'no take' };
      // stop_recording reports the take it stopped: this clip's own unless a fake says otherwise.
      const result = await stop(args);
      return result.ok && !('take_id' in result) ? { ...result, take_id: args.take_id } : result;
    },
  };
  return { recorder, calls };
}

const fakeCheck = (overrides = {}) => async ({ path, stems = [], allowVideoOnly }) => ({
  verdict: 'PASS', findings: [], advisories: [], path,
  video: { codec: 'h264', pixelFormat: 'yuv420p', durationSeconds: 3 }, audioTracks: allowVideoOnly ? [] : [{ track: 0 }],
  stems: stems.map(stem => ({ ...stem, peakDbfs: stem.name === 'voice_in' ? -12 : -6 })),
  ...(typeof overrides === 'function' ? overrides({ path, stems }) : overrides),
});

async function takeFiles(dir, contents = 'mp4 take') {
  const source = join(dir, 'take.mkv');
  const copy = join(dir, 'take.mp4');
  await writeFile(source, 'mkv take');
  await writeFile(copy, contents);
  return { source, copy };
}

test('with the recorder, the clip has the game sound on its own track and keeps the original take', async t => {
  try { execFileSync('ffprobe', ['-version']); }
  catch (error) { if (error.code === 'ENOENT') return t.skip('FFmpeg and ffprobe required'); throw error; }
  let encoders;
  try { encoders = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }); }
  catch (error) { if (error.code === 'ENOENT') return t.skip('FFmpeg and ffprobe required'); throw error; }
  if (!/\blibx264\b/.test(encoders)) return t.skip('FFmpeg with libx264 required');

  const deps = await fixture(t);
  const captures = [];
  deps.capture = async ({ window: selection }) => { captures.push(selection); return titled(window); };
  deps.encode = async () => assert.fail('the recorder path never uses the video-only encoder');
  const waited = [];
  deps.wait = async ms => { waited.push(ms); };
  let takeDir;
  const { recorder, calls } = scriptedRecorder({
    onStart: async ({ output_dir }) => { takeDir = output_dir; },
    stop: async () => {
      // The viewing copy as stop_recording writes it: mix first, then game, then voice_in (silent: no voice device).
      const { source } = await takeFiles(takeDir);
      const copy = join(takeDir, 'take.mp4');
      execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '3', '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:a',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads:v', '1', '-c:a', 'aac', '-movflags', '+faststart', copy]);
      const data = await readFile(copy);
      return {
        ok: true, take_id: 'take-1', source_path: source, path: copy, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'),
        audio_streams: [{ stream: 0, name: 'mix' }, { stream: 1, name: 'game' }, { stream: 2, name: 'voice_in', silent_by_design: true }],
        check_clip: { path: copy, finalMixTrack: 0, stems: [{ track: 1, name: 'game' }] }, timeline: { schema: 'uefnmcp.take_timeline/1' },
      };
    },
  });
  deps.recorder = recorder;
  const clip = await recordPlaytestClip({ ...args, poster: true }, deps);
  assert.equal(clip.ok, true, JSON.stringify(clip));
  assert.equal(clip.backend, 'recorder');
  assert.equal(clip.take_id, 'take-1');
  assert.equal(clip.startedAt, '2026-12-10T23:00:00.000Z');
  assert.equal(clip.mimeType, 'video/mp4');
  assert.deepEqual(clip.window, window);
  // The recorder is held to the bridge's exact window, writes into this clip's own folder, and stops just after the clip.
  assert.deepEqual(calls.start, [{ args: { source: 'uefn', output_dir: takeDir, max_minutes: 2 }, take: { windowExactTitle: TITLE } }]);
  assert.ok(takeDir.startsWith(deps.outputRoot));
  assert.deepEqual(waited, [3000]);
  assert.deepEqual(calls.stop, [{ take_id: 'take-1', keep_open: false }]);
  // The MP4 copy is cut to the clip length; the MKV keeps the whole take.
  assert.deepEqual(calls.cut, [3000]);
  // The window is checked right after the recorder picks it, and again before the stop.
  assert.deepEqual(captures, [{ hwnd: window.hwnd }, window, window]);
  assert.equal(clip.window_checks, 2);
  assert.equal(clip.audio.recorded, true);
  assert.equal(clip.audio.game.track, 1);
  assert.equal(clip.audio.game.silent, false);
  assert.ok(clip.audio.game.peak_dbfs > -30);
  assert.equal(clip.audio.voice_in, undefined);
  assert.equal(clip.check.stems[0].name, 'game');
  assert.deepEqual(clip.timeline, { schema: 'uefnmcp.take_timeline/1' });
  assert.equal(clip.original.path, join(takeDir, 'take.mkv'));
  assert.equal(await readFile(clip.original.path, 'utf8'), 'mkv take');
  for (const media of [clip, clip.poster]) {
    const data = await readFile(media.path);
    assert.equal(media.bytes, data.length);
    assert.equal(media.sha256, createHash('sha256').update(data).digest('hex'));
  }
});

test('a recorder that was already running is left running after the clip', async t => {
  const deps = await fixture(t);
  deps.capture = async () => titled(window);
  deps.wait = async () => {};
  deps.check = fakeCheck();
  let takeDir;
  const { recorder, calls } = scriptedRecorder({
    status: { running: true },
    onStart: ({ output_dir }) => { takeDir = output_dir; },
    stop: async () => {
      const { source, copy } = await takeFiles(takeDir);
      return { ok: true, source_path: source, path: copy, bytes: 8, sha256: 'a'.repeat(64), check_clip: { path: copy, finalMixTrack: 0, stems: [{ track: 1, name: 'game' }] } };
    },
  });
  deps.recorder = recorder;
  const clip = await recordPlaytestClip(args, deps);
  assert.equal(clip.ok, true, JSON.stringify(clip));
  assert.deepEqual(calls.stop, [{ take_id: 'take-1', keep_open: true }]);
});

test('without the recorder the clip is video only and says why there is no sound', async t => {
  const reasons = [
    ['window_title_unavailable', { capture: () => frame(window) }],
    ['window_title_not_unique', { capture: () => titled(window, { title_unique: false }) }],
    ['recorder_not_installed', { status: { installed: false } }],
    ['recorder_busy_with_take', { status: { running: true, recording: true } }],
    ['node_too_old', { status: { ok: false, code: 'node_too_old', error: 'Node.js 22 or later is needed.' } }],
    ['window_ambiguous', { start: { ok: false, code: 'window_ambiguous', error: 'More than one window has that exact title.' } }],
  ];
  for (const [code, options] of reasons) {
    const deps = await fixture(t);
    deps.capture = async () => (options.capture ?? (() => titled(window)))();
    deps.wait = async () => assert.fail('no take was started');
    deps.check = fakeCheck();
    deps.encode = async ({ path }) => { await writeFile(path, 'video only'); };
    const { recorder, calls } = scriptedRecorder({
      status: options.status, start: options.start ?? {},
      after: { ok: true, installed: true, running: true, recording: false },
    });
    deps.recorder = recorder;
    const clip = await recordPlaytestClip(args, deps);
    assert.equal(clip.ok, true, `${code}: ${JSON.stringify(clip)}`);
    assert.equal(clip.backend, 'printwindow');
    assert.equal(clip.audio.recorded, false);
    assert.equal(clip.audio.code, code);
    assert.ok(clip.audio.note.length > 20, code);
    // A recorder this clip opened is closed again when its take could not start.
    assert.deepEqual(calls.stop, code === 'window_ambiguous' ? [{ keep_open: false, idle_only: true }] : [], code);
  }
});

test('a voice test needs the recorder and is not recorded without it', async t => {
  const deps = await fixture(t);
  deps.capture = async () => titled(window);
  deps.encode = async () => assert.fail('a voice test is never recorded without its voice track');
  deps.recorder = scriptedRecorder({ status: { installed: false } }).recorder;
  const clip = await recordPlaytestClip({ ...args, voice_device: 'CABLE Output (VB-Audio Virtual Cable)' }, deps);
  assert.equal(clip.ok, false);
  assert.equal(clip.code, 'voice_test_needs_recorder');
  assert.equal(clip.audio.code, 'recorder_not_installed');
  assert.deepEqual(await readdir(deps.outputRoot), []);
});

test('a voice test fails when the voice did not reach its track, and keeps the take', async t => {
  for (const [peak, ok] of [[-80, false], [null, false], [-14, true]]) {
    const deps = await fixture(t);
    deps.capture = async () => titled(window);
    deps.wait = async () => {};
    deps.check = fakeCheck(({ stems }) => ({
      stems: stems.map(stem => ({ ...stem, peakDbfs: stem.name === 'voice_in' ? peak : -6 })),
      findings: peak === -80 ? [{ code: 'stem_silent', detail: 'voice_in: peak at or below -60 dBFS' }] : [],
      verdict: peak === -80 ? 'FAIL' : 'PASS',
    }));
    let takeDir;
    const { recorder, calls } = scriptedRecorder({
      onStart: ({ output_dir }) => { takeDir = output_dir; },
      stop: async () => {
        const { source, copy } = await takeFiles(takeDir);
        return { ok: true, source_path: source, path: copy, bytes: 8, sha256: 'b'.repeat(64),
          check_clip: { path: copy, finalMixTrack: 0, stems: [{ track: 1, name: 'game' }, { track: 2, name: 'voice_in' }] } };
      },
    });
    deps.recorder = recorder;
    const clip = await recordPlaytestClip({ ...args, voice_device: 'CABLE Output (VB-Audio Virtual Cable)' }, deps);
    assert.equal(calls.start[0].args.voice_device, 'CABLE Output (VB-Audio Virtual Cable)');
    assert.equal(clip.ok, ok, JSON.stringify(clip));
    assert.equal(clip.audio.voice_in.track, 2);
    assert.equal(clip.audio.voice_in.silent, peak === null ? null : peak <= -60);
    if (!ok) assert.equal(clip.code, 'voice_not_recorded');
    assert.equal(await readFile(clip.path, 'utf8'), 'mp4 take');
  }
});

test('levels are reported, while other findings and a changed window make the clip fail', async t => {
  const cases = [
    ['level findings only', { findings: [{ code: 'mix_loudness', detail: 'quiet' }, { code: 'stem_silent', detail: 'game' }], verdict: 'FAIL' }, true],
    ['a hard finding', { findings: [{ code: 'video_missing', detail: 'no video' }], verdict: 'FAIL' }, false],
    ['not measured', { findings: [], verdict: 'INDETERMINATE' }, false],
  ];
  for (const [name, report, ok] of cases) {
    const deps = await fixture(t);
    deps.capture = async () => titled(window);
    deps.wait = async () => {};
    deps.check = fakeCheck(({ stems }) => ({ ...report, stems: stems.map(stem => ({ ...stem, peakDbfs: -70 })) }));
    let takeDir;
    deps.recorder = scriptedRecorder({
      onStart: ({ output_dir }) => { takeDir = output_dir; },
      stop: async () => {
        const { source, copy } = await takeFiles(takeDir);
        return { ok: true, source_path: source, path: copy, bytes: 8, sha256: 'c'.repeat(64), check_clip: { path: copy, finalMixTrack: 0, stems: [{ track: 1, name: 'game' }] } };
      },
    }).recorder;
    const clip = await recordPlaytestClip(args, deps);
    assert.equal(clip.ok, ok, name);
    assert.equal(clip.audio.game.silent, true, name);
    assert.match(clip.audio.note, /silent/, name);
  }

  const deps = await fixture(t);
  let count = 0;
  deps.capture = async () => (++count === 1 ? titled(window) : titled({ ...window, pid: 99 }));
  deps.wait = async () => {};
  deps.check = fakeCheck();
  let takeDir;
  deps.recorder = scriptedRecorder({
    onStart: ({ output_dir }) => { takeDir = output_dir; },
    stop: async () => {
      const { source, copy } = await takeFiles(takeDir);
      return { ok: true, source_path: source, path: copy, bytes: 8, sha256: 'd'.repeat(64), check_clip: { path: copy, finalMixTrack: 0, stems: [] } };
    },
  }).recorder;
  const changed = await recordPlaytestClip(args, deps);
  assert.equal(changed.ok, false);
  assert.equal(changed.code, 'window_identity_changed');
  assert.equal(await readFile(changed.path, 'utf8'), 'mp4 take');
});

test('a take whose inspection fails is kept and reported, and a failed stop is reported', async t => {
  const deps = await fixture(t);
  deps.capture = async () => titled(window);
  deps.wait = async () => {};
  deps.check = async () => { throw new Error('ffprobe was not found'); };
  let takeDir;
  deps.recorder = scriptedRecorder({
    onStart: ({ output_dir }) => { takeDir = output_dir; },
    stop: async () => {
      const { source, copy } = await takeFiles(takeDir);
      return { ok: true, source_path: source, path: copy, bytes: 8, sha256: 'e'.repeat(64), check_clip: { path: copy, finalMixTrack: 0, stems: [] } };
    },
  }).recorder;
  const unchecked = await recordPlaytestClip(args, deps);
  assert.equal(unchecked.ok, false);
  assert.equal(unchecked.code, 'check_failed');
  assert.match(unchecked.error, /ffprobe was not found/);
  assert.equal(await readFile(unchecked.path, 'utf8'), 'mp4 take');
  assert.equal(unchecked.original.path, join(takeDir, 'take.mkv'));

  deps.recorder = scriptedRecorder({ stop: async () => ({ ok: false, code: 'take_not_finalized', error: 'OBS stopped but the recording file is missing or empty.' }) }).recorder;
  const unstopped = await recordPlaytestClip(args, deps);
  assert.equal(unstopped.ok, false);
  assert.equal(unstopped.code, 'take_not_finalized');
  assert.equal(unstopped.audio.recorded, false);
});

test('cancelling during the clip stops the take and removes it', async t => {
  const deps = await fixture(t);
  const controller = new AbortController();
  deps.signal = controller.signal;
  deps.capture = async () => titled(window);
  deps.check = async () => assert.fail('a cancelled take is not inspected');
  let takeDir;
  const { recorder, calls } = scriptedRecorder({
    onStart: ({ output_dir }) => { takeDir = output_dir; setImmediate(() => controller.abort()); },
    stop: async () => { await takeFiles(takeDir); return { ok: true, path: join(takeDir, 'take.mp4') }; },
  });
  deps.recorder = recorder;
  await assert.rejects(recordPlaytestClip(args, deps), { name: 'AbortError' });
  assert.deepEqual(calls.stop, [{ take_id: 'take-1', keep_open: false }]);
  assert.deepEqual(await readdir(deps.outputRoot), []);
});

test('the recorder finds the window by title, so a title that changes or is reused during the clip leaves it unverified', async t => {
  const cases = [
    ['title_changed', [titled(window), titled(window), titled(window, { title: 'Another title' })]],
    ['title_reused', [titled(window), titled(window), titled(window, { title_unique: false })]],
    // Right after the recorder picked its window.
    ['title_changed', [titled(window), titled(window, { title: 'Another title' }), titled(window)]],
  ];
  for (const [detail, shots] of cases) {
    const deps = await fixture(t);
    let count = 0;
    deps.capture = async () => shots[Math.min(count++, shots.length - 1)];
    deps.wait = async () => {};
    deps.check = fakeCheck();
    let takeDir;
    deps.recorder = scriptedRecorder({
      onStart: ({ output_dir }) => { takeDir = output_dir; },
      stop: async () => {
        const { source, copy } = await takeFiles(takeDir);
        return { ok: true, source_path: source, path: copy, bytes: 8, sha256: 'f'.repeat(64), check_clip: { path: copy, finalMixTrack: 0, stems: [] } };
      },
    }).recorder;
    const clip = await recordPlaytestClip(args, deps);
    assert.equal(clip.ok, false, detail);
    assert.equal(clip.code, 'capture_unverified', detail);
    assert.equal(clip.capture_lapse, detail);
    assert.equal(await readFile(clip.path, 'utf8'), 'mp4 take');
  }
});

test('a longer clip is checked every five seconds, and a lapse in the middle is not hidden by a good end', async t => {
  const deps = await fixture(t);
  const shots = [titled(window), titled(window), titled(window), titled(window, { title_unique: false }), titled(window)];
  let count = 0;
  deps.capture = async () => shots[Math.min(count++, shots.length - 1)];
  const waited = [];
  deps.wait = async ms => { waited.push(ms); };
  deps.check = fakeCheck();
  let takeDir;
  deps.recorder = scriptedRecorder({
    onStart: ({ output_dir }) => { takeDir = output_dir; },
    stop: async () => {
      const { source, copy } = await takeFiles(takeDir);
      return { ok: true, source_path: source, path: copy, bytes: 8, sha256: 'f'.repeat(64), check_clip: { path: copy, finalMixTrack: 0, stems: [] } };
    },
  }).recorder;
  const clip = await recordPlaytestClip({ ...args, durationSeconds: 12 }, deps);
  assert.deepEqual(waited, [5000, 5000, 2000]);
  assert.equal(clip.window_checks, 4);
  assert.equal(count, 5);
  assert.equal(clip.code, 'capture_unverified');
  assert.equal(clip.capture_lapse, 'title_reused');
});

test('a take stopped by another call is reported, and another take that started meanwhile is not taken as the clip', async t => {
  const stops = [
    // The recorder refused: another take is running, and it was left running.
    [{ ok: false, code: 'take_mismatch', error: 'not this take' }, 'take_mismatch'],
    // The clip's take had already been stopped, and nothing is recording now.
    [{ ok: false, code: 'not_recording', error: 'no take' }, 'not_recording'],
    // A stop that reports another take is never this clip.
    [{ ok: true, take_id: 'take-2', path: 'x.mp4', bytes: 8, sha256: '0'.repeat(64) }, 'take_mismatch'],
  ];
  for (const [answer, code] of stops) {
    const deps = await fixture(t);
    deps.capture = async () => titled(window);
    deps.wait = async () => {};
    deps.check = async () => assert.fail('an incomplete clip is not inspected');
    const { recorder, calls } = scriptedRecorder({ stop: async () => answer });
    deps.recorder = recorder;
    const clip = await recordPlaytestClip(args, deps);
    assert.deepEqual(calls.stop, [{ take_id: 'take-1', keep_open: false }], code);
    assert.equal(clip.ok, false, code);
    assert.equal(clip.code, code);
    assert.equal(clip.take_id, 'take-1');
    assert.match(clip.error, /stopped by another call/);
    assert.equal(clip.path, undefined);
    assert.equal(clip.audio.recorded, false);
  }
});

test('a stop refused while another call holds the recorder is asked again, and a stop that stays busy is reported', async t => {
  const deps = await fixture(t);
  deps.capture = async () => titled(window);
  const waited = [];
  deps.wait = async ms => { waited.push(ms); };
  deps.check = fakeCheck();
  let takeDir;
  let busy = 2;
  const { recorder, calls } = scriptedRecorder({
    onStart: ({ output_dir }) => { takeDir = output_dir; },
    stop: async () => {
      if (busy-- > 0) return { ok: false, code: 'recorder_busy', error: 'another call' };
      const { source, copy } = await takeFiles(takeDir);
      return { ok: true, source_path: source, path: copy, bytes: 8, sha256: 'f'.repeat(64), check_clip: { path: copy, finalMixTrack: 0, stems: [] } };
    },
  });
  deps.recorder = recorder;
  const clip = await recordPlaytestClip(args, deps);
  assert.equal(clip.ok, true, JSON.stringify(clip));
  assert.equal(calls.stop.length, 3);
  assert.deepEqual(waited.filter(ms => ms === 1000), [1000, 1000]);

  const stuck = await fixture(t);
  stuck.capture = async () => titled(window);
  stuck.wait = async () => {};
  stuck.check = async () => assert.fail('a clip whose take was never stopped is not inspected');
  const held = scriptedRecorder({ stop: async () => ({ ok: false, code: 'recorder_busy', error: 'another call' }) });
  stuck.recorder = held.recorder;
  const refused = await recordPlaytestClip(args, stuck);
  assert.equal(held.calls.stop.length, 31);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'recorder_busy');
  assert.equal(refused.audio.recorded, false);
});

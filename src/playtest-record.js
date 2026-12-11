// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { checkClip, MAX_PLAYTEST_VIDEO_BYTES } from './check-clip.js';
import { recordingStatus, startRecording, stopRecording } from './portable-recorder.js';
import { captureWindow, captureWindowSelector } from './window-capture.js';

const exec = promisify(execFile);
const FPS = 30;
const MAX_POSTER_BYTES = 2 * 1024 * 1024;
const frameReader = fileURLToPath(new URL('../client/uefn_cu_bridge.py', import.meta.url));
const captureSchema = z.strictObject({
  source: z.enum(['fortnite', 'uefn']).describe('Capture target from list_playtest_sources'),
  window: z.strictObject({
    hwnd: z.union([z.string(), z.number()]),
    pid: z.number().optional(),
    process_started: z.string().optional(),
  }).describe('Explicit window handle with optional PID and process start pins from a scoped capture'),
  durationSeconds: z.number().int().min(2).max(120).default(30),
  poster: z.boolean().default(false).describe('Extract a local JPEG from the checked video'),
  voice_device: z.string().min(1).max(200).optional()
    .describe('A voice test: the capture device (from list_audio_devices) that carries the microphone or generated voice. It is recorded on its own track and must be heard there. Needs the private recorder'),
});
// Findings about loudness only. They are reported, and do not make a recorded clip invalid.
const LEVEL_FINDINGS = new Set(['mix_loudness', 'mix_peak', 'stem_silent']);
const SILENT_DBFS = -60;
const AUDIO_NOTES = {
  window_title_unavailable: 'The window\'s title was not reported (an older computer-use bridge, or the window is not listed), so the recorder cannot be held to this window. Update the client and restart the bridge.',
  window_title_not_unique: 'Another window of this application has the same title, so the recorder cannot be held to this window.',
  recorder_not_installed: 'The private recorder is not installed. Call install_recorder once to record the game sound with every clip.',
  recorder_busy_with_take: 'The private recorder is recording another take, which has the sound. This clip is video only.',
};
const defaultRecorder = { status: recordingStatus, start: startRecording, stop: stopRecording, deps: {} };
// OBS finds the window by its title, executable and class, never by handle. The bridge checks the pinned window
// (handle, process, start time) still has that title, and that no other window of the application has it, right after
// the recorder picks its window, this often during the clip, and at the end.
const WINDOW_CHECK_MS = 5000;
const STOP_RETRIES = 30;
const STOP_RETRY_MS = 1000;

async function windowCheck(capture, source, identity, title) {
  try {
    const { out } = await capture({ target: source, window: identity, captureTimeout: 5, timeoutMs: 8000 });
    const now = captureWindowSelector({ hwnd: out.window.hwnd, pid: out.window.pid, process_started: out.window.process_started });
    if (!Object.keys(identity).every(key => identity[key] === now[key])) return { code: 'window_identity_changed' };
    if (out.title !== title) return { code: 'capture_unverified', detail: 'title_changed' };
    if (out.title_unique !== true) return { code: 'capture_unverified', detail: 'title_reused' };
    return null;
  } catch {
    return { code: 'window_identity_changed' };
  }
}

function waitFor(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    signal?.addEventListener('abort', stop, { once: true });
  });
}

const unavailable = (code, note) => ({ recorded: false, code, note: AUDIO_NOTES[code] || note || 'The private recorder could not record this clip.' });

/**
 * The clip through the private recorder, held to the exact window: game sound on its own track, the voice device on
 * another when asked, and the mix. Returns { audio } when the recorder cannot start, so nothing was recorded; returns
 * { result } once a take was started.
 */
async function recordWithSound({ source, identity, title, titleUnique, seconds, dir, voiceDevice }, {
  recorder, capture, check, wait, ffmpeg, ffprobe, signal,
}) {
  if (!title || !titleUnique) return { audio: unavailable(title ? 'window_title_not_unique' : 'window_title_unavailable') };
  const status = await recorder.status({}, recorder.deps);
  if (!status.ok) return { audio: unavailable(status.code, status.error) };
  if (!status.installed) return { audio: unavailable('recorder_not_installed') };
  if (status.recording) return { audio: unavailable('recorder_busy_with_take') };
  const start = await recorder.start({ source, output_dir: dir, max_minutes: Math.ceil(seconds / 60) + 1, ...(voiceDevice ? { voice_device: voiceDevice } : {}) },
    { ...recorder.deps, take: { windowExactTitle: title } });
  if (!start.ok) {
    // A recorder this call opened is closed again; one that was already running is left as it was.
    if (!status.running && !['recorder_busy', 'recorder_unresponsive', 'already_recording'].includes(start.code)) {
      const after = await recorder.status({}, recorder.deps).catch(() => null);
      // idle_only: the recorder is closed only if no take is recording by the time the stop holds the recorder lock.
      if (after?.running && !after.recording && after.responsive !== false) await recorder.stop({ keep_open: false, idle_only: true }, recorder.deps).catch(() => null);
    }
    return { audio: unavailable(start.code, start.error) };
  }

  const lapses = [];
  let windowChecks = 0;
  const look = async () => {
    windowChecks++;
    const lapse = await windowCheck(capture, source, identity, title);
    if (lapse && !lapses.some(seen => seen.code === lapse.code && seen.detail === lapse.detail)) lapses.push(lapse);
  };
  let aborted = null;
  try {
    await look();
    for (let left = seconds * 1000; left > 0;) {
      const step = Math.min(WINDOW_CHECK_MS, left);
      await wait(step, signal);
      left -= step;
      await look();
    }
  } catch (error) { aborted = error; }
  // Only this clip's take is stopped. The MP4 copy is cut to the clip length (the MKV keeps the whole take), so it
  // stays within the upload bounds.
  // Another call or client may hold the recorder for a moment, so a busy or slow recorder is asked again.
  let stop;
  for (let attempt = 0; ; attempt++) {
    stop = await recorder.stop({ take_id: start.take_id, keep_open: Boolean(status.running) }, { ...recorder.deps, copyDurationMs: seconds * 1000 });
    if (!['recorder_busy', 'recorder_unresponsive'].includes(stop.code) || attempt >= STOP_RETRIES) break;
    await wait(STOP_RETRY_MS);
  }
  if (aborted) throw aborted;
  const base = { source, window: identity, backend: 'recorder', take_id: start.take_id ?? null, startedAt: start.film_started_at ?? null, window_checks: windowChecks };
  if (!stop.ok || stop.take_id !== start.take_id) {
    const elsewhere = !stop.ok ? ['take_mismatch', 'not_recording'].includes(stop.code) : true;
    const code = stop.ok ? 'take_mismatch' : stop.code;
    const error = elsewhere ? 'This clip\'s take was stopped by another call before the clip ended, so the clip is incomplete. Any other take was left running.' : stop.error;
    return { result: { ok: false, ...base, code, error, ...(stop.ok ? {} : stop.source_path ? { original: { path: stop.source_path } } : {}),
      audio: { recorded: false, code, note: error } } };
  }
  const path = stop.path;
  let report;
  try {
    report = await check({ path, finalMixTrack: stop.check_clip?.finalMixTrack ?? 0, stems: stop.check_clip?.stems ?? [] },
      { ffprobe, ffmpeg, freshlyFinalized: true, signal });
  } catch (error) {
    signal?.throwIfAborted();
    // The take is kept: only its inspection failed.
    return { result: { ok: false, ...base, code: 'check_failed', error: `The take was recorded and kept, but check_clip could not inspect it: ${error.message}`,
      path, bytes: stop.bytes, sha256: stop.sha256, original: stop.source_path && stop.source_path !== path ? { path: stop.source_path } : null,
      audio: { recorded: true, streams: stop.audio_streams ?? [] }, timeline: stop.timeline ?? null } };
  }
  signal?.throwIfAborted();
  const level = name => {
    const stem = report.stems.find(entry => entry.name === name);
    if (!stem) return null;
    return { track: stem.track, peak_dbfs: stem.peakDbfs, silent: stem.peakDbfs === null ? null : stem.peakDbfs <= SILENT_DBFS };
  };
  const game = level('game');
  const voice = voiceDevice ? level('voice_in') : null;
  const hard = report.findings.filter(finding => !LEVEL_FINDINGS.has(finding.code));
  const audio = { recorded: true, streams: stop.audio_streams ?? [], game, ...(voiceDevice ? { voice_in: voice } : {}) };
  if (game?.silent) audio.note = 'The game track is silent: the game made no sound, or its sound did not reach the recorder.';
  const lapse = lapses.find(entry => entry.code === 'window_identity_changed') ?? lapses[0] ?? null;
  const result = {
    ok: report.verdict !== 'INDETERMINATE' && hard.length === 0 && !lapse,
    ...base, recordedAt: new Date().toISOString(),
    requestedDurationSeconds: seconds, durationSeconds: report.video?.durationSeconds ?? null,
    path, mimeType: /\.mp4$/i.test(path) ? 'video/mp4' : 'video/x-matroska', bytes: stop.bytes, sha256: stop.sha256,
    original: stop.source_path && stop.source_path !== path ? { path: stop.source_path } : null,
    audio, timeline: stop.timeline ?? null, check: report,
    ...(stop.over_upload_limit ? { over_upload_limit: true, upload_note: stop.upload_note } : {}),
  };
  if (lapse?.code === 'window_identity_changed') {
    result.code = 'window_identity_changed';
    result.error = 'The selected window closed or changed during the clip. The take is kept.';
  } else if (lapse) {
    result.code = 'capture_unverified';
    result.capture_lapse = lapse.detail;
    result.error = lapse.detail === 'title_changed'
      ? 'The window\'s title changed during the clip. The recorder finds a window by its title, so the take may show another window. The take is kept.'
      : 'Another window of the application took the same title during the clip. The recorder finds a window by its title, so the take may show that window. The take is kept.';
  } else if (voiceDevice && voice?.silent !== false) {
    result.ok = false;
    result.code = 'voice_not_recorded';
    result.error = 'The voice did not reach its input track (voice_in is silent or missing). Check the routing with check_virtual_mic_loopback, then record again.';
  }
  return { result };
}


function encodeArgs(width, height, seconds, path) {
  return [
    '-nostdin', '-n', '-hide_banner', '-loglevel', 'error', '-xerror',
    '-f', 'rawvideo', '-pixel_format', 'bgra', '-video_size', `${width}x${height}`, '-framerate', String(FPS), '-i', 'pipe:0',
    '-map', '0:v:0', '-an', '-sn', '-dn', '-t', String(seconds),
    '-vf', 'scale=min(iw\\,1920):min(ih\\,1080):force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p',
    '-maxrate', '5M', '-bufsize', '10M', '-threads:v', '4', '-movflags', '+faststart', path,
  ];
}

async function encodeWindow({ source, window, width, height, seconds, path }, { ffmpeg, python, signal, launch }) {
  const deadline = AbortSignal.timeout((seconds + 12) * 1000);
  const bounds = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const children = [];
  const start = (binary, argv, stdio, label) => {
    const child = launch(binary, argv, { stdio, windowsHide: true, signal: bounds, killSignal: 'SIGKILL' });
    let error;
    child.on('error', value => { error = value; });
    const closed = new Promise(resolve => child.once('close', code => resolve({ code, error, label })));
    children.push({ child, closed });
    return { child, closed };
  };
  try {
    const encoder = start(ffmpeg, encodeArgs(width, height, seconds, path), ['pipe', 'ignore', 'ignore'], 'FFmpeg encoder');
    const reader = start(python, ['-I', '-B', frameReader, '--window-capture-video'], ['pipe', 'pipe', 'ignore'], 'Windows frame reader');
    const transfer = pipeline(reader.child.stdout, encoder.child.stdin, { signal: bounds });
    reader.child.stdin.on('error', () => {});
    reader.child.stdin.end(JSON.stringify({ target: source, window, width, height, seconds }) + '\n');
    const completed = async operation => {
      const { code, error, label } = await operation.closed;
      if (code !== 0) throw new Error(error?.code === 'ENOENT' ? `${label} executable not found` : `${label} could not finish the scoped recording`);
    };
    await Promise.all([completed(reader), completed(encoder), transfer]);
  } catch (error) {
    signal?.throwIfAborted();
    if (deadline.aborted) throw new Error('Window recording exceeded its capture deadline');
    if (error.code === 'EPIPE' || error.code === 'ERR_STREAM_PREMATURE_CLOSE') throw new Error('Windows frame reader or FFmpeg encoder closed before the clip completed');
    throw error;
  } finally {
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    await Promise.all(children.map(({ closed }) => closed));
  }
}

async function fileReceipt(path, mimeType, maxBytes, signal, original) {
  if (!original.isFile() || original.size < 1 || original.size > maxBytes) throw new Error('Capture output is empty or exceeds its size limit');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  const after = await stat(path);
  if (after.size !== original.size || after.mtimeMs !== original.mtimeMs || after.ino !== original.ino) {
    throw new Error('Capture output changed during validation');
  }
  return { path, mimeType, bytes: after.size, sha256: hash.digest('hex') };
}

/** Encode one explicitly selected Windows app window, then inspect the finalized file. */
export async function recordPlaytestClip(input, {
  platform = process.platform, env = process.env, outputRoot = tmpdir(),
  capture = captureWindow, exec: execute = exec, encode = encodeWindow, launch = spawn, signal,
  recorder = defaultRecorder, check = checkClip, wait = waitFor,
} = {}) {
  const { source, window, durationSeconds, poster, voice_device: voiceDevice } = captureSchema.parse(input);
  const wanted = captureWindowSelector(window);
  if (platform !== 'win32') throw new Error('Playtest window recording requires Windows');
  const root = await realpath(outputRoot);
  if (/^[/\\]{2}/.test(root)) throw new Error('Playtest recording requires a local output directory');
  signal?.throwIfAborted();
  const { out } = await capture({ target: source, window: wanted, captureTimeout: 5, timeoutMs: 8000 });
  signal?.throwIfAborted();
  const { hwnd, pid, process_started } = out.window;
  const identity = captureWindowSelector({ hwnd, pid, process_started });
  const { width, height, title = null, title_unique: titleUnique = false } = out;
  if (!identity.pid || !identity.process_started || Object.keys(wanted).some(key => wanted[key] !== identity[key])) {
    throw new Error('Could not verify the selected window identity');
  }

  const ffmpeg = env.UEFN_PLAYTEST_FFMPEG || 'ffmpeg';
  const ffprobe = env.UEFN_PLAYTEST_FFPROBE || 'ffprobe';
  const python = env.UEFN_CU_PYTHON || 'python';
  const dir = await mkdtemp(join(root, 'uefn-playtest-clip-'));
  const path = join(dir, 'clip.mp4');
  const run = async (argv, timeout) => {
    try {
      await execute(ffmpeg, argv, { timeout, signal, windowsHide: true, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' });
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === 'ENOENT') throw new Error('FFmpeg is required on PATH or via UEFN_PLAYTEST_FFMPEG');
      throw new Error('FFmpeg could not extract the clip poster');
    }
  };
  const addPoster = async (result, video) => {
    if (!poster || !result.ok) return result;
    const frame = join(dir, 'poster.jpg');
    try {
      await run(['-nostdin', '-n', '-hide_banner', '-loglevel', 'error', '-xerror', '-protocol_whitelist', 'file',
        '-format_whitelist', 'mov,matroska', '-ss', '0.5', '-i', video, '-map', '0:v:0', '-frames:v', '1',
        '-vf', 'scale=960:-2', '-q:v', '3', '-threads:v', '1', '-update', '1', frame], 12_000);
      result.poster = await fileReceipt(frame, 'image/jpeg', MAX_POSTER_BYTES, signal, await stat(frame));
    } catch {
      signal?.throwIfAborted();
      await rm(frame, { force: true }).catch(() => {});
      result.posterError = 'The video passed inspection. A checked JPEG poster was not produced.';
    }
    return result;
  };
  try {
    const sound = await recordWithSound({ source, identity, title, titleUnique, seconds: durationSeconds, dir, voiceDevice },
      { recorder, capture, check, wait, ffmpeg, ffprobe, signal });
    if (sound.result) return await addPoster(sound.result, sound.result.path);
    if (voiceDevice) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      return { ok: false, code: 'voice_test_needs_recorder', source, window: identity,
        error: `A voice test records the voice on its own track, which needs the private recorder. ${sound.audio.note}`, audio: sound.audio };
    }
    const startedAt = new Date().toISOString();
    await encode({ source, window: identity, width, height, seconds: durationSeconds, path }, { ffmpeg, python, signal, launch });
    const recordedAt = new Date().toISOString();
    const file = await stat(path);
    if (!file.isFile() || !file.size || file.size > MAX_PLAYTEST_VIDEO_BYTES) throw new Error('Capture output is empty or exceeds its size limit');
    // This unique file has just been closed by the encoder we awaited. The checker
    // still verifies that its size, inode and mtime are stable during inspection.
    const report = await check({ path, allowVideoOnly: true }, { ffprobe, ffmpeg, freshlyFinalized: true, signal });
    signal?.throwIfAborted();
    const duration = report.video?.durationSeconds ?? null;
    if (report.verdict === 'PASS' && (report.video.codec !== 'h264' || report.video.pixelFormat !== 'yuv420p'
      || report.audioTracks.length !== 0 || Math.abs(duration - durationSeconds) > 0.1)) {
      report.findings.push({ code: 'recording_contract', detail: 'Expected H.264/yuv420p video only at the requested duration' });
      report.verdict = 'FAIL';
    }
    const result = {
      ok: report.verdict === 'PASS', source, window: identity, backend: 'printwindow', startedAt, recordedAt,
      requestedDurationSeconds: durationSeconds, durationSeconds: duration,
      ...await fileReceipt(path, 'video/mp4', MAX_PLAYTEST_VIDEO_BYTES, signal, file), audio: sound.audio, check: report,
    };
    return await addPoster(result, path);
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export function registerPlaytestRecord(server) {
  let recording = false;
  server.registerTool('record_playtest_clip', {
    description: 'Record an explicit Fortnite or UEFN window on Windows for 2 to 120 seconds. With the private recorder installed (install_recorder), the clip has the game\'s own sound on its own track, the mix first, and voice_device on its own track for a voice test; the MKV original is kept. Without it, the clip is a video-only H.264 MP4 and audio.recorded is false with the reason. Uses check_clip and returns duration, bytes, SHA-256, track levels and an optional JPEG poster.',
    inputSchema: captureSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async (args, extra) => {
    const response = value => ({ isError: !value.ok, content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value });
    if (recording) return response({ ok: false, error: 'A playtest recording is already running on this client' });
    recording = true;
    const progressToken = extra._meta?.progressToken;
    let timer;
    if (progressToken !== undefined) {
      let progress = 0;
      timer = setInterval(() => {
        void extra.sendNotification({ method: 'notifications/progress', params: {
          progressToken, progress: ++progress, message: 'Recording and checking the local playtest clip',
        } }).catch(() => {});
      }, 5000);
      timer.unref();
    }
    try {
      return response(await recordPlaytestClip(args, { signal: extra.signal }));
    } catch (error) {
      return response({ ok: false, error: error.message });
    } finally {
      clearInterval(timer);
      recording = false;
    }
  });
}

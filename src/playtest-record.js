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
});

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
} = {}) {
  const { source, window, durationSeconds, poster } = captureSchema.parse(input);
  const wanted = captureWindowSelector(window);
  if (platform !== 'win32') throw new Error('Playtest window recording requires Windows');
  const root = await realpath(outputRoot);
  if (/^[/\\]{2}/.test(root)) throw new Error('Playtest recording requires a local output directory');
  signal?.throwIfAborted();
  const { out } = await capture({ target: source, window: wanted, captureTimeout: 5, timeoutMs: 8000 });
  signal?.throwIfAborted();
  const { hwnd, pid, process_started } = out.window;
  const identity = captureWindowSelector({ hwnd, pid, process_started });
  const { width, height } = out;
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
  try {
    const startedAt = new Date().toISOString();
    await encode({ source, window: identity, width, height, seconds: durationSeconds, path }, { ffmpeg, python, signal, launch });
    const recordedAt = new Date().toISOString();
    const file = await stat(path);
    if (!file.isFile() || !file.size || file.size > MAX_PLAYTEST_VIDEO_BYTES) throw new Error('Capture output is empty or exceeds its size limit');
    // This unique file has just been closed by the encoder we awaited. The checker
    // still verifies that its size, inode and mtime are stable during inspection.
    const check = await checkClip({ path, allowVideoOnly: true }, { ffprobe, ffmpeg, freshlyFinalized: true, signal });
    signal?.throwIfAborted();
    const duration = check.video?.durationSeconds ?? null;
    if (check.verdict === 'PASS' && (check.video.codec !== 'h264' || check.video.pixelFormat !== 'yuv420p'
      || check.audioTracks.length !== 0 || Math.abs(duration - durationSeconds) > 0.1)) {
      check.findings.push({ code: 'recording_contract', detail: 'Expected H.264/yuv420p video only at the requested duration' });
      check.verdict = 'FAIL';
    }
    const result = {
      ok: check.verdict === 'PASS', source, window: identity, backend: 'printwindow', startedAt, recordedAt,
      requestedDurationSeconds: durationSeconds, durationSeconds: duration,
      ...await fileReceipt(path, 'video/mp4', MAX_PLAYTEST_VIDEO_BYTES, signal, file), check,
    };
    if (poster && result.ok) {
      const frame = join(dir, 'poster.jpg');
      try {
        await run(['-nostdin', '-n', '-hide_banner', '-loglevel', 'error', '-xerror', '-protocol_whitelist', 'file',
          '-format_whitelist', 'mov', '-ss', '0.5', '-i', path, '-map', '0:v:0', '-frames:v', '1',
          '-vf', 'scale=960:-2', '-q:v', '3', '-threads:v', '1', '-update', '1', frame], 12_000);
        result.poster = await fileReceipt(frame, 'image/jpeg', MAX_POSTER_BYTES, signal, await stat(frame));
      } catch {
        signal?.throwIfAborted();
        await rm(frame, { force: true }).catch(() => {});
        result.posterError = 'The MP4 passed inspection. A checked JPEG poster was not produced.';
      }
    }
    return result;
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export function registerPlaytestRecord(server) {
  let recording = false;
  server.registerTool('record_playtest_clip', {
    description: 'Record an explicit Fortnite or UEFN window on Windows to a bounded local H.264 MP4. Video only. Uses check_clip and returns duration, bytes, SHA-256 and an optional JPEG poster.',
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

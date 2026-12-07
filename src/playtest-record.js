// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// record_playtest_clip: record the scoped Fortnite or UEFN game window for a
// bounded duration with ffmpeg gdigrab, QA the finished file with check_clip,
// grab a poster frame, and optionally publish the clip as a video share
// (plus private playtest evidence when run_id is set).
//
// gdigrab reads the window by title; nothing is focused, raised, moved or
// closed. The window is resolved read-only from the target process, the same
// executable scope capture_playtest_frame uses.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { CAPTURE_EXECUTABLES } from './window-capture.js';
import { checkClip } from './check-clip.js';
import { decodePowerShellOutput, powershellExe } from './epic-update-state.js';
import { MAX_POSTER_BYTES, MAX_VIDEO_SHARE_BYTES, isMp4Head, shareVideo, uploadSharePoster } from './share-screenshot.js';
import { PlaytestHostedClient } from './playtest-hosted.js';

export const DEFAULT_CLIP_SECONDS = 30;
export const MAX_CLIP_SECONDS = 120;
// check_clip needs at least two seconds of media.
export const MIN_CLIP_SECONDS = 2;
export const DEFAULT_CLIP_FPS = 30;
export const POSTER_MAX_WIDTH = 1280;
const AUDIO_FINDINGS = new Set(['mix_missing']);

const fail = code => { throw new Error(code); };

/** Default 30 s; clamped into [2, 120]. Non-numbers fall back to the default. */
export function clampClipSeconds(value) {
  const requested = value === undefined || value === null || value === '' ? DEFAULT_CLIP_SECONDS : Number(value);
  const base = Number.isFinite(requested) ? requested : DEFAULT_CLIP_SECONDS;
  const seconds = Math.min(MAX_CLIP_SECONDS, Math.max(MIN_CLIP_SECONDS, Math.round(base * 10) / 10));
  return { requested: Number.isFinite(requested) ? requested : null, seconds, clamped: seconds !== requested };
}

export function clampFps(value) {
  const n = Number(value ?? DEFAULT_CLIP_FPS);
  return Number.isInteger(n) && n >= 24 && n <= 60 ? n : DEFAULT_CLIP_FPS;
}

/** ffmpeg arguments: gdigrab one titled window -> H.264 yuv420p MP4 with +faststart, no audio. */
export function recordClipArgs({ title, seconds, fps = DEFAULT_CLIP_FPS, out }) {
  if (typeof title !== 'string' || !title.trim() || title.length > 256 || /[\r\n\0]/.test(title)) fail('invalid_window_title');
  if (!(seconds >= MIN_CLIP_SECONDS && seconds <= MAX_CLIP_SECONDS)) fail('invalid_clip_duration');
  if (typeof out !== 'string' || extname(out).toLowerCase() !== '.mp4') fail('invalid_clip_path');
  return [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-n',
    '-f', 'gdigrab', '-framerate', String(fps), '-draw_mouse', '0', '-i', `title=${title}`,
    '-t', String(seconds),
    // libx264 + yuv420p need even dimensions; window client areas are often odd.
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-an', out,
  ];
}

/** ffmpeg arguments: one PNG frame from the finished clip, at most 1280 px wide. */
export function posterArgs({ clip, at = 1, out }) {
  return [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-n',
    '-ss', String(at), '-i', clip, '-frames:v', '1',
    '-vf', `scale='min(${POSTER_MAX_WIDTH},iw)':-2`, '-f', 'image2', '-c:v', 'png', out,
  ];
}

/** Read-only window list for one executable: [{ pid, hwnd, title }]. Windows only. */
export function listWindowsForExecutable(executable, { spawnFn = spawn, env = process.env, platform = process.platform, timeoutMs = 10_000 } = {}) {
  if (platform !== 'win32') return Promise.reject(new Error(`record_requires_windows: gdigrab window capture needs Windows (this process is ${platform})`));
  const name = basename(executable, extname(executable));
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(name)) return Promise.reject(new Error('invalid_capture_executable'));
  const script = `$ErrorActionPreference='SilentlyContinue'; @(Get-Process -Name '${name}' | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [pscustomobject]@{ pid = $_.Id; hwnd = [string][int64]$_.MainWindowHandle; title = $_.MainWindowTitle } }) | ConvertTo-Json -Compress`;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnFn(powershellExe(env, platform), ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch { reject(new Error('window_listing_unavailable')); return; }
    const chunks = [];
    const timer = setTimeout(() => { child.kill(); reject(new Error('window_listing_timeout')); }, timeoutMs);
    child.stdout.on('data', c => chunks.push(c));
    child.stderr?.resume();
    child.on('error', () => { clearTimeout(timer); reject(new Error('window_listing_unavailable')); });
    child.on('close', () => {
      clearTimeout(timer);
      const text = decodePowerShellOutput(Buffer.concat(chunks)).trim();
      if (!text) { resolve([]); return; }
      try {
        const parsed = JSON.parse(text);
        resolve((Array.isArray(parsed) ? parsed : [parsed]).map(w => ({ pid: Number(w.pid), hwnd: String(w.hwnd ?? ''), title: String(w.title ?? '') })));
      } catch { reject(new Error('window_listing_unparsable')); }
    });
  });
}

/** Pick exactly one titled main window of the target executable. */
export function selectCaptureWindow(windows, { window, window_title } = {}) {
  let list = (windows || []).filter(w => w && w.title && w.title.trim());
  if (window !== undefined) {
    if (!window || typeof window !== 'object' || Array.isArray(window)) fail('invalid_window_selector');
    if (window.hwnd !== undefined) list = list.filter(w => String(w.hwnd) === String(window.hwnd));
    if (window.pid !== undefined) list = list.filter(w => Number(w.pid) === Number(window.pid));
  }
  if (window_title !== undefined) list = list.filter(w => w.title === window_title);
  if (!list.length) fail('capture_window_not_found');
  if (list.length > 1) fail('capture_window_ambiguous: pass window {hwnd|pid} or window_title');
  return list[0];
}

function runFfmpeg(bin, args, { spawnFn, timeoutMs, timeoutCode, failCode }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnFn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch { reject(new Error('ffmpeg_unavailable: install ffmpeg on PATH or set UEFN_PLAYTEST_FFMPEG')); return; }
    let settled = false;
    const finish = (error) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(); };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(new Error(timeoutCode)); }, timeoutMs);
    // stderr can name the window; never returned.
    child.stderr?.resume();
    child.on('error', () => finish(new Error('ffmpeg_unavailable: install ffmpeg on PATH or set UEFN_PLAYTEST_FFMPEG')));
    child.on('close', code => finish(code === 0 ? null : new Error(failCode)));
  });
}

function defaultClipPath(target, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return join(tmpdir(), 'uefn-mcp-clips', `playtest-${target}-${stamp}.mp4`);
}

function pngSize(buf) {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

/** check_clip verdict with the expected audio findings removed (recording is video-only). */
export function videoVerdict(check) {
  if (!check || check.verdict === 'INDETERMINATE') return 'INDETERMINATE';
  const rest = (check.findings || []).filter(f => !AUDIO_FINDINGS.has(f.code));
  return rest.length ? 'FAIL' : 'PASS';
}

/**
 * Publish an already recorded clip: video share POST, poster PUT, then
 * playtest evidence (kind=video) when run_id is set. Size is checked first.
 */
export async function uploadRecordedClip(clip, args = {}, deps = {}) {
  const out = { ok: false };
  if (clip.bytes > MAX_VIDEO_SHARE_BYTES) {
    return { ok: false, error: { code: 'too_large', message: `clip is ${clip.bytes} bytes; limit is ${MAX_VIDEO_SHARE_BYTES}` } };
  }
  const buf = await (deps.readFile || readFile)(clip.path);
  if (buf.length !== clip.bytes || sha256(buf) !== clip.sha256) return { ok: false, error: { code: 'clip_changed', message: 'clip changed after recording' } };
  if (!isMp4Head(buf)) return { ok: false, error: { code: 'unsupported_type', message: 'clip is not an MP4 (ftyp box missing)' } };
  const opts = deps.shareOpts || {};
  const share = await (deps.shareVideo || shareVideo)({
    buf, local_path: clip.path, title: args.title, description: args.description, tags: args.tags,
    gallery: args.gallery, gallery_id: args.gallery_id, project_id: args.project_id, project_name: args.project_name,
    org_id: args.org_id, studio_gallery: args.studio_gallery, pin: args.pin === true,
  }, opts);
  out.share = share;
  if (!share?.ok) return { ...out, ok: false, error: share?.error || { code: 'share_failed', message: 'video share failed' } };
  if (clip.poster?.path) {
    const poster = await (deps.readFile || readFile)(clip.poster.path);
    out.poster = poster.length > MAX_POSTER_BYTES
      ? { ok: false, error: { code: 'too_large', message: `poster is ${poster.length} bytes; limit is ${MAX_POSTER_BYTES}` } }
      : await (deps.uploadSharePoster || uploadSharePoster)(share.id, poster, 'image/png', opts);
  }
  if (args.run_id) {
    if (!args.project_id) out.evidence = { ok: false, error: { code: 'project_id_required', message: 'run_id evidence needs project_id' } };
    else {
      try {
        const hosted = deps.hosted || new PlaytestHostedClient();
        const receipt = await hosted.upload(
          { project_id: args.project_id, org_id: args.org_id, run_id: args.run_id, client_id: args.client_id || `uefn-mcp-${hostname()}` },
          { bytes: buf, filename: basename(clip.path), kind: 'video', contentType: 'video/mp4', maxBytes: MAX_VIDEO_SHARE_BYTES, timeoutMs: 300_000 },
        );
        out.evidence = { ok: true, id: receipt.evidence?.id ?? null, sha256: receipt.evidence?.sha256 ?? null, revision: receipt.revision };
      } catch (error) {
        out.evidence = { ok: false, error: { code: 'evidence_upload_failed', message: String(error?.message || error).slice(0, 200) } };
      }
    }
  }
  out.ok = true;
  return out;
}

/**
 * Record, check, poster, optional upload.
 * Returns { ok, path, duration_seconds, bytes, sha256, poster, window, recording, check, video_verdict, upload? }.
 */
export async function recordPlaytestClip(args = {}, deps = {}) {
  const env = deps.env || process.env;
  const spawnFn = deps.spawn || spawn;
  const ffmpeg = deps.ffmpeg || env.UEFN_PLAYTEST_FFMPEG || 'ffmpeg';
  const ffprobe = deps.ffprobe || env.UEFN_PLAYTEST_FFPROBE || 'ffprobe';
  const target = args.source ?? 'fortnite';
  if (!Object.hasOwn(CAPTURE_EXECUTABLES, target)) fail('scoped_capture_required: source must be fortnite or uefn');
  const duration = clampClipSeconds(args.seconds);
  const fps = clampFps(args.fps);
  const path = args.output_path ?? defaultClipPath(target, deps.now?.() ?? new Date());
  if (typeof path !== 'string' || /^(?:[/\\]{2})/.test(path)) fail('network_paths_unsupported');
  if (extname(path).toLowerCase() !== '.mp4') fail('output_path_must_end_in_mp4');
  const exists = await (deps.stat || stat)(path).then(() => true, () => false);
  if (exists) fail('output_path_exists');

  const windows = await (deps.listWindows || (exe => listWindowsForExecutable(exe, { env })))(CAPTURE_EXECUTABLES[target]);
  const win = selectCaptureWindow(windows, { window: args.window, window_title: args.window_title });

  await (deps.mkdir || mkdir)(dirname(path), { recursive: true });
  const started = new Date().toISOString();
  await runFfmpeg(ffmpeg, recordClipArgs({ title: win.title, seconds: duration.seconds, fps, out: path }), {
    spawnFn, timeoutMs: (duration.seconds + 30) * 1000, timeoutCode: 'record_timeout', failCode: 'record_failed: ffmpeg could not capture the window (is it minimized or closed?)',
  });
  const ended = new Date().toISOString();
  // check_clip only accepts a file whose mtime is at least two seconds old.
  await (deps.sleep || (ms => new Promise(r => setTimeout(r, ms))))(2100);

  const check = await (deps.checkClip || checkClip)({ path, profile: 'playtest', evidence: args.contact_sheet === true }, { ffmpeg, ffprobe });
  const info = await (deps.stat || stat)(path);
  const bytes = await (deps.readFile || readFile)(path);
  if (!info.isFile() || bytes.length !== info.size || !bytes.length) fail('record_output_missing');
  const clipSha = sha256(bytes);
  const seconds = Number(check?.video?.durationSeconds);
  const durationSeconds = Number.isFinite(seconds) ? seconds : null;

  const posterPath = path.replace(/\.mp4$/i, '.poster.png');
  let poster;
  try {
    const at = durationSeconds ? Math.min(1, durationSeconds / 2) : 0;
    await runFfmpeg(ffmpeg, posterArgs({ clip: path, at, out: posterPath }), { spawnFn, timeoutMs: 30_000, timeoutCode: 'poster_timeout', failCode: 'poster_failed' });
    const png = await (deps.readFile || readFile)(posterPath);
    const size = pngSize(png);
    if (!size) fail('poster_failed');
    poster = { ok: true, path: posterPath, bytes: png.length, sha256: sha256(png), width: size.width, height: size.height, mime_type: 'image/png' };
  } catch (error) {
    poster = { ok: false, error: String(error?.message || error) };
  }

  const result = {
    ok: true,
    path,
    duration_seconds: durationSeconds,
    bytes: bytes.length,
    sha256: clipSha,
    mime_type: 'video/mp4',
    poster,
    window: { source: target, pid: win.pid, hwnd: win.hwnd },
    recording: { requested_seconds: duration.requested, seconds: duration.seconds, clamped: duration.clamped, fps, started_at: started, ended_at: ended, audio: false },
    check,
    video_verdict: videoVerdict(check),
  };
  if (check?.contactSheet) result.contact_sheet = check.contactSheet;
  if (args.upload === true) {
    if (result.video_verdict === 'INDETERMINATE') {
      result.upload = { ok: false, error: { code: 'clip_unverified', message: 'check_clip could not inspect the clip; not uploaded' } };
    } else {
      result.upload = await uploadRecordedClip({ path, bytes: bytes.length, sha256: clipSha, poster: poster.ok ? poster : null }, args, deps);
    }
  }
  return result;
}

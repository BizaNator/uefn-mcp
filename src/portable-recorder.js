// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// A private recorder for playtest takes. The official OBS Studio zip is fetched
// on this machine into the client's own folder, checked against a pinned
// SHA-256, and run in portable mode, so it keeps every setting in that folder.
// An OBS the person installed is never read, changed, or closed. Nothing is
// bundled. The recorder is driven over its own obs-websocket on this machine.
import { clearEditorLogRun, markEditorLogRun } from './editor-log-stream.js';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import { powershellExe, windowsPowerShellEnv } from './epic-update-state.js';
import { connectObs, OBS_STATUS } from './obs-websocket.js';
import { hostId } from './host-clock.js';
import { CAPTURE_EXECUTABLES } from './window-capture.js';
import { acquireRecorderLock, processAlive } from './recorder-lock.js';

const runFile = promisify(execFile);

// One pinned release. A new OBS version is a code change with its new checksum.
export const OBS_VERSION = '33.0.3';
export const OBS_ZIP_URL = `https://github.com/obsproject/obs-studio/releases/download/${OBS_VERSION}/OBS-Studio-${OBS_VERSION}-Windows-x64.zip`;
export const OBS_ZIP_SHA256 = '18a68c325adbda6f6082d5281021a8d1e35a6432842800618e8690b71925c107';
export const OBS_ZIP_BYTES = 235774237;
export const MAX_ZIP_BYTES = 400 * 1024 * 1024;

export const PROFILE = 'UEFNMCP';
export const COLLECTION = 'UEFNMCP';
export const SCENE = 'UEFNMCP take';
export const INPUTS = Object.freeze({ window: 'UEFNMCP window', game: 'UEFNMCP game audio', voice: 'UEFNMCP voice in' });
// Window capture and per-application audio never inject into the game process.
export const WINDOWS_KINDS = Object.freeze({ window: 'window_capture', appAudio: 'wasapi_process_output_capture', deviceIn: 'wasapi_input_capture' });
export const FRAMES = Object.freeze({
  '720p': { baseWidth: 1920, baseHeight: 1080, outputWidth: 1280, outputHeight: 720 },
  '1080p': { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080 },
  portrait: { baseWidth: 1080, baseHeight: 1920, outputWidth: 1080, outputHeight: 1920 },
});
// --disable-shutdown-check: the recorder is closed by process id, so OBS would otherwise ask about safe mode on the next start.
export const LAUNCH_ARGS = Object.freeze(['--portable', '--multi', '--minimize-to-tray', '--disable-updater',
  '--disable-missing-files-check', '--disable-shutdown-check', '--profile', PROFILE, '--collection', COLLECTION]);
const MIN_FREE_DISK_MB = 2048;
const TRACK_COUNT = 6;
// Every take has the same three audio tracks, so every report reads the same way.
export const TRACK_NAMES = Object.freeze(['game', 'voice_in', 'mix']);
export const TRACK_MASK = 7;
// upload_playtest_evidence takes a video of at most this size.
export const UPLOAD_LIMIT_BYTES = 100 * 1024 * 1024;

export const INSTALL_DESCRIPTION = `Local Windows playtest setup. Fetch the official OBS Studio ${OBS_VERSION} zip from github.com/obsproject (about 236 MB, 620 MB unpacked), check it against a pinned SHA-256, and unpack it into this client's own folder as a private recorder. It runs in portable mode with its own settings, so an OBS already installed on this machine is never read, changed, or closed. No administrator prompt. Returns installed true when ready. While the download is still running it returns state and bytes_done: call again to follow it. dry_run returns the plan and downloads nothing.`;
export const START_DESCRIPTION = 'Local Windows playtest recording. Start the private recorder if needed and record the Fortnite client or the UEFN editor window with three audio tracks: that application\'s own sound (game), the capture device named in voice_device (voice_in, silent when none is named), and a mix of both. No desktop sound and no default microphone are recorded. Returns take_id and film_started_at (UTC, an estimate with its method and uncertainty in film_start) for the report record. Stop with stop_recording. Needs install_recorder first.';
export const STOP_DESCRIPTION = 'Stop the take started by start_recording, wait for the file to finalize, and write an MP4 viewing copy next to the MKV with the mix as its first audio stream. Returns both paths, the SHA-256 of the returned file, the audio streams of the returned file, the arguments to pass to check_clip, and a timeline without paths: take_id, the clock of the start estimate, and each file\'s hash, codecs, measured first video timestamp, duration and the span its video covers, with the MP4\'s interval of the MKV. With still_at_ms it also writes one JPEG still of the first frame at or after that time from the first frame, with its measured frame time in the timeline. Closes the private recorder unless keep_open is true. Never closes another OBS.';
export const STATUS_DESCRIPTION = 'Report whether the private recorder is installed, running, and recording, with the take\'s duration and size, and last_take (take_id, path, SHA-256 and timeline of the last stopped take, also one stopped by its time limit). Reads only. Starts nothing.';

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

/** Folders the recorder owns. Everything lives under one root. */
export function recorderPaths(env = process.env, home = homedir()) {
  const configured = env.UEFN_RECORDER_DIR;
  // The close check compares absolute process paths, so a relative folder is made absolute here.
  const root = configured ? (win32.isAbsolute(configured) || isAbsolute(configured) ? configured : resolve(configured))
    : join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'uefn-mcp', 'recorder');
  const app = join(root, `obs-${OBS_VERSION}`);
  const bin = join(app, 'bin', '64bit');
  return {
    root, app, bin, exe: join(bin, 'obs64.exe'), marker: join(app, '.uefnmcp-recorder.json'),
    config: join(app, 'config', 'obs-studio'), takes: join(root, 'takes'), state: join(root, 'state.json'), locks: join(root, 'locks'),
  };
}

// OBS config files treat a backslash as an escape, so paths use forward slashes.
const obsPath = value => String(value).replace(/\\/g, '/');
const ini = sections => `${Object.entries(sections).map(([name, values]) =>
  `[${name}]\n${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`).join('\n')}`;

/** The OBS "what's new" page is not opened when this value is at least the running version. */
export function obsInfoVersion(version = OBS_VERSION) {
  const [major, minor, patch] = version.split('.').map(Number);
  return ((BigInt(major) << 24n | BigInt(minor) << 16n | BigInt(patch)) << 16n).toString();
}

/**
 * The files that make a fresh OBS start as the recorder with no first-run
 * wizard, no update check, its control server on, and a fixed profile.
 * `when: 'missing'` files are written once; the rest are rewritten each start.
 */
export function recorderConfigFiles({ port, password, takesDir, frame = '720p', fps = 30, encoder = 'obs_x264', version = OBS_VERSION }) {
  const size = FRAMES[frame];
  if (!size) throw new Error(`unknown frame ${frame}`);
  return [
    { path: 'global.ini', when: 'missing', text: ini({
      General: { EnableAutoUpdates: 'false', InfoIncrement: '2147483647', InfoLastVersion: obsInfoVersion(version) },
    }) },
    { path: 'user.ini', when: 'missing', text: ini({
      // FirstRun true skips the auto-configuration wizard and the default desktop and microphone sources.
      General: { FirstRun: 'true', ConfirmOnExit: 'false' },
      Basic: { Profile: PROFILE, ProfileDir: PROFILE, SceneCollection: COLLECTION, SceneCollectionFile: COLLECTION },
      BasicWindow: { SysTrayEnabled: 'true', SysTrayWhenStarted: 'true' },
    }) },
    { path: `basic/profiles/${PROFILE}/basic.ini`, when: 'always', text: ini({
      General: { Name: PROFILE },
      Output: { Mode: 'Advanced', FilenameFormatting: 'uefnmcp-%CCYY%MM%DD-%hh%mm%ss' },
      AdvOut: {
        RecType: 'Standard', RecFilePath: obsPath(takesDir), RecFormat2: 'mkv', RecTracks: String(TRACK_MASK), RecEncoder: encoder,
        // FFmpeg's AAC on every machine, not Apple's when Apple's libraries happen to be installed: the same audio codec everywhere.
        RecAudioEncoder: 'ffmpeg_aac',
        Track1Name: 'game', Track2Name: 'voice_in', Track3Name: 'mix',
      },
      Video: {
        BaseCX: size.baseWidth, BaseCY: size.baseHeight, OutputCX: size.outputWidth, OutputCY: size.outputHeight,
        FPSType: '0', FPSCommon: String(fps),
      },
    }) },
    { path: `basic/profiles/${PROFILE}/recordEncoder.json`, when: 'always',
      text: `${JSON.stringify({ rate_control: 'CRF', crf: 23, preset: 'veryfast', keyint_sec: 2 })}\n` },
    // The take scene is in the collection from the first start. Without this file OBS builds a default collection
    // while the control server is already answering, and a scene created in that window is lost (seen on Windows 11).
    { path: `basic/scenes/${COLLECTION}.json`, when: 'missing', text: `${JSON.stringify(sceneCollectionDocument(), null, 2)}\n` },
    { path: 'plugin_config/obs-websocket/config.json', when: 'always', text: `${JSON.stringify({
      alerts_enabled: false, auth_required: true, first_load: false, server_enabled: true, server_password: password, server_port: port,
    }, null, 2)}\n` },
  ];
}

/** The recorder's scene collection: one empty take scene. Sources are added by prepareTake. */
export function sceneCollectionDocument() {
  return {
    name: COLLECTION, current_scene: SCENE, current_program_scene: SCENE, scene_order: [{ name: SCENE }],
    sources: [{ name: SCENE, id: 'scene', versioned_id: 'scene', enabled: true, flags: 0, mixers: 0, volume: 1, muted: false,
      settings: { id_counter: 0, custom_size: false, items: [] } }],
    groups: [], transitions: [], quick_transitions: [], modules: {},
  };
}

export async function writeRecorderConfig(configDir, files) {
  for (const file of files) {
    const target = join(configDir, ...file.path.split('/'));
    if (file.when === 'missing' && await stat(target).then(() => true, () => false)) continue;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.text, 'utf8');
  }
}

/** OBS writes a capture window as title:class:executable with ':' and '#' escaped. */
export function parseWindowValue(value) {
  const parts = String(value ?? '').split(':');
  if (parts.length !== 3) return null;
  const [title, windowClass, exe] = parts.map(part => part.replace(/#3A/g, ':').replace(/#22/g, '#'));
  return { title, class: windowClass, exe };
}

/** Choose the list item for one executable. The main Unreal window wins over helper windows. */
export function pickWindowItem(items, { exe, titleHint } = {}) {
  const wanted = String(exe || '').toLowerCase();
  let candidates = (Array.isArray(items) ? items : [])
    .filter(item => item && item.itemEnabled !== false && typeof item.itemValue === 'string')
    .map(item => ({ value: item.itemValue, ...parseWindowValue(item.itemValue) }))
    .filter(item => item.exe && item.exe.toLowerCase() === wanted);
  if (titleHint) candidates = candidates.filter(item => item.title.toLowerCase().includes(String(titleHint).toLowerCase()));
  if (!candidates.length) return null;
  const main = candidates.filter(item => item.class === 'UnrealWindow');
  const pool = main.length ? main : candidates;
  const chosen = pool.find(item => /Unreal Editor for Fortnite\s*$/.test(item.title)) || pool[0];
  return { value: chosen.value, title: chosen.title, candidates: candidates.length };
}

/** Window items of one executable whose whole title, trimmed, is exactly the given title. */
export function exactWindowItems(items, exe, title) {
  const wanted = String(exe || '').toLowerCase();
  const exact = String(title ?? '').trim();
  if (!exact) return [];
  return (Array.isArray(items) ? items : [])
    .filter(item => item && item.itemEnabled !== false && typeof item.itemValue === 'string')
    .map(item => ({ value: item.itemValue, ...parseWindowValue(item.itemValue) }))
    .filter(item => item.exe && item.exe.toLowerCase() === wanted && item.title.trim() === exact);
}

/** Match a capture device by the name list_audio_devices returned. Some Windows APIs cut names at 31 characters. */
export function pickDeviceItem(items, name) {
  const list = (Array.isArray(items) ? items : []).filter(item => item && typeof item.itemName === 'string' && typeof item.itemValue === 'string');
  const wanted = String(name || '').trim();
  if (!wanted) return null;
  const exact = list.find(item => item.itemName === wanted) || list.find(item => item.itemName.toLowerCase() === wanted.toLowerCase());
  if (exact) return { value: exact.itemValue, name: exact.itemName };
  if (wanted.length < 16) return null;
  const lower = wanted.toLowerCase();
  const partial = list.filter(item => item.itemName.toLowerCase().startsWith(lower) || lower.startsWith(item.itemName.toLowerCase()));
  return partial.length === 1 ? { value: partial[0].itemValue, name: partial[0].itemName } : null;
}

/**
 * Audio stream order of a take file and the check_clip arguments that test it.
 * OBS writes game, voice_in, mix. The MP4 viewing copy puts the mix first so a
 * browser plays everything by default.
 */
export function takeAudio(withVoice, viewingCopy) {
  const order = viewingCopy ? ['mix', 'game', 'voice_in'] : [...TRACK_NAMES];
  const streams = order.map((name, stream) => ({ stream, name, ...(name === 'voice_in' && !withVoice ? { silent_by_design: true } : {}) }));
  const stems = streams.filter(entry => entry.name === 'game' || (entry.name === 'voice_in' && withVoice))
    .map(entry => ({ track: entry.stream, name: entry.name }));
  return { streams, check: { finalMixTrack: order.indexOf('mix'), stems } };
}

/** OBS creates a source by its versioned id (name_v2). Resolve a plain name to the newest one this build has. */
export function resolveKind(versionedKinds, name) {
  const list = Array.isArray(versionedKinds) ? versionedKinds : [];
  if (list.includes(name)) return name;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const versions = list.map(kind => kind.match(new RegExp(`^${escaped}_v(\\d+)$`))).filter(Boolean)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  return versions.length ? versions[0][0] : null;
}

const trackMap = enabled => Object.fromEntries(Array.from({ length: TRACK_COUNT }, (_, i) => [String(i + 1), enabled.includes(i + 1)]));

async function powershell(script, env, timeout) {
  const { stdout } = await runFile(powershellExe(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    env: windowsPowerShellEnv(process.env, env), windowsHide: true, timeout, maxBuffer: 1024 * 1024,
  });
  return String(stdout).trim();
}

export async function hashFile(path) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) { hash.update(chunk); bytes += chunk.length; }
  return { bytes, sha256: hash.digest('hex') };
}

export const TIMELINE_SCHEMA = 'uefnmcp.take_timeline/1';

const millis = seconds => {
  const value = Number(seconds);
  return seconds !== undefined && seconds !== null && seconds !== '' && Number.isFinite(value) ? Math.round(value * 1e6) / 1e3 : null;
};
const round3 = value => Math.round(value * 1e3) / 1e3;

/**
 * Timestamps of the first video stream as ffprobe read them from the file: the first decoded frame, the stream start, the
 * container start and duration, and video_span_ms, the half-open span [first frame, end of the final frame) the video
 * covers in this file's own timestamps. An audio track can run past the video, so a visual seek or thumbnail belongs
 * inside video_span_ms, not the container duration. The span is null when its start or its end was not measured.
 */
export function readProbe(meta, tail = null) {
  const frames = (meta?.frames ?? []).map(frame => millis(frame.best_effort_timestamp_time ?? frame.pts_time)).filter(value => value !== null);
  const first = frames.length ? Math.min(...frames) : null;
  let last = null;
  for (const frame of tail?.frames ?? []) {
    const at = millis(frame.best_effort_timestamp_time ?? frame.pts_time);
    if (at !== null && (last === null || at >= last.at)) last = { at, duration: millis(frame.duration_time ?? frame.pkt_duration_time) };
  }
  const end = last && last.duration !== null && last.duration > 0 ? round3(last.at + last.duration) : null;
  return {
    first_presented_pts_ms: first,
    video_start_ms: millis(meta?.streams?.[0]?.start_time),
    container_start_ms: millis(meta?.format?.start_time),
    duration_ms: millis(meta?.format?.duration),
    video_span_ms: first !== null && end !== null && end > first ? [first, end] : null,
  };
}

/** The codecs ffprobe reports: the first video stream, then every audio stream in file order. */
export function readCodecs(meta) {
  const streams = meta?.streams ?? [];
  const video = streams.find(stream => stream.codec_type === 'video');
  return {
    video: video ? { codec: video.codec_name ?? null, pixel_format: video.pix_fmt ?? null, width: video.width ?? null, height: video.height ?? null } : null,
    audio: streams.filter(stream => stream.codec_type === 'audio').map(stream => stream.codec_name ?? null),
  };
}

/**
 * Decode the first seconds of the first video stream, then the frames from its last keyframe to the end, and list the
 * codecs. Nothing is written. A tail that cannot be read (a file without an index) leaves only the span unmeasured.
 */
export async function probeMedia(path, { ffprobe = process.env.UEFN_PLAYTEST_FFPROBE || 'ffprobe' } = {}) {
  const options = { windowsHide: true, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 };
  const { stdout } = await runFile(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-read_intervals', '%+3', '-show_frames',
    '-show_entries', 'frame=best_effort_timestamp_time,pts_time:stream=start_time:format=start_time,duration', '-of', 'json', path], options);
  const tail = await runFile(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-read_intervals', '99999999%', '-show_frames',
    '-show_entries', 'frame=best_effort_timestamp_time,pts_time,duration_time,pkt_duration_time', '-of', 'json', path], options)
    .then(result => JSON.parse(result.stdout), () => null);
  const codecs = await runFile(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,pix_fmt,width,height', '-of', 'json', path], options);
  return { ...readProbe(JSON.parse(stdout), tail), codecs: readCodecs(JSON.parse(codecs.stdout)) };
}

/** The container's start, in ms: what FFmpeg's input -ss counts from. Null when ffprobe does not report it. */
export async function containerStartMs(path, { ffprobe = process.env.UEFN_PLAYTEST_FFPROBE || 'ffprobe' } = {}) {
  const { stdout } = await runFile(ffprobe, ['-v', 'error', '-show_entries', 'format=start_time', '-of', 'json', path],
    { windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 });
  return millis(JSON.parse(stdout)?.format?.start_time);
}

/** The frame showinfo reports, in ms, from its integer pts and the filter's input time base (pts_time is rounded). */
export function readShowinfo(stderr) {
  const base = /config in time_base:\s*(\d+)\/(\d+)/.exec(stderr);
  const frame = /\bn:\s*0\s+pts:\s*(-?\d+)\s/.exec(stderr);
  if (!base || !frame || Number(base[2]) === 0) return null;
  return round3(Number(frame[1]) * Number(base[1]) * 1000 / Number(base[2]));
}

/**
 * One JPEG of the first video frame at or after sourceMs, in the source file's own timestamps. FFmpeg's input seek counts
 * from the container start, so the seek is the asked time less that start, two seconds early; the original timestamps are
 * kept and the frame is selected by its own time. The frame time returned is the one FFmpeg reports for the frame it
 * wrote (integer pts times the time base), not the time asked for.
 */
export async function exportStill(source, target, sourceMs, {
  ffmpeg = process.env.UEFN_PLAYTEST_FFMPEG || 'ffmpeg', ffprobe = process.env.UEFN_PLAYTEST_FFPROBE || 'ffprobe', startMs,
} = {}) {
  const origin = Number.isFinite(startMs) ? startMs : await containerStartMs(source, { ffprobe });
  if (origin === null) throw Object.assign(new Error('The container start was not measured'), { code: 'no_container_start' });
  const at = (sourceMs / 1000).toFixed(6);
  const from = Math.max(0, (sourceMs - origin) / 1000 - 2).toFixed(6);
  const { stderr } = await runFile(ffmpeg, ['-nostdin', '-n', '-hide_banner', '-nostats', '-v', 'info', '-ss', from, '-copyts', '-i', source,
    '-map', '0:v:0', '-vf', `select='gte(t,${at})',showinfo`, '-frames:v', '1', '-q:v', '3', '-f', 'image2', '-update', '1', target],
  { windowsHide: true, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  const pts = readShowinfo(stderr);
  const written = await stat(target).then(info => info.size > 0, () => false);
  if (pts === null || !written) throw Object.assign(new Error('No video frame at or after that time'), { code: 'no_frame' });
  return { pts_ms: pts };
}

/**
 * Stream copy into MP4 with the audio streams in the given order of TRACK_NAMES. Nothing is re-encoded. With durationMs
 * the copy ends there, counted from the start of the copy (record_playtest_clip asks for its clip length); the MKV keeps
 * the whole take.
 */
export async function remuxTake(source, target, order, { ffmpeg = process.env.UEFN_PLAYTEST_FFMPEG || 'ffmpeg', durationMs } = {}) {
  const audio = order.flatMap((name, index) => ['-map', `0:a:${TRACK_NAMES.indexOf(name)}`,
    `-metadata:s:a:${index}`, `title=${name}`, `-metadata:s:a:${index}`, `handler_name=${name}`,
    `-disposition:a:${index}`, index === 0 ? 'default' : '0']);
  const cut = Number.isFinite(durationMs) && durationMs > 0 ? ['-t', (durationMs / 1000).toFixed(3)] : [];
  await runFile(ffmpeg, ['-nostdin', '-n', '-v', 'error', '-i', source, '-map', '0:v:0', ...audio, '-c', 'copy', ...cut, '-movflags', '+faststart', target],
    { windowsHide: true, timeout: 10 * 60_000, maxBuffer: 1024 * 1024 });
}

/**
 * Which clock a monotonic reading belongs to. host_id is a random id kept in the recorder's folder, never a machine or
 * user name. Two monotonic readings compare only when host_id matches and monotonic_zero_utc agrees. The id is made by
 * the shared single-winner initializer (src/host-clock.js), so the recorder and the playtest runner starting together on
 * an empty folder agree on one id.
 */
export async function clockIdentity(paths, host) {
  const id = await hostId({ env: { UEFN_RECORDER_DIR: paths.root } });
  const mono = host.monotonic();
  const utc = host.now();
  return { host_id: id, monotonic: 'hrtime_ns', monotonic_zero_utc: new Date(utc - Number(mono / 1_000_000n)).toISOString() };
}

/**
 * OBS reports how long the take has run (frames written times the frame time). That length taken from the middle of
 * the request that first saw the take active gives the start. It is an estimate: OBS counts a frame after the encoder
 * takes it, so the first frame can be earlier by the encoder delay, which uncertainty_ms does not include.
 */
export function estimateFilmStart({ sentUtc, sentMono, gotMono }, outputDuration, fps) {
  const roundTrip = Number(gotMono - sentMono) / 1e6;
  const elapsed = Number(outputDuration) || 0;
  const midMono = sentMono + (gotMono - sentMono) / 2n;
  const midUtc = sentUtc + roundTrip / 2;
  return {
    utc: new Date(Math.round(midUtc - elapsed)).toISOString(),
    monotonic_ns: String(midMono - BigInt(Math.round(elapsed * 1e6))),
    method: 'obs_output_duration',
    estimate: true,
    uncertainty_ms: Math.ceil(roundTrip / 2 + 1000 / fps),
    observed: { utc: new Date(Math.round(midUtc)).toISOString(), monotonic_ns: String(midMono), output_duration_ms: elapsed, round_trip_ms: round3(roundTrip) },
    note: 'Estimate from the recorder\'s own count. The first frame can be earlier by the encoder delay, which uncertainty_ms leaves out. A visible marker found in the film measures the residual.',
  };
}

/** Hash and timestamps of one finalized file. A missing ffprobe leaves the timestamps null and says so. */
async function describeMedia(host, path) {
  const { bytes, sha256 } = await host.hashFile(path);
  try {
    return { sha256, bytes, ...await host.probe(path) };
  } catch (err) {
    return {
      sha256, bytes, first_presented_pts_ms: null, video_start_ms: null, container_start_ms: null, duration_ms: null, video_span_ms: null,
      probe_note: err?.code === 'ENOENT'
        ? 'ffprobe was not found (PATH or UEFN_PLAYTEST_FFPROBE), so no timestamp was measured.'
        : 'ffprobe could not read this file, so no timestamp was measured.',
    };
  }
}

/** The take's timeline. It names files by role and hash only: no paths, no credentials. */
export function takeTimeline(take, source, copy, still = null) {
  const offset = copy && source.first_presented_pts_ms !== null && copy.first_presented_pts_ms !== null
    ? round3(source.first_presented_pts_ms - copy.first_presented_pts_ms) : null;
  return {
    schema: TIMELINE_SCHEMA,
    take_id: take?.take_id ?? null,
    clock: take?.clock ?? null,
    film_start: take?.film_start ? { ...take.film_start, source_pts_ms: source.first_presented_pts_ms } : null,
    source: { role: 'source', container: 'mkv', ...source },
    derivatives: (copy ? [{
      role: 'mp4_copy', container: 'mp4', ...copy, source_offset_ms: offset,
      source_interval_ms: offset === null || copy.duration_ms === null ? null
        : [round3(copy.first_presented_pts_ms + offset), round3(copy.duration_ms + offset)],
    }] : []).concat(still ? [{ role: 'still', container: 'jpeg', ...still }] : []),
  };
}

function defaultHost() {
  return {
    platform: process.platform,
    arch: process.arch,
    env: process.env,
    /** Stream the zip to disk, counting and hashing as it arrives. */
    async download(url, zipPath, { onProgress } = {}) {
      const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60_000) });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const hash = createHash('sha256');
      let bytes = 0;
      const meter = new Transform({
        transform(chunk, _encoding, done) {
          bytes += chunk.length;
          if (bytes > MAX_ZIP_BYTES) { done(new Error('download is larger than the pinned release')); return; }
          hash.update(chunk);
          onProgress?.(bytes);
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(zipPath));
      return { bytes, sha256: hash.digest('hex') };
    },
    hashFile,
    async expand(zipPath, dir) {
      await mkdir(dir, { recursive: true });
      // Windows 10 and later ship bsdtar, which unpacks a large zip far faster than Expand-Archive.
      const tar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
      try {
        await runFile(tar, ['-xf', zipPath, '-C', dir], { windowsHide: true, timeout: 15 * 60_000, maxBuffer: 1024 * 1024 });
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
        await powershell('Expand-Archive -LiteralPath $env:UEFN_REC_ZIP -DestinationPath $env:UEFN_REC_DIR -Force',
          { UEFN_REC_ZIP: zipPath, UEFN_REC_DIR: dir }, 30 * 60_000);
      }
    },
    spawnDetached(exe, args, cwd) {
      const child = spawn(exe, args, { cwd, detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
      return child.pid;
    },
    /** Full image path of a live process, or null. The identity check before any close. */
    async processPath(pid) {
      try {
        const out = await powershell('$p = Get-Process -Id ([int]$env:UEFN_REC_PID) -ErrorAction SilentlyContinue; if ($p) { [string]$p.Path }',
          { UEFN_REC_PID: String(pid) }, 15_000);
        return out || null;
      } catch { return null; }
    },
    async kill(pid, force) {
      await runFile('taskkill', ['/PID', String(pid), ...(force ? ['/F'] : [])], { windowsHide: true, timeout: 20_000 }).catch(() => {});
    },
    freePort() {
      return new Promise((resolve, reject) => {
        const probe = createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
          const { port } = probe.address();
          probe.close(() => resolve(port));
        });
      });
    },
    connect: connectObs,
    remux: remuxTake,
    probe: probeMedia,
    still: exportStill,
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    now: () => Date.now(),
    monotonic: () => process.hrtime.bigint(),
    pid: process.pid,
    alive: processAlive,
  };
}

const hostOf = deps => ({ ...defaultHost(), ...(deps.host || {}) });
const pathsOf = (deps, host) => deps.paths || recorderPaths(host.env);
const exists = path => stat(path).then(() => true, () => false);

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }
}

async function writeState(paths, state) {
  await mkdir(paths.root, { recursive: true });
  await writeFile(paths.state, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

export async function recorderInstalled(paths) {
  const marker = await readJson(paths.marker);
  return Boolean(marker && marker.version === OBS_VERSION && marker.sha256 === OBS_ZIP_SHA256 && await exists(paths.exe));
}

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------

let installJob = null;

async function runInstall(paths, host, progress, zipPath) {
  await mkdir(paths.root, { recursive: true });
  const ownZip = !zipPath;
  const zip = zipPath || join(paths.root, `obs-${OBS_VERSION}.zip.partial`);
  const partial = `${paths.app}.partial`;
  try {
    let got;
    if (ownZip) {
      progress.state = 'downloading';
      await rm(zip, { force: true });
      try { got = await host.download(OBS_ZIP_URL, zip, { onProgress: bytes => { progress.bytes_done = bytes; } }); }
      catch (err) { return fail('download_failed', `Could not download OBS Studio: ${err?.message || err}`, { url: OBS_ZIP_URL }); }
    } else {
      progress.state = 'checking';
      try { got = await host.hashFile(zip); }
      catch (err) { return fail('zip_unreadable', `Could not read the zip: ${err?.message || err}`); }
    }
    if (got.sha256 !== OBS_ZIP_SHA256) {
      return fail('checksum_mismatch', `The zip is not the pinned OBS Studio ${OBS_VERSION} release. Nothing was unpacked.`, { expected_sha256: OBS_ZIP_SHA256, actual_sha256: got.sha256 });
    }
    progress.state = 'unpacking';
    await rm(partial, { recursive: true, force: true });
    try { await host.expand(zip, partial); }
    catch (err) { return fail('unpack_failed', `Could not unpack OBS Studio: ${err?.message || err}`); }
    if (!await exists(join(partial, 'bin', '64bit', 'obs64.exe'))) return fail('unpack_incomplete', 'obs64.exe is not in the unpacked folder.');
    await writeFile(join(partial, '.uefnmcp-recorder.json'),
      `${JSON.stringify({ version: OBS_VERSION, sha256: OBS_ZIP_SHA256, installed_at: new Date(host.now()).toISOString() })}\n`, 'utf8');
    await rm(paths.app, { recursive: true, force: true });
    await rename(partial, paths.app);
    progress.state = 'installed';
    return { ok: true, installed: true, already_present: false, version: OBS_VERSION, folder: paths.app, sha256: OBS_ZIP_SHA256, bytes: got.bytes };
  } finally {
    if (ownZip) await rm(zip, { force: true }).catch(() => {});
    await rm(partial, { recursive: true, force: true }).catch(() => {});
  }
}

export async function installRecorder(args = {}, deps = {}) {
  const host = hostOf(deps);
  const paths = pathsOf(deps, host);
  if (host.platform !== 'win32') return fail('unsupported_platform', `The recorder runs on Windows only (this host is ${host.platform}).`);
  if (host.arch !== 'x64') return fail('unsupported_architecture', `Only the 64-bit OBS Studio build is used by this tool (this host is ${host.arch}).`);
  if (/^[/\\]{2}/.test(paths.root)) return fail('network_folder', 'The recorder folder must be on a local drive.');
  if (await recorderInstalled(paths)) {
    // A finished background install nobody waited for is done with.
    if (installJob?.result) installJob = null;
    return { ok: true, installed: true, already_present: true, version: OBS_VERSION, folder: paths.app };
  }
  if (args.zip_path !== undefined && !win32.isAbsolute(args.zip_path) && !isAbsolute(args.zip_path)) {
    return fail('invalid_zip_path', 'zip_path must be an absolute path on this machine.');
  }
  const plan = { version: OBS_VERSION, url: OBS_ZIP_URL, sha256: OBS_ZIP_SHA256, download_bytes: OBS_ZIP_BYTES, folder: paths.app };
  if (args.dry_run) return { ok: true, installed: false, dry_run: true, ...plan, elevation: 'none' };

  if (!installJob) {
    const progress = { state: 'starting', bytes_done: 0 };
    const job = { progress, result: null };
    job.promise = runInstall(paths, host, progress, args.zip_path)
      .catch(err => fail('install_failed', `The recorder install failed: ${err?.message || err}`))
      .then(result => { job.result = result; return result; });
    installJob = job;
  }
  const job = installJob;
  const waitMs = Math.round((args.wait_seconds ?? 45) * 1000);
  const settled = await Promise.race([job.promise, host.sleep(waitMs).then(() => null)]);
  if (settled) {
    if (installJob === job) installJob = null;
    return settled;
  }
  return {
    ok: true, installed: false, state: job.progress.state, bytes_done: job.progress.bytes_done, bytes_total: OBS_ZIP_BYTES,
    note: 'Still working. Call install_recorder again to follow it.',
  };
}

// ---------------------------------------------------------------------------
// The running recorder
// ---------------------------------------------------------------------------

async function controlSecret(paths) {
  const config = await readJson(join(paths.config, 'plugin_config', 'obs-websocket', 'config.json'));
  return typeof config?.server_password === 'string' ? config.server_password : null;
}

// How long a recorder that is still alive gets to answer before it counts as unresponsive.
// A heavy game session can slow OBS past the first 3 seconds.
const SLOW_ANSWER_MS = 15_000;

/**
 * Connect to the recorder this client started. Only that instance knows the password.
 * null: it is not running. { unresponsive: true, state }: our own recorder is alive but
 * did not answer, and it may be recording, so the caller must not close or replace it.
 */
async function connectRunning(paths, host, timeoutMs = 3000) {
  const state = await readJson(paths.state);
  const password = await controlSecret(paths);
  if (!state || !Number.isInteger(state.port) || !password) return null;
  try { return { obs: await host.connect({ port: state.port, password, timeoutMs }), state }; }
  catch (err) {
    if (err?.code === 'websocket_unavailable') throw err;
  }
  if (!Number.isInteger(state.pid) || !samePath(await host.processPath(state.pid), paths.exe)) return null;
  try { return { obs: await host.connect({ port: state.port, password, timeoutMs: SLOW_ANSWER_MS }), state }; }
  catch (err) {
    if (err?.code === 'websocket_unavailable') throw err;
    return { unresponsive: true, state };
  }
}

const UNRESPONSIVE_NOTE = 'The private recorder is running but did not answer, and it may be recording. It was left running.';

const samePath = (a, b) => String(a || '').replace(/\//g, '\\').toLowerCase() === String(b || '').replace(/\//g, '\\').toLowerCase();

/** Close the recorder by the process id this client recorded, and only when that process is our own exe. */
async function closeRecorder(paths, host, state) {
  const pid = state?.pid;
  if (!Number.isInteger(pid)) return { closed: false, reason: 'no_process_recorded' };
  if (!samePath(await host.processPath(pid), paths.exe)) return { closed: true, reason: 'not_running' };
  await host.kill(pid, false);
  for (let attempt = 0; attempt < 20; attempt++) {
    await host.sleep(500);
    if (!samePath(await host.processPath(pid), paths.exe)) return { closed: true };
  }
  await host.kill(pid, true);
  await host.sleep(500);
  return { closed: !samePath(await host.processPath(pid), paths.exe), forced: true };
}

async function launchRecorder(paths, host, settings) {
  const previous = await readJson(paths.state);
  // A recorder left over from an earlier run that no longer answers is closed first.
  if (previous?.pid) await closeRecorder(paths, host, previous);
  const port = await host.freePort();
  const password = randomBytes(24).toString('base64url');
  await mkdir(settings.takesDir, { recursive: true });
  await writeRecorderConfig(paths.config, recorderConfigFiles({ ...settings, port, password }));
  const pid = host.spawnDetached(paths.exe, [...LAUNCH_ARGS], paths.bin);
  const state = { version: OBS_VERSION, pid, port, launched_at: new Date(host.now()).toISOString(), last_take: previous?.last_take ?? null };
  await writeState(paths, state);
  const deadline = host.now() + (settings.startTimeoutMs ?? 60_000);
  while (host.now() < deadline) {
    await host.sleep(750);
    try { return { obs: await host.connect({ port, password, timeoutMs: 2500 }), state }; }
    catch (err) { if (err?.code === 'websocket_unavailable' || err?.code === 'auth_failed') throw err; }
  }
  await closeRecorder(paths, host, state);
  return null;
}

/** Retry a request while OBS answers "not ready", which it does while a scene collection loads. */
async function ready(obs, host, requestType, requestData) {
  for (let attempt = 0; ; attempt++) {
    try { return await obs.call(requestType, requestData); }
    catch (err) {
      if (err?.code !== OBS_STATUS.notReady || attempt >= 20) throw err;
      await host.sleep(250);
    }
  }
}

async function ensureInput(obs, host, known, { name, kind, createKind, settings, audio = false }) {
  if (known.has(name) && known.get(name) !== kind) {
    await obs.call('RemoveInput', { inputName: name });
    known.delete(name);
    await host.sleep(300);
  }
  if (known.has(name)) {
    await obs.call('SetInputSettings', { inputName: name, inputSettings: settings, overlay: false });
  } else {
    await ready(obs, host, 'CreateInput', { sceneName: SCENE, inputName: name, inputKind: createKind, inputSettings: settings, sceneItemEnabled: true });
    known.set(name, kind);
  }
  // A picture-only source has no mute state: OBS rejects the request for it.
  if (audio) await obs.call('SetInputMute', { inputName: name, inputMuted: false });
}

/**
 * Bring the recorder to one known scene: the application window, that
 * application's sound, and an optional voice device, each on its own track.
 */
/**
 * Make sure the take scene exists and is on program. A scene that OBS reports as already existing is used as it is:
 * that happens when an earlier create was answered late, while OBS was still loading its collection.
 */
async function ensureTakeScene(obs, host) {
  const listed = async () => ((await ready(obs, host, 'GetSceneList')).scenes || []).some(scene => scene.sceneName === SCENE);
  if (!await listed()) {
    try { await ready(obs, host, 'CreateScene', { sceneName: SCENE }); }
    catch (err) {
      if (err?.code === 'request_timeout') {
        let seen = false;
        for (let attempt = 0; attempt < 8 && !seen; attempt++) { await host.sleep(500); seen = await listed(); }
        if (!seen) throw err;
      } else if (err?.code !== OBS_STATUS.resourceAlreadyExists) throw err;
    }
  }
  await ready(obs, host, 'SetCurrentProgramScene', { sceneName: SCENE });
}

export async function prepareTake(obs, take, host) {
  const kinds = take.kinds || WINDOWS_KINDS;
  const available = (await ready(obs, host, 'GetInputKindList', { unversioned: false })).inputKinds || [];
  const create = { window: resolveKind(available, kinds.window), appAudio: resolveKind(available, kinds.appAudio), deviceIn: resolveKind(available, kinds.deviceIn) };
  if (!create.window) return fail('window_capture_unavailable', 'This OBS build has no window capture source.');
  if (!create.appAudio) {
    return fail('app_audio_unavailable', 'This Windows version has no per-application audio capture (it needs Windows 10 version 2004 or later).');
  }
  if (take.voiceDevice && !create.deviceIn) return fail('voice_capture_unavailable', 'This OBS build has no audio input capture source.');

  const profiles = await ready(obs, host, 'GetProfileList');
  if (profiles.currentProfileName !== PROFILE) {
    if (!(profiles.profiles || []).includes(PROFILE)) return fail('profile_missing', 'The recorder profile is missing. Close the recorder and start again.');
    await obs.call('SetCurrentProfile', { profileName: PROFILE });
  }
  const collections = await ready(obs, host, 'GetSceneCollectionList');
  if (collections.currentSceneCollectionName !== COLLECTION) {
    const request = (collections.sceneCollections || []).includes(COLLECTION) ? 'SetCurrentSceneCollection' : 'CreateSceneCollection';
    await obs.call(request, { sceneCollectionName: COLLECTION });
  }
  await ensureTakeScene(obs, host);

  const known = new Map(((await obs.call('GetInputList')).inputs || []).map(input => [input.inputName, input.unversionedInputKind || input.inputKind]));

  // Picture: the application window, fitted inside the frame.
  // method 2 is Windows Graphics Capture. capture_audio stays off so the game's sound is recorded once, by its own source.
  await ensureInput(obs, host, known, { name: INPUTS.window, kind: kinds.window, createKind: create.window,
    settings: take.windowSettings ?? { method: 2, cursor: true, client_area: true, priority: 2, capture_audio: false } });
  let window = null;
  if (take.windowProperty !== null) {
    const items = (await obs.call('GetInputPropertiesListPropertyItems', { inputName: INPUTS.window, propertyName: 'window' })).propertyItems;
    if (take.windowExactTitle !== undefined) {
      // Held to one exact window (record_playtest_clip): the title must match in full and name exactly one window.
      const matches = exactWindowItems(items, take.exe, take.windowExactTitle);
      if (matches.length !== 1) {
        return fail(matches.length ? 'window_ambiguous' : 'window_not_found', matches.length
          ? `More than one ${take.exe} window has that exact title, so the recorder cannot be held to one of them.`
          : `The recorder does not list the ${take.exe} window with that exact title. Leave it un-minimized and call again.`);
      }
      window = { value: matches[0].value, title: matches[0].title, candidates: 1 };
    } else {
      window = pickWindowItem(items, { exe: take.exe, titleHint: take.windowTitle });
    }
    if (!window) {
      return fail('window_not_found', `No open ${take.exe} window${take.windowTitle ? ` with "${take.windowTitle}" in its title` : ''}. Start it, leave it un-minimized, and call again.`);
    }
    await obs.call('SetInputSettings', { inputName: INPUTS.window, inputSettings: { window: window.value }, overlay: true });
  }
  let itemId;
  try { itemId = (await obs.call('GetSceneItemId', { sceneName: SCENE, sourceName: INPUTS.window })).sceneItemId; }
  catch (err) {
    if (err?.code !== OBS_STATUS.resourceNotFound) throw err;
    itemId = (await obs.call('CreateSceneItem', { sceneName: SCENE, sourceName: INPUTS.window })).sceneItemId;
  }
  const size = FRAMES[take.frame];
  await obs.call('SetVideoSettings', { ...size, fpsNumerator: take.fps, fpsDenominator: 1 });
  await obs.call('SetSceneItemTransform', { sceneName: SCENE, sceneItemId: itemId, sceneItemTransform: {
    positionX: 0, positionY: 0, alignment: 5, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0,
    boundsWidth: size.baseWidth, boundsHeight: size.baseHeight,
  } });

  // Sound: the application's own output, never the whole desktop.
  await ensureInput(obs, host, known, { name: INPUTS.game, kind: kinds.appAudio, createKind: create.appAudio, settings: take.appAudioSettings ?? { priority: 2 }, audio: true });
  if (take.windowProperty !== null) {
    const items = (await obs.call('GetInputPropertiesListPropertyItems', { inputName: INPUTS.game, propertyName: 'window' })).propertyItems;
    const same = (items || []).some(item => item.itemValue === window.value);
    const audio = same ? window : take.windowExactTitle !== undefined ? null : pickWindowItem(items, { exe: take.exe, titleHint: take.windowTitle });
    if (!audio) return fail('app_audio_not_found', `OBS does not list ${take.exe} as an audio source yet. Let it make a sound once, then call again.`);
    await obs.call('SetInputSettings', { inputName: INPUTS.game, inputSettings: { window: audio.value }, overlay: true });
  }

  let voice = null;
  if (take.voiceDevice) {
    await ensureInput(obs, host, known, { name: INPUTS.voice, kind: kinds.deviceIn, createKind: create.deviceIn, settings: {}, audio: true });
    if (take.deviceProperty !== null) {
      const items = (await obs.call('GetInputPropertiesListPropertyItems', { inputName: INPUTS.voice, propertyName: 'device_id' })).propertyItems;
      voice = pickDeviceItem(items, take.voiceDevice);
      if (!voice) return fail('voice_device_not_found', `No capture device named "${take.voiceDevice}". Use a capture name from list_audio_devices.`);
      await obs.call('SetInputSettings', { inputName: INPUTS.voice, inputSettings: { device_id: voice.value }, overlay: true });
    }
    await obs.call('SetInputAudioTracks', { inputName: INPUTS.voice, inputAudioTracks: trackMap([2, 3]) });
  } else if (known.has(INPUTS.voice)) {
    await obs.call('RemoveInput', { inputName: INPUTS.voice });
  }
  await obs.call('SetInputAudioTracks', { inputName: INPUTS.game, inputAudioTracks: trackMap([1, 3]) });

  // Guard: OBS's global desktop and microphone sources stay silent on every track.
  const special = await obs.call('GetSpecialInputs');
  const silenced = [];
  for (const name of new Set(Object.values(special).filter(value => typeof value === 'string' && value))) {
    await obs.call('SetInputMute', { inputName: name, inputMuted: true });
    await obs.call('SetInputAudioTracks', { inputName: name, inputAudioTracks: trackMap([]) });
    silenced.push(name);
  }

  await obs.call('SetProfileParameter', { parameterCategory: 'AdvOut', parameterName: 'RecFormat2', parameterValue: 'mkv' });
  // The track set is fixed at start-up: OBS keeps encoders from an earlier take attached when tracks are removed later.
  await obs.call('SetProfileParameter', { parameterCategory: 'AdvOut', parameterName: 'RecTracks', parameterValue: String(TRACK_MASK) });
  await obs.call('SetRecordDirectory', { recordDirectory: obsPath(take.takesDir) });

  // A source that never reports a size would record black.
  let width = 0, height = 0;
  for (let attempt = 0; attempt < 20; attempt++) {
    const transform = (await obs.call('GetSceneItemTransform', { sceneName: SCENE, sceneItemId: itemId })).sceneItemTransform || {};
    width = Math.round(transform.sourceWidth || 0);
    height = Math.round(transform.sourceHeight || 0);
    if (width > 0 && height > 0) break;
    await host.sleep(300);
  }
  if (!(width > 0 && height > 0)) {
    return fail('capture_not_ready', 'The window is not producing a picture. Restore it if it is minimized, then call again.');
  }
  return { ok: true, window: window ? { title: window.title, candidates: window.candidates } : null, voice_device: take.voiceDevice ? (voice?.name ?? take.voiceDevice) : null,
    source_width: width, source_height: height, silenced_global_sources: silenced };
}

let stopTimer = null;
const AUTO_STOP_RETRY_MS = 30_000;
const BUSY_NOTE = 'Another recorder call is still running, from this client or another one on this PC. Call again in a moment.';

/**
 * Hold the recorder for one change. Every client that shares the recorder folder takes the same lock (see
 * recorder-lock.js), so a start or stop in one client process never runs alongside one in another.
 */
async function holdRecorder(paths, host, op) {
  const lock = await acquireRecorderLock(paths.root, { op, pid: host.pid ?? process.pid, alive: host.alive ?? processAlive });
  return lock.ok ? lock : fail('recorder_busy', BUSY_NOTE, lock.holder ? { holder: lock.holder } : {});
}

/**
 * Stop the take that armed this timer when its max_minutes is reached. The stop names that take, so a timer never
 * stops a take that another call or client started later. When another recorder call holds the recorder, or it is slow
 * to answer, try again shortly instead of letting the take run on. A later start or stop in this client clears this timer.
 */
function armAutoStop(ms, deps, takeId, retriesLeft = 20) {
  clearTimeout(stopTimer);
  stopTimer = setTimeout(async () => {
    const result = await stopRecording({ take_id: takeId, keep_open: false }, deps).catch(() => null);
    if (retriesLeft > 0 && ['recorder_busy', 'recorder_unresponsive'].includes(result?.code)) {
      armAutoStop(deps.autoStopRetryMs ?? AUTO_STOP_RETRY_MS, deps, takeId, retriesLeft - 1);
    }
  }, ms);
  stopTimer.unref?.();
}

const takeSchema = z.strictObject({
  source: z.enum(['fortnite', 'uefn']).default('fortnite'),
  window_title: z.string().min(1).max(200).optional(),
  voice_device: z.string().min(1).max(200).optional(),
  frame: z.enum(['720p', '1080p', 'portrait']).default('720p'),
  fps: z.union([z.literal(30), z.literal(60)]).default(30),
  output_dir: z.string().min(1).max(1000).optional(),
  max_minutes: z.number().int().min(1).max(240).default(30),
});

export async function startRecording(args = {}, deps = {}) {
  const host = hostOf(deps);
  const paths = pathsOf(deps, host);
  if (host.platform !== 'win32') return fail('unsupported_platform', `The recorder runs on Windows only (this host is ${host.platform}).`);
  const parsed = takeSchema.safeParse(args);
  if (!parsed.success) return fail('invalid_arguments', parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '));
  const input = parsed.data;
  if (!await recorderInstalled(paths)) return fail('recorder_not_installed', 'The private recorder is not installed. Call install_recorder first.');
  const takesDir = input.output_dir || paths.takes;
  if (!win32.isAbsolute(takesDir) && !isAbsolute(takesDir)) return fail('invalid_output_dir', 'output_dir must be an absolute path on this machine.');
  if (/^[/\\]{2}/.test(takesDir)) return fail('invalid_output_dir', 'output_dir must be on a local drive.');
  let lock;
  let obs;
  try {
    lock = await holdRecorder(paths, host, 'start_recording');
    if (!lock.ok) return lock;
    let link = await connectRunning(paths, host);
    if (link?.unresponsive) {
      if (link.state.take) {
        return fail('recorder_unresponsive', `${UNRESPONSIVE_NOTE} A take was started and not stopped. Call recording_status or stop_recording in a moment. Closing the recorder from its tray icon ends that take.`, { take: link.state.take });
      }
      // No take was started, so nothing is lost: the stuck recorder is closed and started again.
      link = null;
    }
    if (!link) {
      link = await launchRecorder(paths, host, { takesDir, frame: input.frame, fps: input.fps, startTimeoutMs: deps.startTimeoutMs });
      if (!link) {
        return fail('recorder_did_not_start', 'The private recorder did not answer within a minute. If Windows reported a missing DLL, install the Microsoft Visual C++ 2015-2022 x64 runtime, then call again.');
      }
    }
    obs = link.obs;
    const status = await ready(obs, host, 'GetRecordStatus');
    if (status.outputActive) {
      const state = await readJson(paths.state);
      return fail('already_recording', 'A take is already being recorded. Call stop_recording first.', { duration_ms: Math.round(status.outputDuration || 0), take: state?.take ?? null });
    }
    await mkdir(takesDir, { recursive: true });
    const prepared = await prepareTake(obs, {
      exe: CAPTURE_EXECUTABLES[input.source], windowTitle: input.window_title, voiceDevice: input.voice_device,
      frame: input.frame, fps: input.fps, takesDir, ...(deps.take || {}),
    }, host);
    if (!prepared.ok) return prepared;
    const free = (await obs.call('GetStats')).availableDiskSpace;
    if (Number.isFinite(free) && free < MIN_FREE_DISK_MB) {
      return fail('low_disk_space', `Only ${Math.round(free)} MB is free where takes are saved. Free some space or pass another output_dir.`);
    }

    const clock = await clockIdentity(paths, host);
    await obs.call('StartRecord');
    let active = null;
    let observed = null;
    for (let attempt = 0; attempt < 40 && !active; attempt++) {
      await host.sleep(250);
      const sentMono = host.monotonic();
      const sentUtc = host.now();
      const now = await obs.call('GetRecordStatus');
      const gotMono = host.monotonic();
      if (now.outputActive) { active = now; observed = { sentUtc, sentMono, gotMono }; }
    }
    if (!active) {
      // OBS shows its own error box when an output cannot start. Close the recorder so nothing is left open.
      obs.close();
      obs = null;
      await closeRecorder(paths, host, link.state);
      return fail('record_did_not_start', 'OBS accepted the start request but no recording became active. Nothing was recorded, and the recorder was closed.');
    }
    const filmStart = estimateFilmStart(observed, active.outputDuration, input.fps);
    const take = {
      take_id: randomUUID(), film_started_at: filmStart.utc, film_start: filmStart, clock, source: input.source, window_title: prepared.window?.title ?? null, frame: input.frame, fps: input.fps,
      output_dir: takesDir, tracks: [...TRACK_NAMES], voice_device: prepared.voice_device, max_minutes: input.max_minutes,
    };
    await writeState(paths, { ...link.state, take });
    // Live editor log lines carry this take while it records, unless a playtest already tagged them.
    if (!deps.noEditorLogRun) markEditorLogRun(`take-${take.take_id}`, { ifIdle: true, ttlMs: input.max_minutes * 60_000 + 60_000 });
    // Best effort: holds only while this client process is alive.
    armAutoStop(input.max_minutes * 60_000, deps, take.take_id);
    return {
      ok: true, recording: true, ...take, source_width: prepared.source_width, source_height: prepared.source_height,
      silenced_global_sources: prepared.silenced_global_sources,
      note: `Recording stops by itself after ${input.max_minutes} minutes while this client is running. Call stop_recording when the take is done.`,
    };
  } catch (err) {
    if (err?.code === 'websocket_unavailable') return fail('node_too_old', err.message);
    return fail('recorder_failed', `The recorder call failed: ${err?.message || err}`);
  } finally {
    obs?.close();
    if (lock?.ok) await lock.release().catch(() => {});
  }
}

async function settledSize(path, host) {
  let last = -1;
  for (let attempt = 0; attempt < 40; attempt++) {
    const size = await stat(path).then(info => info.size, () => -1);
    if (size > 0 && size === last) return size;
    last = size;
    await host.sleep(500);
  }
  return last;
}

export async function stopRecording(args = {}, deps = {}) {
  const host = hostOf(deps);
  const paths = pathsOf(deps, host);
  if (host.platform !== 'win32') return fail('unsupported_platform', `The recorder runs on Windows only (this host is ${host.platform}).`);
  let lock;
  let obs;
  try {
    // The take state is read after the lock is held, so it is the state no other client can change until this call ends.
    lock = await holdRecorder(paths, host, 'stop_recording');
    if (!lock.ok) return lock;
    if (!deps.noEditorLogRun) clearEditorLogRun('take-', { prefix: true });
    const link = await connectRunning(paths, host);
    if (link?.unresponsive) {
      return fail('recorder_unresponsive', `${UNRESPONSIVE_NOTE} The take was not stopped. Call stop_recording again in a moment.`, { take: link.state.take ?? null });
    }
    if (!link) return fail('recorder_not_running', 'The private recorder is not running, so there is no take to stop.');
    obs = link.obs;
    const take = link.state.take ?? null;
    const before = await obs.call('GetRecordStatus');
    // Checked under the lock and before the max_minutes timer is touched: a take_id names the only take this call may
    // stop. Another take is left as it is, its own time limit included, and so are the recorder and its state.
    if (args.idle_only && before.outputActive) {
      return fail('already_recording', 'A take is being recorded, so the recorder was left running.', { take_id: take?.take_id ?? null });
    }
    if (args.take_id && !before.outputActive) {
      return fail('not_recording', 'No take is being recorded, so that take was already stopped by another call. Nothing was changed.', { take_id: null });
    }
    if (args.take_id && take?.take_id !== args.take_id) {
      return fail('take_mismatch', 'The take being recorded is not that take_id, so it was left running. That take was stopped by another call.',
        { take_id: take?.take_id ?? null });
    }
    clearTimeout(stopTimer);
    let result;
    if (!before.outputActive) {
      result = fail('not_recording', 'The recorder is running but no take is being recorded.');
    } else {
      const stopped = await obs.call('StopRecord');
      for (let attempt = 0; attempt < 120; attempt++) {
        if (!(await obs.call('GetRecordStatus')).outputActive) break;
        await host.sleep(250);
      }
      const source = stopped.outputPath;
      const bytes = source ? await settledSize(source, host) : -1;
      if (!source || bytes <= 0) {
        result = fail('take_not_finalized', 'OBS stopped but the recording file is missing or empty.', { source_path: source ?? null });
      } else {
        const withVoice = Boolean(take?.voice_device);
        let layout = takeAudio(withVoice, false);
        result = {
          ok: true, recording: false, take_id: take?.take_id ?? null, source_path: source, path: source, bytes,
          duration_ms: Math.round(before.outputDuration || 0), film_started_at: take?.film_started_at ?? null, voice_device: take?.voice_device ?? null,
        };
        const sourceFile = await describeMedia(host, source);
        let copyFile = null;
        if (args.remux !== false) {
          const target = source.replace(/\.mkv$/i, '') + '.mp4';
          const copy = takeAudio(withVoice, true);
          try {
            await host.remux(source, target, copy.streams.map(entry => entry.name), ...(deps.copyDurationMs ? [{ durationMs: deps.copyDurationMs }] : []));
            result.path = target;
            result.bytes = await stat(target).then(info => info.size);
            result.remuxed = true;
            layout = copy;
          } catch (err) {
            result.remuxed = false;
            result.remux_note = err?.code === 'ENOENT'
              ? 'FFmpeg was not found (PATH or UEFN_PLAYTEST_FFMPEG), so there is no MP4 copy. The MKV is complete.'
              : 'FFmpeg could not write the MP4 copy. The MKV is complete.';
          }
        }
        if (result.remuxed) copyFile = await describeMedia(host, result.path);
        let stillFile = null;
        if (Number.isFinite(args.still_at_ms)) {
          const first = sourceFile.first_presented_pts_ms;
          const target = source.replace(/\.mkv$/i, '') + '.still.jpg';
          try {
            if (first === null) throw Object.assign(new Error('no first frame time'), { code: 'no_first_frame' });
            const still = await host.still(source, target, first + args.still_at_ms, { startMs: sourceFile.container_start_ms ?? undefined });
            const { bytes: stillBytes, sha256 } = await host.hashFile(target);
            result.still = { path: target, content_type: 'image/jpeg', bytes: stillBytes, sha256 };
            stillFile = { sha256, bytes: stillBytes, film_ms: args.still_at_ms, source_pts_ms: still.pts_ms, film_pts_ms: round3(still.pts_ms - first) };
          } catch (err) {
            result.still_note = err?.code === 'ENOENT' ? 'FFmpeg was not found (PATH or UEFN_PLAYTEST_FFMPEG), so no still was written.'
              : err?.code === 'no_first_frame' ? 'The first frame time of the take was not measured, so a still time cannot be placed.'
                : err?.code === 'no_frame' ? 'The take has no video frame at or after still_at_ms.'
                  : 'FFmpeg could not write the still.';
          }
        }
        result.sha256 = (copyFile ?? sourceFile).sha256;
        result.timeline = takeTimeline(take, sourceFile, copyFile, stillFile);
        result.audio_streams = layout.streams;
        result.check_clip = { path: result.path, ...layout.check };
        if (result.bytes > UPLOAD_LIMIT_BYTES) {
          result.over_upload_limit = true;
          result.upload_note = 'This file is over the 100 MB limit of upload_playtest_evidence. Cut the span the report needs before uploading.';
        }
      }
    }
    obs.close();
    obs = null;
    // The last stop is kept so a take that stopped on its time limit can still be found by recording_status.
    const lastTake = result.ok ? { take_id: result.take_id, path: result.path, sha256: result.sha256, stopped_at: new Date(host.now()).toISOString(), timeline: result.timeline } : link.state.last_take ?? null;
    await writeState(paths, { ...link.state, take: null, last_take: lastTake });
    if (!args.keep_open) Object.assign(result, { recorder: await closeRecorder(paths, host, link.state) });
    return result;
  } catch (err) {
    if (err?.code === 'websocket_unavailable') return fail('node_too_old', err.message);
    return fail('recorder_failed', `The recorder call failed: ${err?.message || err}`);
  } finally {
    obs?.close();
    if (lock?.ok) await lock.release().catch(() => {});
  }
}

export async function recordingStatus(_args = {}, deps = {}) {
  const host = hostOf(deps);
  const paths = pathsOf(deps, host);
  if (host.platform !== 'win32') return fail('unsupported_platform', `The recorder runs on Windows only (this host is ${host.platform}).`);
  const installed = await recorderInstalled(paths);
  const base = { ok: true, installed, version: OBS_VERSION, folder: paths.app, running: false, recording: false };
  if (installJob && !installJob.result) Object.assign(base, { install_state: installJob.progress.state, install_bytes_done: installJob.progress.bytes_done });
  if (!installed) return base;
  const lastTake = (await readJson(paths.state))?.last_take;
  if (lastTake) base.last_take = lastTake;
  let link;
  try { link = await connectRunning(paths, host); }
  catch (err) { return fail('node_too_old', err.message); }
  if (!link) return base;
  if (link.unresponsive) return { ...base, running: true, responsive: false, take: link.state.take ?? null, note: UNRESPONSIVE_NOTE };
  try {
    const status = await link.obs.call('GetRecordStatus');
    const version = await link.obs.call('GetVersion');
    return {
      ...base, running: true, obs_version: version.obsVersion, recording: Boolean(status.outputActive),
      duration_ms: Math.round(status.outputDuration || 0), bytes: Math.round(status.outputBytes || 0), take: link.state.take ?? null,
    };
  } catch (err) {
    return fail('recorder_failed', `The recorder call failed: ${err?.message || err}`);
  } finally {
    link.obs.close();
  }
}

export function registerPortableRecorder(server, deps = {}) {
  const reply = result => ({ content: [{ type: 'text', text: JSON.stringify(result) }], isError: !result.ok });
  server.tool('install_recorder', INSTALL_DESCRIPTION, {
    dry_run: z.boolean().optional().describe('Return the download URL, checksum and folder without downloading'),
    zip_path: z.string().max(1000).optional().describe(`A copy of OBS-Studio-${OBS_VERSION}-Windows-x64.zip already on this machine, used instead of downloading. It must match the pinned checksum`),
    wait_seconds: z.number().int().min(1).max(600).optional().describe('How long this call waits before returning progress. Default 45'),
  }, async args => reply(await installRecorder(args, deps)));
  server.tool('start_recording', START_DESCRIPTION, {
    source: z.enum(['fortnite', 'uefn']).optional().describe('Which application window to record. Default fortnite'),
    window_title: z.string().max(200).optional().describe('Part of the window title, when the application has more than one window'),
    voice_device: z.string().max(200).optional().describe('A capture device name from list_audio_devices, such as the virtual cable output, recorded on its own track'),
    frame: z.enum(['720p', '1080p', 'portrait']).optional().describe('Recorded frame. 720p (default) and 1080p are landscape. portrait is 1080x1920'),
    fps: z.union([z.literal(30), z.literal(60)]).optional().describe('Frames per second. Default 30'),
    output_dir: z.string().max(1000).optional().describe('Absolute local folder for the take. Default is the recorder\'s own takes folder'),
    max_minutes: z.number().int().min(1).max(240).optional().describe('Stop the take after this many minutes. Default 30'),
  }, async args => reply(await startRecording(args, deps)));
  server.tool('stop_recording', STOP_DESCRIPTION, {
    take_id: z.string().uuid().optional().describe('Stop only this take, from start_recording. Another take is left running and take_mismatch is returned; with no take recording, not_recording is returned and nothing changes'),
    keep_open: z.boolean().optional().describe('Leave the private recorder running for another take'),
    remux: z.boolean().optional().describe('Write an MP4 copy with FFmpeg. Default true'),
    still_at_ms: z.number().int().min(0).max(240 * 60_000).optional().describe('Also write one JPEG of the first frame at or after this many milliseconds from the take\'s first frame, for a report still or thumbnail. Its measured frame time is in the timeline'),
  }, async args => reply(await stopRecording(args, deps)));
  server.tool('recording_status', STATUS_DESCRIPTION, {}, async args => reply(await recordingStatus(args, deps)));
}

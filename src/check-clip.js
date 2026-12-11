import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, open, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

const exec = promisify(execFile);
export const MAX_PLAYTEST_VIDEO_BYTES = 100 * 1024 * 1024;
const profiles = {
  playtest: { width: 1280, height: 720, maxSeconds: 3600, minLufs: -30, maxLufs: -10 },
  social_vertical: { width: 1080, height: 1920, maxSeconds: 180, minLufs: -20, maxLufs: -12 },
  trailer: { width: 1280, height: 720, maxSeconds: 600, minLufs: -24, maxLufs: -12 },
};
const socialFrameRates = [30, 60, 30000 / 1001, 60000 / 1001];
const inputOptions = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm'];
const number = '(-?\\d+(?:\\.\\d+)?|-?inf)';

function metric(log, expression) {
  const value = log.match(expression)?.[1];
  if (value === undefined) throw new Error('FFmpeg did not report a required metric');
  return value === '-inf' ? -Infinity : value === 'inf' ? Infinity : Number(value);
}

function rate(value) {
  const [a, b] = String(value).split('/').map(Number);
  return b > 0 && a > 0 ? a / b : null;
}

// FFmpeg's display matrix uses 16.16 entries and a 2.30 homogeneous scale.
const displayRotations = new Map([
  ['65536,0,0,0,65536,0,0,0,1073741824', 0],
  ['0,-65536,0,65536,0,0,0,0,1073741824', 90],
  ['-65536,0,0,0,-65536,0,0,0,1073741824', 180],
  ['0,65536,0,-65536,0,0,0,0,1073741824', 270],
]);

function displayRotation(stream) {
  const matrices = (stream.side_data_list ?? []).filter(side => side.side_data_type === 'Display Matrix');
  const normalize = value => ((Number(value) % 360) + 360) % 360;
  const tag = stream.tags?.rotate;
  if (!matrices.length) return tag === undefined || normalize(tag) === 0 ? 0 : null;
  if (matrices.length !== 1) return null;
  const side = matrices[0];
  const rows = side.displaymatrix?.trim().split(/\r?\n/);
  if (rows?.length !== 3) return null;
  const entries = rows.map(row => row.match(/^\s*[0-9a-f]+:\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s*$/i)?.slice(1));
  if (entries.some(row => !row)) return null;
  const rotation = displayRotations.get(entries.flat().join(','));
  if (rotation === undefined || normalize(side.rotation) !== rotation ||
      (tag !== undefined && normalize(tag) !== rotation)) return null;
  return rotation;
}

function intervals(log, code, startKey, endKey, end) {
  const result = [];
  let start;
  for (const match of log.matchAll(new RegExp(`(${startKey}|${endKey}):\\s*${number}`, 'g'))) {
    const time = Math.max(0, Number(match[2]));
    if (match[1] === startKey) start = time;
    else if (start !== undefined) {
      result.push({ code, startSeconds: start, endSeconds: time });
      start = undefined;
    }
  }
  if (start !== undefined && end - start >= 1) result.push({ code, startSeconds: start, endSeconds: end });
  return result;
}

async function run(bin, args, deadline, signal) {
  const timeout = deadline - Date.now();
  if (timeout <= 0) throw new Error('Inspection time budget exhausted');
  return exec(bin, args, { timeout, signal, windowsHide: true, maxBuffer: 4 * 1024 * 1024, killSignal: 'SIGKILL' });
}

function confirmDecode(stdout, duration) {
  const times = [...stdout.matchAll(/^out_time_us=(\d+)$/gm)];
  const decoded = Number(times.at(-1)?.[1]) / 1e6;
  if (!stdout.includes('progress=end') || !Number.isFinite(decoded) ||
      decoded < duration - Math.max(0.25, duration * 0.002)) {
    throw new Error('Decoded stream did not reach its declared end');
  }
}

const clipArgs = {
  path: z.string().max(4096).describe('Local finalized MP4, MOV, MKV or WebM path'),
  profile: z.enum(['playtest', 'social_vertical', 'trailer']).default('playtest'),
  strictDimensions: z.boolean().default(false).describe('Enforce the selected profile’s delivery dimensions'),
  allowVideoOnly: z.boolean().default(false).describe('Allow a playtest clip with no audio streams. Other profiles require a final mix.'),
  finalMixTrack: z.number().int().min(0).max(31).default(0).describe('Zero-based audio stream ordinal'),
  stems: z.array(z.object({ track: z.number().int().min(0).max(31), name: z.string().min(1).max(80) })).max(8).default([]),
  evidence: z.boolean().default(false).describe('Save a local contact sheet for manual review'),
};

export async function checkClip({
  path, profile = 'playtest', strictDimensions = false, finalMixTrack = 0, stems = [], evidence = false, allowVideoOnly = false,
}, { ffprobe = 'ffprobe', ffmpeg = 'ffmpeg', freshlyFinalized = false, signal } = {}) {
  const findings = [];
  const report = { verdict: 'INDETERMINATE', profile, strictDimensions, findings, advisories: [], stems: [] };
  const deadline = Date.now() + 120_000;
  let evidenceDir;
  const finding = (code, detail) => findings.push({ code, detail });
  try {
    if (/^(?:[/\\]{2})/.test(path)) throw new Error('Network recording paths are unsupported');
    const local = await realpath(path);
    if (/^(?:[/\\]{2})/.test(local)) throw new Error('Network recording paths are unsupported');
    if (!/^\.(?:mp4|mov|mkv|webm)$/i.test(extname(local))) throw new Error('Unsupported recording file type');
    const first = await stat(local);
    if (!first.isFile() || !first.size || (!freshlyFinalized && Date.now() - first.mtimeMs < 2000)) {
      throw new Error('Recording must be a finalized, stable local regular file');
    }
    const probe = await run(ffprobe, ['-v', 'error', ...inputOptions, '-show_entries',
      'format=duration:stream=codec_type,codec_name,pix_fmt,sample_rate,width,height,sample_aspect_ratio,avg_frame_rate,r_frame_rate,duration:stream_disposition=attached_pic:stream_side_data=side_data_type,displaymatrix,rotation:stream_tags=rotate',
      '-of', 'json', local], deadline, signal);
    if (probe.stderr.trim()) throw new Error('Probe reported a media error');
    const meta = JSON.parse(probe.stdout);
    const duration = Number(meta.format?.duration);
    const video = meta.streams?.filter(s => s.codec_type === 'video' && !s.disposition?.attached_pic) ?? [];
    const audio = meta.streams?.filter(s => s.codec_type === 'audio') ?? [];
    const config = profiles[profile];
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('Recording duration unavailable');
    if (duration > config.maxSeconds) {
      finding('duration', `Profile limit is ${config.maxSeconds}s`);
      return { ...report, verdict: 'FAIL' };
    }
    if (video.length !== 1) throw new Error('Expected exactly one video stream');
    const { width, height, sample_aspect_ratio: sar, codec_name: codec, pix_fmt: pixelFormat } = video[0];
    const averageFps = rate(video[0].avg_frame_rate);
    const nominalFps = rate(video[0].r_frame_rate);
    const fps = averageFps ?? nominalFps;
    report.video = { width, height, sar: sar ?? null, fps, codec: codec ?? null,
      pixelFormat: pixelFormat ?? null, durationSeconds: duration };
    report.audioTracks = audio.map((stream, track) => ({ track,
      codec: stream.codec_name ?? null, sampleRateHz: Number(stream.sample_rate) || null }));
    if (!width || !height || !fps || !sar || sar === 'N/A') throw new Error('Required video metadata unavailable');
    const rotation = displayRotation(video[0]);
    if (rotation === null) {
      finding('display_orientation_unverified', 'Unsupported or ambiguous display transform');
      return report;
    }
    const swapAxes = rotation === 90 || rotation === 270;
    const displayWidth = swapAxes ? height : width;
    const displayHeight = swapAxes ? width : height;
    Object.assign(report.video, { displayRotationDegrees: rotation, displayWidth, displayHeight });
    const social = profile === 'social_vertical';
    const orientationMatches = social ? displayWidth < displayHeight : displayWidth > displayHeight;
    if (!orientationMatches) {
      finding('display_orientation', social ? 'Expected displayed portrait video' : 'Expected displayed landscape video');
    } else if (social && displayWidth * 16 !== displayHeight * 9) {
      finding('aspect_ratio', 'Expected displayed 9:16 aspect ratio');
    }
    const belowTarget = displayWidth < config.width || displayHeight < config.height;
    const wrongMasterSize = social && (displayWidth !== config.width || displayHeight !== config.height);
    if (strictDimensions && (belowTarget || wrongMasterSize)) {
      finding('dimensions', `Expected ${social ? 'exactly' : 'at least'} ${config.width}×${config.height} displayed pixels`);
    } else if (!strictDimensions && orientationMatches && belowTarget) {
      report.advisories.push({ code: 'dimensions', detail: `Below the ${config.width}×${config.height} delivery target` });
    }
    if (social) {
      if (!codec || !pixelFormat || !averageFps || !nominalFps) throw new Error('Social video encoding metadata unavailable');
      const target = socialFrameRates.find(value => Math.abs(value - nominalFps) < 0.001);
      if (!target || Math.abs(averageFps - target) >= 0.001) {
        finding('frame_rate', 'Expected matching average and nominal 30/60 fps or 30000/1001 or 60000/1001');
      }
      if (codec !== 'h264') finding('video_codec', 'Expected H.264');
      if (pixelFormat !== 'yuv420p') finding('pixel_format', 'Expected yuv420p');
      for (const stream of report.audioTracks) {
        if (!stream.codec || !stream.sampleRateHz) throw new Error('Social audio encoding metadata unavailable');
        if (stream.codec !== 'aac') finding('audio_codec', `Track ${stream.track}: expected AAC`);
        if (stream.sampleRateHz !== 48000) finding('audio_sample_rate', `Track ${stream.track}: expected 48 kHz`);
      }
    } else {
      if (fps < 24 || fps > 120) finding('frame_rate', 'Expected 24–120 fps');
    }
    if (sar !== '1:1') finding('sar', 'Expected square pixels');
    if (duration < 2) finding('duration', 'Expected at least 2 seconds');

    const decode = ['-nostdin', '-nostats', '-hide_banner', '-xerror', '-progress', 'pipe:1', ...inputOptions, '-i', local];
    const inspectVideo = async filter => {
      const result = await run(ffmpeg, [...decode, '-map', '0:V:0', '-vf', filter, '-f', 'null', '-'], deadline, signal);
      confirmDecode(result.stdout, duration);
      return result.stderr;
    };
    const videoLog = await inspectVideo('blackdetect=d=1:pix_th=0.02,freezedetect=n=-50dB:d=1');
    findings.push(...intervals(videoLog, 'black', 'black_start', 'black_end', duration),
      ...intervals(videoLog, 'frozen', 'freeze_start', 'freeze_end', duration));
    const darkLog = await inspectVideo('blackdetect=d=1:pix_th=0.20');
    findings.push(...intervals(darkLog, 'dark', 'black_start', 'black_end', duration));

    const inspectAudio = async (track, filter) => {
      const result = await run(ffmpeg, [...decode, '-map', `0:a:${track}`, '-af', filter, '-f', 'null', '-'], deadline, signal);
      confirmDecode(result.stdout, duration);
      return result.stderr;
    };
    if (audio[finalMixTrack]) {
      const log = await inspectAudio(finalMixTrack, 'loudnorm=print_format=json,aresample=48000');
      const lufs = metric(log, new RegExp(`"input_i"\\s*:\\s*"${number}"`));
      const peak = metric(log, new RegExp(`"input_tp"\\s*:\\s*"${number}"`));
      report.mix = { track: finalMixTrack, integratedLufs: Number.isFinite(lufs) ? lufs : null,
        truePeakDbtp: Number.isFinite(peak) ? peak : null };
      if (lufs < config.minLufs || lufs > config.maxLufs) finding('mix_loudness', `Expected ${config.minLufs} to ${config.maxLufs} LUFS`);
      if (peak > -1) finding('mix_peak', 'Expected at most -1 dBTP');
    } else if (allowVideoOnly && profile === 'playtest' && audio.length === 0) {
      report.advisories.push({ code: 'video_only', detail: 'No audio streams in this playtest recording' });
    } else {
      finding('mix_missing', 'Declared final mix track is absent');
    }
    for (const stem of stems) {
      if (!audio[stem.track]) {
        finding('stem_missing', `${stem.name}: audio track ${stem.track} is absent`);
        continue;
      }
      const log = await inspectAudio(stem.track, 'volumedetect');
      const peak = metric(log, new RegExp(`max_volume:\\s*${number} dB`));
      report.stems.push({ ...stem, peakDbfs: Number.isFinite(peak) ? peak : null });
      if (peak <= -60) finding('stem_silent', `${stem.name}: peak at or below -60 dBFS`);
    }
    if (evidence) {
      evidenceDir = await mkdtemp(join(tmpdir(), 'uefn-clip-'));
      const sheet = join(evidenceDir, 'contact-sheet.jpg');
      await run(ffmpeg, ['-nostdin', '-v', 'error', '-xerror', ...inputOptions, '-i', local,
        '-map', '0:V:0', '-vf', `fps=${8 / duration},scale=320:-2,tile=4x2`,
        '-frames:v', '1', '-threads', '1', sheet], deadline, signal);
      if (!(await stat(sheet)).size) throw new Error('Contact sheet was not produced');
      report.contactSheet = sheet;
    }
    const last = await stat(local);
    if (first.size !== last.size || first.mtimeMs !== last.mtimeMs || first.ino !== last.ino) {
      throw new Error('Recording changed during inspection');
    }
    report.verdict = findings.length ? 'FAIL' : 'PASS';
  } catch (err) {
    if (evidenceDir) await rm(evidenceDir, { recursive: true, force: true }).catch(() => {});
    delete report.contactSheet;
    const detail = err.code === 'ENOENT' ? 'Recording or FFmpeg dependency not found'
      : err.cmd ? 'FFmpeg or ffprobe failed or exceeded the inspection budget' : err.message;
    finding('inspection_incomplete', detail);
  }
  return report;
}

const UPLOAD_LEVEL_FINDINGS = new Set(['mix_loudness', 'mix_peak']);

/** Load exactly the approved local H.264 MP4 bytes before a network upload. */
export async function readCheckedPlaytestVideo(path, sha256, { env = process.env, signal } = {}) {
  signal?.throwIfAborted();
  if (typeof path !== 'string' || /^(?:[/\\]{2})/.test(path) || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('A local MP4 and its SHA-256 checksum are required');
  }
  const local = await realpath(path);
  if (/^(?:[/\\]{2})/.test(local) || extname(local).toLowerCase() !== '.mp4') throw new Error('Expected a local MP4');
  const file = await open(local, 'r');
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size < 16 || before.size > MAX_PLAYTEST_VIDEO_BYTES) throw new Error('Playtest video size is outside the upload limit');
    const bytes = Buffer.allocUnsafe(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('Playtest video changed during upload preparation');
      offset += bytesRead;
    }
    if (bytes.toString('ascii', 4, 8) !== 'ftyp') throw new Error('Expected an MP4 file type box');
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Playtest video checksum changed');
    const check = await checkClip({ path: local, allowVideoOnly: true }, {
      ffmpeg: env.UEFN_PLAYTEST_FFMPEG || 'ffmpeg', ffprobe: env.UEFN_PLAYTEST_FFPROBE || 'ffprobe', freshlyFinalized: true, signal,
    });
    signal?.throwIfAborted();
    // Loudness is reported in the check and does not refuse the upload: a quiet game is still evidence.
    const blocking = check.findings.filter(finding => !UPLOAD_LEVEL_FINDINGS.has(finding.code));
    if (check.verdict === 'INDETERMINATE' || blocking.length || check.video.codec !== 'h264' || check.video.durationSeconds > 120.05) {
      throw new Error(`Playtest video must pass check_clip as a bounded H.264 MP4 (${check.verdict})`);
    }
    const after = await stat(local);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino) {
      throw new Error('Playtest video changed during upload preparation');
    }
    return { path: local, bytes, check };
  } finally {
    await file.close();
  }
}

export function registerCheckClip(server) {
  let running = false;
  server.registerTool('check_clip', {
    description: 'Inspect a finalized local recording with FFmpeg and ffprobe. Optional local contact sheet for human HUD review. Returns PASS, FAIL or INDETERMINATE.',
    inputSchema: clipArgs,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async args => {
    if (running) {
      const result = { verdict: 'INDETERMINATE', profile: args.profile,
        findings: [{ code: 'inspection_busy', detail: 'A clip inspection is already running' }] };
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    }
    running = true;
    try {
      const result = await checkClip(args);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } finally {
      running = false;
    }
  });
}

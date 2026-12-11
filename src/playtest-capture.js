import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { captureWindow } from './window-capture.js';
import { refusal } from './editor-instance-binding.js';
import { listConsoleRoutes, consoleCaptureTarget, isConsoleAdmitted } from './playtest-console.js';

export function imageDimensions(bytes) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), mimeType: 'image/png' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 8 < bytes.length) {
      if (bytes[i] !== 0xff) break;
      while (bytes[i] === 0xff) i++;
      const marker = bytes[i++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const length = bytes.readUInt16BE(i);
      if (length < 2 || i + length > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker)) return { height: bytes.readUInt16BE(i + 3), width: bytes.readUInt16BE(i + 5), mimeType: 'image/jpeg' };
      i += length;
    }
  }
  throw new Error('capture_requires_png_or_jpeg');
}

function configuredSources(env = process.env) {
  const sources = env.UEFN_PLAYTEST_SOURCES ? JSON.parse(env.UEFN_PLAYTEST_SOURCES) : {};
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) throw new Error('invalid_playtest_sources_config');
  return sources;
}

export function listPlaytestSources({ env = process.env } = {}) {
  return { sources: [
    { id: 'fortnite', type: 'window', input: true }, { id: 'uefn', type: 'window', input: true },
    ...Object.entries(configuredSources(env)).map(([id, s]) => ({ id, type: s.type, input: false, label: s.label || id })),
    ...listConsoleRoutes(),
  ], note: 'Streams are observation sources. Input requires a fresh verified Fortnite/UEFN window capture. No desktop capture fallback. console:* routes are gated until the BMON-1312 window route and BMON-1311 action map are proven.' };
}

function streamArgs(source) {
  let input;
  if (source.type === 'stream') {
    const url = new URL(source.url);
    if (!['http:', 'https:', 'rtsp:', 'rtsps:', 'udp:', 'srt:'].includes(url.protocol)) throw new Error('unsupported_stream_protocol');
    input = ['-i', source.url];
  } else if (source.type === 'usb') {
    if (!['dshow', 'v4l2', 'avfoundation'].includes(source.inputFormat) || typeof source.device !== 'string' || !source.device || source.device.startsWith('-')) throw new Error('invalid_usb_source');
    input = ['-f', source.inputFormat, '-i', source.device];
  } else if (source.type === 'ndi') {
    if (typeof source.name !== 'string' || !source.name || source.name.startsWith('-')) throw new Error('invalid_ndi_source');
    input = ['-f', 'libndi_newtek', '-i', source.name];
  } else throw new Error('unsupported_capture_source');
  return ['-nostdin', '-hide_banner', '-loglevel', 'error', ...input, '-frames:v', '1', '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2', '-pix_fmt', 'rgb24', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'];
}

async function streamFrame(source, deps) {
  return new Promise((resolve, reject) => {
    const child = (deps.spawn || spawn)(deps.env?.UEFN_PLAYTEST_FFMPEG || process.env.UEFN_PLAYTEST_FFMPEG || 'ffmpeg', streamArgs(source), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = []; let size = 0; let settled = false;
    const finish = (error, result) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(result); };
    const timer = setTimeout(() => { child.kill(); finish(new Error('capture_stream_timeout')); }, 12_000);
    child.stdout.on('data', x => { size += x.length; if (size > 16 * 1024 * 1024) { child.kill(); finish(new Error('capture_output_too_large')); } else chunks.push(x); });
    // Provider stderr can contain credential-bearing stream URLs. Never return it.
    child.stderr.resume();
    child.on('error', () => finish(new Error('capture_backend_unavailable: install/configure ffmpeg and the requested capture input')));
    child.on('close', code => finish(code === 0 ? null : new Error('capture_stream_failed: check configured source and ffmpeg input support'), Buffer.concat(chunks)));
  });
}

export async function capturePlaytestFrame({ source = 'fortnite', window, maxEdge = 1280, admission } = {}, deps = {}) {
  const env = deps.env || process.env;
  if (['fortnite', 'uefn'].includes(source)) return (deps.captureWindow || captureWindow)({ target: source, window, maxEdge, format: 'jpeg', quality: 80 });
  // Console app windows are 1312 window_screenshot targets (bridge v7, uefn-mcp #257; bridge v10
  // accepts input on xbox shots; ps_remote_play and chiaki are reserved and refused by the bridge). The window
  // capture contract validates the target; an older client or bridge refuses. Never fall back
  // to a desktop or stream capture.
  // Only a context admitted by the playtest console preflight (opt-in, route support, reviewed
  // capture receipt) unlocks it; every other caller (review_scene, capture_playtest_frame, ...)
  // is refused before any capture.
  if (typeof source === 'string' && source.startsWith('console:')) {
    if (!isConsoleAdmitted(admission, source)) throw refusal('console_source_requires_playtest_preflight');
    const target = consoleCaptureTarget(source);
    if (!target) throw new Error('unknown_console_source');
    return (deps.captureWindow || captureWindow)({ target, window, maxEdge, format: 'jpeg', quality: 80 });
  }
  const definition = configuredSources(env)[source];
  if (!definition) throw new Error('unknown_playtest_capture_source');
  let image, capturedAt = new Date().toISOString();
  if (['image_file', 'reference_file'].includes(definition.type)) {
    const info = await (deps.stat || stat)(definition.path);
    if (!info.isFile() || info.size > 16 * 1024 * 1024 || (definition.type === 'image_file' && Date.now() - info.mtimeMs > (definition.maxAgeMs || 5000))) throw new Error('capture_frame_missing_or_stale');
    image = await (deps.readFile || readFile)(definition.path); capturedAt = new Date(info.mtimeMs).toISOString();
  } else image = await streamFrame(definition, deps);
  if (image.length > 16 * 1024 * 1024) throw new Error('capture_output_too_large');
  const dimensions = imageDimensions(image);
  if ([dimensions.width, dimensions.height].some(n => n < 280 || n > 1568)) throw new Error('capture_dimensions_out_of_range');
  return { image, mimeType: dimensions.mimeType, out: { ok: true, source, backend: definition.type, input_mapping: null, captured_at: capturedAt, sha256: createHash('sha256').update(image).digest('hex'), width: dimensions.width, height: dimensions.height, bytes: image.length } };
}

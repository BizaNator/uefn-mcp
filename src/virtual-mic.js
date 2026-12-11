// CLIENT list_audio_devices / play_clip_to_virtual_mic.
// Windows playback uses client/play-to-device.ps1 (built-in media player, one
// named render device). It does not change the default device, microphone,
// or game settings. This client cannot see a live public party voice channel.

import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { isAbsolute, join, relative, resolve, dirname, sep } from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { decodePowerShellOutput, powershellExe, windowsPowerShellEnv } from './epic-update-state.js';
import { resolveHostedMcpUrl } from './hosted-mcp-client.js';
import { redactSecrets, voiceClipUrl } from './voice-clip.js';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'client', 'play-to-device.ps1');

export const PARTY_NOTICE = 'This client cannot detect a live public party voice channel. Use a private edit session.';
export const GAIN_DB_MIN = -12;
export const GAIN_DB_MAX = 6;
export const MAX_CLIP_BYTES = 32 * 1024 * 1024;
export const MAX_CLIP_MS = 180_000;

export const LIST_AUDIO_DEVICES_DESCRIPTION = 'CLIENT read-only: list Windows playback and capture audio device names so a seat can see whether a virtual cable is present. Does not install a driver and does not change the Windows default device, microphone selection, or Fortnite settings. This client cannot detect a live public party voice channel. Use a private edit session. enable_toolset(playtest). Other operating systems return unsupported_platform.';

export const PLAY_CLIP_DESCRIPTION = 'CLIENT: play one wav into exactly one named Windows playback device so a game on this machine can hear it as microphone input. source is a clip_id from hosted generate_voice (https://shots.uefnmcp.com/voice/<clip_id>.wav), an https /voice/ wav on the uefnmcp host or its shots host, or a wav path inside the workspace. device is required and is the playback name, for example CABLE Input (VB-Audio Virtual Cable); there is no default. gain_db is -12 to +6, default 0. wait defaults to true and returns after the clip finishes. The result includes played, device, started_at, ended_at, and duration_ms. A name that is not a playback device returns device_not_found and the device names it sees, and plays nothing. A missing clip returns clip_not_found. Installs nothing, changes no default device, microphone, or game setting, records nothing, and presses no keys. This client cannot detect a live public party voice channel. Use a private edit session. enable_toolset(playtest). Other operating systems return unsupported_platform.';

const FORBIDDEN_ARG = /^(?:-Command|-EncodedCommand|-c)$/i;

function failure(partial) {
  return { ok: false, played: false, ...partial, notice: PARTY_NOTICE };
}

function wavError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function classifySource(source) {
  const value = String(source ?? '').trim();
  if (!value) return { kind: 'invalid', value };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return { kind: 'url', value };
  if (value.startsWith('vc_') && !/[\\/]/.test(value) && !/\.wav$/i.test(value)) return { kind: 'clip_id', value };
  return { kind: 'path', value };
}

export function validatePlayArgs(args = {}) {
  const source = typeof args.source === 'string' ? args.source.trim() : '';
  if (!source) return failure({ code: 'source_required', error: 'source is required.' });
  if (source.length > 4096) return failure({ code: 'source_invalid', error: 'source is too long.' });
  const device = typeof args.device === 'string' ? args.device.trim() : '';
  if (!device) {
    return failure({ code: 'device_required', error: 'device is required. Name the playback device. There is no default.' });
  }
  if (device.length > 200 || /[\r\n\0]/.test(device)) {
    return failure({ code: 'device_invalid', error: 'device must be a single-line playback name.' });
  }
  let gainDb = 0;
  if (args.gain_db != null && args.gain_db !== '') {
    gainDb = Number(args.gain_db);
    if (!Number.isFinite(gainDb) || gainDb < GAIN_DB_MIN || gainDb > GAIN_DB_MAX) {
      return failure({ code: 'invalid_gain', error: 'gain_db must be a number from -12 to +6.' });
    }
  }
  if (args.wait != null && typeof args.wait !== 'boolean') {
    return failure({ code: 'invalid_wait', error: 'wait must be a boolean.' });
  }
  return { ok: true, source, device, gainDb, wait: args.wait !== false };
}

export function encodePcm16Wav({ sampleRate, channels, samples }) {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2);
  return buf;
}

export function parseWav(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw wavError('invalid_wav', 'Source is not a PCM wav.');
  }
  let offset = 12;
  let fmt = null;
  let data = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > buf.length) throw wavError('invalid_wav', 'Wav chunk is truncated.');
    if (id === 'fmt ') {
      if (size < 16) throw wavError('invalid_wav', 'Wav fmt chunk is too small.');
      fmt = {
        audioFormat: buf.readUInt16LE(start),
        channels: buf.readUInt16LE(start + 2),
        sampleRate: buf.readUInt32LE(start + 4),
        bitsPerSample: buf.readUInt16LE(start + 14),
      };
    } else if (id === 'data' && !data) {
      data = Buffer.from(buf.subarray(start, start + size));
    }
    offset = start + size + (size & 1);
  }
  if (!fmt || !data) throw wavError('invalid_wav', 'Wav is missing fmt or data.');
  if (fmt.audioFormat !== 1 || fmt.bitsPerSample !== 16) {
    throw wavError('unsupported_wav', 'Only 16-bit PCM wav is supported.');
  }
  if (fmt.channels < 1 || fmt.channels > 2 || fmt.sampleRate < 8000 || fmt.sampleRate > 192000) {
    throw wavError('unsupported_wav', 'Wav must be mono or stereo, 8 kHz to 192 kHz.');
  }
  const frameBytes = fmt.channels * 2;
  if (data.length < frameBytes || data.length % frameBytes !== 0) {
    throw wavError('invalid_wav', 'Wav data length is not a whole number of frames.');
  }
  const frames = data.length / frameBytes;
  const samples = new Int16Array(data.length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = data.readInt16LE(i * 2);
  return {
    audioFormat: 1,
    channels: fmt.channels,
    sampleRate: fmt.sampleRate,
    bitsPerSample: 16,
    frames,
    samples,
    durationMs: Math.round((frames / fmt.sampleRate) * 1000),
  };
}

export function applyGainPcm16(samples, gainDb) {
  const linear = 10 ** (gainDb / 20);
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let value = Math.round(samples[i] * linear);
    if (value > 32767) value = 32767;
    else if (value < -32768) value = -32768;
    out[i] = value;
  }
  return out;
}

export function assertHostedClipUrl(value, hostedUrl) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return failure({ code: 'invalid_url', error: 'Clip URL is not a valid URL.' });
  }
  if (url.username || url.password) {
    return failure({ code: 'invalid_url', error: 'Clip URL must not include credentials.' });
  }
  if (url.protocol !== 'https:') {
    return failure({ code: 'https_required', error: 'Clip URL must be https on the uefnmcp host or its shots host.' });
  }
  if (url.search || url.hash) {
    return failure({ code: 'invalid_url', error: 'Clip URL must be a /voice/ wav with no query or fragment.' });
  }
  if (!/^\/voice\/[^/]+\.wav$/.test(url.pathname)) {
    return failure({ code: 'invalid_url', error: 'Clip URL must be a /voice/ wav.' });
  }
  let allowed;
  try {
    const resolved = resolveHostedMcpUrl(hostedUrl);
    if (!resolved || !String(resolved).trim()) {
      return failure({ code: 'hosted_disabled', error: 'HOSTED_MCP_URL is not configured.' });
    }
    allowed = new URL(resolved);
  } catch {
    return failure({ code: 'hosted_disabled', error: 'HOSTED_MCP_URL is not configured.' });
  }
  const shotsHost = allowed.port ? `shots.${allowed.hostname}:${allowed.port}` : `shots.${allowed.hostname}`;
  const host = url.host.toLowerCase();
  if (host !== allowed.host.toLowerCase() && host !== shotsHost.toLowerCase()) {
    return failure({ code: 'host_not_allowed', error: 'Clip downloads are only allowed from the uefnmcp host or its shots host.' });
  }
  return { ok: true, url: url.toString() };
}

export function workspaceRoot(env = process.env, cwd = process.cwd()) {
  const raw = String(env.UEFN_PROJECT_PATH || env.UEFN_WORKSPACE || cwd || '').trim();
  if (!raw) return cwd;
  if (raw.toLowerCase().endsWith('.uefnproject')) return dirname(raw);
  return raw;
}

function isInside(root, target) {
  const rel = relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function normalizeTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function matchPlaybackDevice(wanted, devices, expectedDeviceId) {
  const name = String(wanted || '').trim();
  const playback = devices?.playback || [];
  const exact = playback.filter((device) => device.name === name);
  const folded = name.toLowerCase();
  const ci = playback.filter((device) => String(device.name).toLowerCase() === folded);
  if (expectedDeviceId !== undefined) {
    return ci.length === 1 && exact.length === 1 && exact[0].id === expectedDeviceId ?
      { ok: true, device: exact[0] } : { ok: false };
  }
  if (exact.length === 1) return { ok: true, device: exact[0] };
  if (exact.length === 0 && ci.length === 1) return { ok: true, device: ci[0] };
  return { ok: false };
}

export function normalizeDevices(raw) {
  const list = (value) => (Array.isArray(value) ? value : []).map((item) => {
    if (typeof item === 'string') return { name: item.trim(), id: item.trim() };
    const name = String(item?.name || '').trim();
    const id = String(item?.id || name).trim();
    return { name, id };
  }).filter((item) => item.name);
  return { playback: list(raw?.playback), capture: list(raw?.capture) };
}

function deviceNames(devices) {
  return {
    playback: devices.playback.map((device) => device.name),
    capture: devices.capture.map((device) => device.name),
  };
}

export function buildDeviceScriptArgs({ scriptPath, action, device, wavPath, maxMs, wait, expectedDeviceId } = {}) {
  if (action !== 'List' && action !== 'Play') throw new Error('audio action must be List or Play');
  if (!scriptPath) throw new Error('scriptPath is required');
  const args = ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Action', action];
  if (action === 'Play') {
    if (!device || !wavPath) throw new Error('Play requires a device and a wav path');
    args.push('-Device', device, '-WavPath', wavPath);
    if (expectedDeviceId !== undefined) {
      if (typeof expectedDeviceId !== 'string' || !expectedDeviceId || expectedDeviceId.length > 1024 ||
          /^-|[\r\n\0]/.test(expectedDeviceId)) throw new Error('Invalid playback device ID.');
      args.push('-ExpectedDeviceId', expectedDeviceId);
    }
    if (maxMs != null) args.push('-MaxMs', String(maxMs));
    if (wait) args.push('-Wait');
  }
  if (args.some((arg) => FORBIDDEN_ARG.test(arg))) throw new Error('audio device script only runs play-to-device.ps1');
  return args;
}

export function parseScriptResult(stdout) {
  const lines = String(stdout || '').replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('{'));
  if (!lines.length) return null;
  return JSON.parse(lines[lines.length - 1]);
}

function unsupported(platform) {
  return `list_audio_devices and play_clip_to_virtual_mic play to a named Windows playback device. This process is ${platform}.`;
}

function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name);
  const want = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === want) return value;
  }
  return undefined;
}

async function readLimited(res) {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_CLIP_BYTES) {
        await reader.cancel();
        return failure({ code: 'clip_too_large', error: 'Clip is larger than 32 MB.' });
      }
      chunks.push(Buffer.from(value));
    }
    return { ok: true, buffer: Buffer.concat(chunks) };
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > MAX_CLIP_BYTES) return failure({ code: 'clip_too_large', error: 'Clip is larger than 32 MB.' });
  return { ok: true, buffer };
}

async function fetchClipBytes(url, deps, hopsLeft) {
  const checked = assertHostedClipUrl(url, deps.hostedUrl);
  if (!checked.ok) return checked;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return failure({ code: 'download_failed', error: 'fetch is not available in this runtime.' });
  }
  let res;
  try {
    res = await fetchImpl(checked.url, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'audio/wav, application/octet-stream;q=0.9' },
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(60_000) : undefined,
    });
  } catch (err) {
    return failure({ code: 'download_failed', error: redactSecrets(err?.message || 'Clip download failed.') });
  }
  const status = Number(res?.status || 0);
  if (status >= 300 && status < 400) {
    let next;
    try {
      next = new URL(headerValue(res.headers, 'location') || '', checked.url);
    } catch {
      return failure({ code: 'redirect_refused', error: 'Clip download refused a redirect.' });
    }
    const allowed = assertHostedClipUrl(next.toString(), deps.hostedUrl);
    if (!allowed.ok || hopsLeft < 1) {
      return failure({ code: 'redirect_refused', error: 'Clip download refused a redirect off the allowed hosts.' });
    }
    return fetchClipBytes(allowed.url, deps, hopsLeft - 1);
  }
  if (status === 404) {
    return failure({ code: 'clip_not_found', error: 'The clip was not found. It may have expired or been deleted.' });
  }
  if (status === 401 || status === 403) {
    return failure({ code: 'hosted_auth', error: 'Hosted clip download was not authorized.' });
  }
  if (!res?.ok) {
    return failure({ code: 'download_failed', error: `Clip download failed with status ${status || 'unknown'}.` });
  }
  const length = Number(headerValue(res.headers, 'content-length'));
  if (Number.isFinite(length) && length > MAX_CLIP_BYTES) {
    return failure({ code: 'clip_too_large', error: 'Clip is larger than 32 MB.' });
  }
  return readLimited(res);
}

async function downloadHostedWav(url, deps) {
  const body = await fetchClipBytes(url, deps, 1);
  if (!body.ok) return body;
  const dir = await mkdtemp(join(tmpdir(), 'uefn-mic-'));
  const path = join(dir, 'clip.wav');
  await writeFile(path, body.buffer);
  return { ok: true, path, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

async function resolveLocalWav(source, root) {
  if (/^(?:[/\\]{2})/.test(source)) {
    return failure({ code: 'path_outside_workspace', error: 'Network paths are not workspace wav files.' });
  }
  let base;
  try {
    base = await realpath(root);
  } catch {
    return failure({ code: 'workspace_unavailable', error: 'Workspace path is not available.' });
  }
  const abs = resolve(base, source);
  if (!isInside(base, abs)) {
    return failure({ code: 'path_outside_workspace', error: 'Wav path must stay inside the workspace.' });
  }
  let real;
  try {
    real = await realpath(abs);
  } catch (err) {
    if (err?.code === 'ENOENT') return failure({ code: 'file_not_found', error: 'Wav was not found in the workspace.' });
    return failure({ code: 'file_not_found', error: 'Wav path could not be resolved inside the workspace.' });
  }
  if (!isInside(base, real)) {
    return failure({ code: 'path_outside_workspace', error: 'Wav path must stay inside the workspace.' });
  }
  let info;
  try {
    info = await stat(real);
  } catch {
    return failure({ code: 'file_not_found', error: 'Wav was not found in the workspace.' });
  }
  if (!info.isFile() || !real.toLowerCase().endsWith('.wav')) {
    return failure({ code: 'unsupported_source', error: 'Local source must be a .wav file inside the workspace.' });
  }
  return { ok: true, path: real };
}

async function resolveSource(source, deps) {
  const kind = classifySource(source);
  if (kind.kind === 'clip_id') {
    const clip = voiceClipUrl(kind.value);
    if (!clip.ok) return failure(clip);
    return downloadHostedWav(clip.url, deps);
  }
  if (kind.kind === 'url') return downloadHostedWav(kind.value, deps);
  const root = deps.workspace || workspaceRoot(deps.env);
  return resolveLocalWav(kind.value, root);
}

async function preparePlaybackWav(source, gainDb) {
  let parsed;
  try {
    parsed = parseWav(await readFile(source.path));
  } catch (err) {
    await source.cleanup?.();
    return failure({ code: err.code || 'invalid_wav', error: err.message || 'Wav could not be read.' });
  }
  if (parsed.frames <= 0) {
    await source.cleanup?.();
    return failure({ code: 'invalid_wav', error: 'Wav has no audio frames.' });
  }
  const durationMs = Math.max(1, parsed.durationMs);
  if (durationMs > MAX_CLIP_MS) {
    await source.cleanup?.();
    return failure({ code: 'clip_too_long', error: 'Wav is longer than 180 seconds.' });
  }
  if (gainDb === 0) return { ok: true, path: source.path, durationMs, cleanup: source.cleanup };
  const gained = applyGainPcm16(parsed.samples, gainDb);
  const dir = await mkdtemp(join(tmpdir(), 'uefn-mic-'));
  const path = join(dir, 'gained.wav');
  await writeFile(path, encodePcm16Wav({ sampleRate: parsed.sampleRate, channels: parsed.channels, samples: gained }));
  return {
    ok: true,
    path,
    durationMs,
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true });
      await source.cleanup?.();
    },
  };
}

export function createLineReader(child) {
  const chunks = [];
  let emitted = 0;
  const lines = [];
  const waiting = [];
  let failed = null;
  const push = (line) => {
    if (waiting.length) waiting.shift().resolve(line);
    else lines.push(line);
  };
  const finish = (error) => {
    failed = error;
    while (waiting.length) waiting.shift().reject(error);
  };
  const pump = () => {
    const text = decodePowerShellOutput(Buffer.concat(chunks)).replace(/\r/g, '');
    const fresh = text.slice(emitted);
    const idx = fresh.lastIndexOf('\n');
    if (idx < 0) return;
    const ready = fresh.slice(0, idx);
    emitted += idx + 1;
    for (const line of ready.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) push(trimmed);
    }
  };
  child.stdout.on('data', (chunk) => {
    chunks.push(Buffer.from(chunk));
    pump();
  });
  child.stdout.on('end', () => {
    pump();
    const text = decodePowerShellOutput(Buffer.concat(chunks)).replace(/\r/g, '');
    const tail = text.slice(emitted).trim();
    if (tail) push(tail);
    finish(new Error('audio device script closed before sending a result'));
  });
  child.on('error', finish);
  return {
    next(timeoutMs) {
      if (failed && !lines.length) return Promise.reject(failed);
      if (lines.length) return Promise.resolve(lines.shift());
      return new Promise((resolveNext, rejectNext) => {
        const timer = setTimeout(() => {
          const position = waiting.indexOf(waiter);
          if (position >= 0) waiting.splice(position, 1);
          rejectNext(new Error('audio device script timed out waiting for a result'));
        }, timeoutMs);
        const waiter = {
          resolve: (line) => { clearTimeout(timer); resolveNext(line); },
          reject: (err) => { clearTimeout(timer); rejectNext(err); },
        };
        waiting.push(waiter);
      });
    },
  };
}

function runToEnd(args, timeoutMs) {
  const exe = powershellExe();
  return new Promise((resolveRun, rejectRun) => {
    let child;
    try {
      child = spawn(exe, args, { windowsHide: true, env: windowsPowerShellEnv() });
    } catch (err) {
      rejectRun(err);
      return;
    }
    const out = [];
    const errChunks = [];
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      rejectRun(new Error('audio device script timed out'));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => out.push(Buffer.from(chunk)));
    child.stderr.on('data', (chunk) => errChunks.push(Buffer.from(chunk)));
    child.on('error', (err) => {
      clearTimeout(timer);
      rejectRun(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolveRun({
        code,
        stdout: decodePowerShellOutput(Buffer.concat(out)),
        stderr: decodePowerShellOutput(Buffer.concat(errChunks)).trim(),
      });
    });
  });
}

async function listDevicesWithScript(timeoutMs = 30_000) {
  if (!existsSync(SCRIPT)) throw new Error('audio device script is not installed');
  const result = await runToEnd(buildDeviceScriptArgs({ scriptPath: SCRIPT, action: 'List' }), timeoutMs);
  const parsed = parseScriptResult(result.stdout);
  if (!parsed?.ok) {
    throw new Error(redactSecrets(parsed?.error || result.stderr || 'device list failed'));
  }
  return parsed;
}

// signal: an AbortSignal that terminates this exact playback child (the process this call spawned)
// at any point, including before its first receipt. With wait=true the script's first receipt only
// arrives when playback ends, so a stop must not wait for it.
export function playWithScript({ device, path, wait, maxMs, expectedDeviceId, reportTimeoutMs, signal }, { spawnImpl = spawn, scriptExists = () => existsSync(SCRIPT) } = {}) {
  if (!scriptExists()) return Promise.reject(new Error('audio device script is not installed'));
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('playback stopped'), { result: { code: 'playback_stopped' } }));
  const args = buildDeviceScriptArgs({ scriptPath: SCRIPT, action: 'Play', device, wavPath: path, maxMs, wait, expectedDeviceId });
  const exe = powershellExe();
  return new Promise((resolvePlay, rejectPlay) => {
    let child;
    try {
      child = spawnImpl(exe, args, { windowsHide: true, env: windowsPowerShellEnv() });
    } catch (err) {
      rejectPlay(err);
      return;
    }
    const onAbort = () => {
      try { child.kill(); } catch { /* already gone */ }
      fail(Object.assign(new Error('playback stopped'), { result: { code: 'playback_stopped' } }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('close', () => signal?.removeEventListener('abort', onAbort));
    const reader = createLineReader(child);
    let stderr = '';
    let settled = false;
    let closed = null;
    const budget = Math.min(200_000, Math.max(5_000, Number(reportTimeoutMs ?? maxMs) || 30_000));
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      if (!settled) {
        settled = true;
        rejectPlay(new Error('playback timed out'));
      }
    }, budget + 2_000);
    child.stderr.on('data', (chunk) => { stderr += decodePowerShellOutput(chunk); });
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch { /* already gone */ }
      rejectPlay(err);
    };
    child.on('error', (err) => fail(err));
    child.on('close', (code) => { closed = code; });
    reader.next(budget).then((line) => {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        fail(new Error('audio device script returned non-JSON'));
        return;
      }
      if (!parsed.ok || parsed.played === false) {
        const err = new Error(redactSecrets(parsed.error || parsed.code || 'playback failed'));
        err.result = parsed;
        fail(err);
        return;
      }
      // Already settled (aborted or timed out before this receipt was handled): nobody will observe
      // a completion promise, so do not create one (its rejection on close would be unhandled).
      if (settled) return;
      const done = new Promise((resolveDone, rejectDone) => {
        const finish = (code) => {
          clearTimeout(timer);
          if (code === 0) resolveDone({ ended_at: wait ? parsed.ended_at : null });
          else rejectDone(new Error(redactSecrets(stderr || `playback process exited ${code}`)));
        };
        if (closed !== null) finish(closed);
        else child.on('close', finish);
      });
      if (!settled) {
        settled = true;
        resolvePlay({ started_at: parsed.started_at, done, stop: () => { try { child.kill(); } catch { /* already gone */ } } });
      }
    }).catch((err) => fail(err));
  });
}

function defaultAudio({ deviceListTimeoutMs } = {}) {
  return {
    platform: process.platform,
    listDevices: () => listDevicesWithScript(deviceListTimeoutMs),
    play: playWithScript,
  };
}

export async function listAudioDevices(deps = {}) {
  const audio = deps.audio || defaultAudio(deps);
  if (audio.platform !== 'win32') return failure({ code: 'unsupported_platform', error: unsupported(audio.platform) });
  try {
    const devices = normalizeDevices(await audio.listDevices());
    return { ok: true, ...deviceNames(devices), notice: PARTY_NOTICE, ...(deps.includeDeviceIds ? { devices } : {}) };
  } catch (err) {
    return failure({ code: 'device_list_failed', error: redactSecrets(err?.message || 'device list failed') });
  }
}

export async function playClipToVirtualMic(args = {}, deps = {}) {
  const validation = validatePlayArgs(args);
  if (!validation.ok) return validation;
  const audio = deps.audio || defaultAudio(deps);
  if (audio.platform !== 'win32') return failure({ code: 'unsupported_platform', error: unsupported(audio.platform) });
  let devices;
  try {
    devices = normalizeDevices(await audio.listDevices());
  } catch (err) {
    return failure({ code: 'device_list_failed', error: redactSecrets(err?.message || 'device list failed') });
  }
  const match = matchPlaybackDevice(validation.device, devices, deps.expectedDeviceId);
  if (!match.ok) {
    return failure({
      code: 'device_not_found',
      error: 'No playback device matched the requested name. Nothing was played.',
      device: validation.device,
      devices: deviceNames(devices),
    });
  }
  const slot = deps.slot;
  if (slot && !slot.tryEnter()) {
    return failure({ code: 'playback_busy', error: 'A clip is already playing on this client.' });
  }
  let released = false;
  let deferRelease = false;
  const cleanups = [];
  const release = async () => {
    if (released) return;
    released = true;
    slot?.leave();
    for (const cleanup of cleanups) {
      try { await cleanup(); } catch { /* temp file cleanup is best-effort */ }
    }
  };
  try {
    const source = await resolveSource(validation.source, deps);
    if (!source.ok) return failure(source);
    const prepared = await preparePlaybackWav(source, validation.gainDb);
    if (!prepared.ok) return prepared;
    if (prepared.cleanup) cleanups.push(prepared.cleanup);
    if (deps.beforePlayback) {
      const readiness = await deps.beforePlayback({ durationMs: prepared.durationMs });
      if (!readiness.ok) return failure(readiness);
    }
    if (deps.signal?.aborted) return failure({ code: 'playback_stopped', error: 'Playback was stopped before it started.' });
    const session = await audio.play({
      device: match.device.name,
      deviceId: match.device.id,
      ...(deps.expectedDeviceId !== undefined ? { expectedDeviceId: deps.expectedDeviceId } : {}),
      ...(deps.playbackReportTimeoutMs !== undefined ? { reportTimeoutMs: deps.playbackReportTimeoutMs } : {}),
      path: prepared.path,
      wait: validation.wait,
      // The backend terminates its own playback child on abort, during startup and playback.
      ...(deps.signal ? { signal: deps.signal } : {}),
      maxMs: Math.min(deps.maxPlaybackMs ?? 200_000, prepared.durationMs + 20_000),
    });
    // A caller's AbortSignal (e.g. a playtest stop or a released push-to-talk key) ends playback.
    const onAbort = () => { try { session?.stop?.(); } catch { /* already gone */ } };
    if (deps.signal) {
      if (deps.signal.aborted) onAbort();
      else deps.signal.addEventListener('abort', onAbort, { once: true });
      cleanups.push(() => deps.signal.removeEventListener('abort', onAbort));
    }
    const started_at = normalizeTimestamp(session?.started_at);
    if (!started_at) {
      deferRelease = true;
      Promise.resolve(session?.done).then(() => release(), () => release());
      return failure({ code: 'playback_failed', error: 'Playback did not report a start time.' });
    }
    if (!validation.wait) {
      deferRelease = true;
      Promise.resolve(session.done).then(() => release(), () => release());
      return {
        ok: true,
        played: true,
        device: match.device.name,
        started_at,
        ended_at: null,
        duration_ms: prepared.durationMs,
        wait: false,
        notice: PARTY_NOTICE,
      };
    }
    let ended;
    try {
      ended = await session.done;
    } catch (err) {
      if (deps.signal?.aborted) return failure({ code: 'playback_stopped', error: 'Playback was stopped.', started_at });
      throw err;
    }
    if (deps.signal?.aborted) return failure({ code: 'playback_stopped', error: 'Playback was stopped.', started_at });
    const ended_at = normalizeTimestamp(ended?.ended_at);
    if (!ended_at) return failure({ code: 'playback_failed', error: 'Playback did not report an end time.' });
    const duration_ms = Date.parse(ended_at) - Date.parse(started_at);
    if (!Number.isInteger(duration_ms) || duration_ms < 0) {
      return failure({ code: 'playback_failed', error: 'Playback timestamps were not usable.' });
    }
    return {
      ok: true,
      played: true,
      device: match.device.name,
      started_at,
      ended_at,
      duration_ms,
      notice: PARTY_NOTICE,
    };
  } catch (err) {
    if (err?.result?.code === 'device_not_found') {
      return failure({
        code: 'device_not_found',
        error: 'No playback device matched the requested name. Nothing was played.',
        device: validation.device,
        devices: err.result.devices || deviceNames(devices),
      });
    }
    return failure({ code: err?.result?.code || 'playback_failed', error: redactSecrets(err?.message || 'playback failed') });
  } finally {
    if (!deferRelease) await release();
  }
}

function jsonResult(result) {
  return {
    content: [{ type: 'text', text: JSON.stringify(result) }],
    isError: result?.ok === false || result?.played === false,
  };
}

export function createPlaySlot() {
  return {
    busy: false,
    tryEnter() {
      if (this.busy) return false;
      this.busy = true;
      return true;
    },
    leave() {
      this.busy = false;
    },
  };
}

export function registerVirtualMicTools(server, deps = {}) {
  const slot = deps.slot || createPlaySlot();
  server.tool('list_audio_devices', LIST_AUDIO_DEVICES_DESCRIPTION, {}, async () => jsonResult(await listAudioDevices(deps)));
  server.tool(
    'play_clip_to_virtual_mic',
    PLAY_CLIP_DESCRIPTION,
    {
      source: z.string().min(1).max(4096).describe('clip_id from generate_voice, an https /voice/ wav on the uefnmcp host or shots.uefnmcp.com, or a wav path inside the workspace'),
      device: z.string().min(1).max(200).describe('Required playback device name. There is no default.'),
      gain_db: z.number().min(GAIN_DB_MIN).max(GAIN_DB_MAX).optional().describe('Gain in dB from -12 to +6. Default 0.'),
      wait: z.boolean().optional().describe('Return after playback finishes. Default true.'),
    },
    async (args) => jsonResult(await playClipToVirtualMic(args, { ...deps, slot })),
  );
}

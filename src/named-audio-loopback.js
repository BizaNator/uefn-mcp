import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { encodePcm16Wav, listAudioDevices, playClipToVirtualMic } from './virtual-mic.js';

const CABLE_PLAYBACKS = [
  'CABLE Input (VB-Audio Virtual Cable)',
  'CABLE In 16 Ch (VB-Audio Virtual Cable)',
  'Speakers (VB-Audio Virtual Cable)',
];
const CABLE_CAPTURE = 'CABLE Output (VB-Audio Virtual Cable)';
const SAMPLE_RATE = 16000;
const CAPTURE_SECONDS = 12;
const CAPTURE_BYTES = SAMPLE_RATE * 2 * CAPTURE_SECONDS;
const WINDOW = 1280; // 80 ms
const HOP = 320; // 20 ms
const TONE = 11520; // 720 ms
const SPACING = 12800; // 800 ms
const FREQUENCIES = [925, 1475, 1825];
const DSHOW_ID = /^@device_(?:cm|pnp)_[^:"\r\n\0]{1,1000}$/i;
const runFile = promisify(execFile);

function fail(code, error) {
  return { ok: false, detected: false, code, error };
}

export function makeProbeWav() {
  const lead = 1600;
  const samples = new Int16Array(2 * lead + FREQUENCIES.length * SPACING);
  for (const [marker, frequency] of FREQUENCIES.entries()) {
    for (let i = 0; i < TONE; i++) {
      const envelope = Math.min(1, i / 128, (TONE - 1 - i) / 128);
      const phase = 2 * Math.PI * frequency * i / SAMPLE_RATE;
      samples[lead + marker * SPACING + i] = Math.round(2048 * envelope * Math.sin(phase));
    }
  }
  return encodePcm16Wav({ sampleRate: SAMPLE_RATE, channels: 1, samples });
}

const toneKernels = FREQUENCIES.map((frequency) => {
  const phases = Array.from({ length: WINDOW }, (_, i) => 2 * Math.PI * frequency * i / SAMPLE_RATE);
  return { sin: phases.map(Math.sin), cos: phases.map(Math.cos) };
});

function matchesTone(pcm, start, { sin, cos }) {
  let energy = 0;
  let inPhase = 0;
  let quadrature = 0;
  for (let i = 0; i < WINDOW; i++) {
    const value = pcm.readInt16LE(2 * (start + i));
    energy += value * value;
    inPhase += value * cos[i];
    quadrature += value * sin[i];
  }
  return energy >= WINDOW * 160 ** 2 &&
    2 * (inPhase ** 2 + quadrature ** 2) >= 0.65 * WINDOW * energy;
}

export function detectProbe(pcm) {
  if (!Buffer.isBuffer(pcm) || pcm.length > CAPTURE_BYTES) return false;
  const markerSpan = (toneKernels.length - 1) * SPACING + WINDOW;
  for (let start = 0; start + markerSpan <= pcm.length / 2; start += HOP) {
    if (toneKernels.every((kernel, marker) => matchesTone(pcm, start + marker * SPACING, kernel))) {
      return true;
    }
  }
  return false;
}

export function selectDshowCapture(stderr, wanted) {
  const matches = [];
  let pending;
  for (const line of String(stderr).split(/\r?\n/)) {
    const log = /^\[(?:dshow|in#\d+) @ [^\]]+\]\s+(.*)$/.exec(line)?.[1]?.trim();
    if (!log) continue;
    const listed = /^"([^"]+)"\s+\((audio|video|none)\)$/.exec(log);
    if (listed) {
      pending = listed[1] === wanted && listed[2] === 'audio' ? { id: null } : undefined;
      if (pending) matches.push(pending);
      continue;
    }
    const alternative = /^Alternative name "([^"]+)"$/.exec(log)?.[1];
    if (pending && DSHOW_ID.test(alternative || '')) pending.id = alternative;
    pending = undefined;
  }
  return matches.length === 1 ? matches[0].id : null;
}

export function captureArgs(id) {
  if (!DSHOW_ID.test(id)) throw new Error('Invalid DirectShow capture identifier.');
  return [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'dshow',
    '-i', `audio=${id}`, '-map', '0:a:0', '-t', String(CAPTURE_SECONDS),
    '-ac', '1', '-ar', String(SAMPLE_RATE), '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
  ];
}

async function findCaptureDevice(name, executable) {
  let stderr;
  try {
    ({ stderr } = await runFile(executable, ['-nostdin', '-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], {
      windowsHide: true, timeout: 5000, maxBuffer: 256 * 1024, encoding: 'utf8',
    }));
  } catch (error) {
    // FFmpeg commonly reports a nonzero exit after listing devices.
    if (typeof error.code !== 'number' || error.killed) throw error;
    stderr = error.stderr;
  }
  return selectDshowCapture(stderr, name);
}

function startCapture(id, executable) {
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });
  let child;
  const done = new Promise((resolve) => {
    child = execFile(executable, captureArgs(id), {
      windowsHide: true, timeout: 16000, maxBuffer: CAPTURE_BYTES + 4096, encoding: 'buffer',
    }, (error, stdout) => {
      markReady('failed');
      resolve({ ok: !error && stdout.length <= CAPTURE_BYTES, pcm: stdout });
    });
    const preRoll = Buffer.alloc(2 * WINDOW);
    let used = 0;
    function checkQuiet(chunk) {
      used += chunk.copy(preRoll, used, 0, Math.min(chunk.length, preRoll.length - used));
      if (used < preRoll.length) return;
      child.stdout.off('data', checkQuiet);
      let energy = 0;
      for (let i = 0; i < preRoll.length; i += 2) energy += preRoll.readInt16LE(i) ** 2;
      markReady(energy > WINDOW * 64 ** 2 ? 'active' : 'ready');
    }
    child.stdout.on('data', checkQuiet);
  });
  return { ready, done, stop: () => { if (child?.exitCode === null) child.kill(); } };
}

function uniqueDevice(names, wanted) {
  const matching = names.filter(({ name }) => name.toLowerCase() === wanted.toLowerCase());
  if (matching.length !== 1 || matching[0].name !== wanted || matching[0].id === wanted) return null;
  return matching[0];
}

export async function probeNamedAudioLoopback(args = {}, deps = {}) {
  if ((deps.audio?.platform ?? process.platform) !== 'win32') {
    return fail('unsupported_platform', 'The virtual cable probe needs Windows and a DirectShow-capable FFmpeg.');
  }
  const playbackDevice = args.playback_device;
  if (!CABLE_PLAYBACKS.includes(playbackDevice) || args.capture_device !== CABLE_CAPTURE) {
    return fail('unsupported_pair', 'Explicitly name an allowed VB-Audio Virtual Cable input and the exact cable output.');
  }
  const { slot, audio } = deps;
  if (slot && !slot.tryEnter()) return fail('playback_busy', 'The local playback slot is in use.');

  const executable = deps.ffmpeg || process.env.UEFN_PLAYTEST_FFMPEG || 'ffmpeg';
  const deviceDeps = { audio, deviceListTimeoutMs: 12000 };
  let capture;
  let scratch;
  try {
    const discovery = await listAudioDevices({ ...deviceDeps, includeDeviceIds: true });
    if (!discovery.ok) return fail(discovery.code, 'Windows audio endpoints could not be enumerated.');
    const render = uniqueDevice(discovery.devices.playback, playbackDevice);
    if (!render || !uniqueDevice(discovery.devices.capture, CABLE_CAPTURE)) {
      return fail('device_not_unique', 'Both named cable endpoints must appear exactly once in Windows.');
    }
    const id = await (deps.findCaptureDevice || findCaptureDevice)(CABLE_CAPTURE, executable);
    if (!id) return fail('capture_unavailable', 'DirectShow did not report one exact named capture endpoint.');

    scratch = await mkdtemp(join(tmpdir(), 'uefn-mic-probe-'));
    const source = join(scratch, 'probe.wav');
    await writeFile(source, makeProbeWav());
    const playback = await playClipToVirtualMic({ source, device: playbackDevice, wait: true }, {
      ...deviceDeps,
      workspace: scratch,
      maxPlaybackMs: 4500,
      playbackReportTimeoutMs: 20000,
      expectedDeviceId: render.id,
      async beforePlayback() {
        capture = (deps.startCapture || startCapture)(id, executable);
        const ready = await capture.ready;
        if (ready === 'active') return fail('capture_already_active', 'The virtual cable carried audio before the probe.');
        if (ready !== 'ready') return fail('capture_unavailable', 'The named capture endpoint did not deliver a quiet pre-roll.');
        return { ok: true };
      },
    });
    if (!playback.ok) return fail(playback.code, playback.error);
    const result = await capture.done;
    if (!result.ok) return fail('capture_unavailable', 'The bounded capture failed.');
    if (!detectProbe(result.pcm)) return fail('signal_not_detected', 'The capture did not contain the ordered probe tones.');
    return { ok: true, detected: true, playback_device: playbackDevice, capture_device: CABLE_CAPTURE };
  } catch {
    return fail('capture_unavailable', 'Could not run the named virtual cable probe.');
  } finally {
    try {
      capture?.stop();
      await capture?.done;
    } finally {
      try {
        if (scratch) await rm(scratch, { recursive: true, force: true });
      } finally {
        slot?.leave();
      }
    }
  }
}

export function registerNamedAudioLoopback(server, deps) {
  server.tool(
    'check_virtual_mic_loopback',
    'Local Windows playtest probe. Detect a generated test signal sent through the standard named VB-Audio Virtual Cable. Returns detection only. Use a dedicated idle cable with game and voice sessions closed.',
    {
      playback_device: z.enum(CABLE_PLAYBACKS),
      capture_device: z.literal(CABLE_CAPTURE),
    },
    async (args) => {
      const result = await probeNamedAudioLoopback(args, deps);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !result.ok };
    },
  );
}

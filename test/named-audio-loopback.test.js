import assert from 'node:assert/strict';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUeFnMcpServer } from '../src/server.js';
import {
  captureArgs, detectProbe, makeProbeWav, probeNamedAudioLoopback, selectDshowCapture,
} from '../src/named-audio-loopback.js';
import { createPlaySlot } from '../src/virtual-mic.js';

const playback_device = 'CABLE Input (VB-Audio Virtual Cable)';
const sixteenChannelPlayback = 'CABLE In 16 Ch (VB-Audio Virtual Cable)';
const cableSpeakersPlayback = 'Speakers (VB-Audio Virtual Cable)';
const capture_device = 'CABLE Output (VB-Audio Virtual Cable)';
const args = { playback_device, capture_device };
const renderId = 'render-device-a';
const alternative = String.raw`@device_cm_{33d9a762-90c8-11d0-bd43-00a0c911ce86}\wave_{12345678-1234-1234-1234-123456789abc}`;
const transcript = `[dshow @ 1234] "${capture_device}" (audio)
[dshow @ 1234]   Alternative name "${alternative}"`;

test('only one exact DirectShow audio endpoint can supply the capture identifier', () => {
  assert.equal(selectDshowCapture(transcript, capture_device), alternative);
  assert.equal(selectDshowCapture(transcript.replaceAll('[dshow @', '[in#0 @'), capture_device), alternative);
  assert.equal(selectDshowCapture(`${transcript}\n${transcript}`, capture_device), null);
  assert.equal(selectDshowCapture(transcript.replace('(audio)', '(video)'), capture_device), null);
  assert.equal(selectDshowCapture(transcript.replace('wave_', 'audio:wave_'), capture_device), null);
  assert.equal(selectDshowCapture(transcript, 'Microphone'), null);

  const command = captureArgs(alternative);
  assert.equal(command[command.indexOf('-i') + 1], `audio=${alternative}`);
  assert.equal(command[command.indexOf('-t') + 1], '12');
  assert.equal(command.at(-1), 'pipe:1');
});

test('the detector distinguishes the delayed synthetic signal from silence and a steady tone', () => {
  const signal = makeProbeWav().subarray(44);
  assert.equal(signal.length / (2 * 16000), 2.6);
  assert.equal(detectProbe(Buffer.concat([Buffer.alloc(3842), signal, Buffer.alloc(3200)])), true);
  assert.equal(detectProbe(Buffer.alloc(signal.length)), false);
  const steady = Buffer.alloc(signal.length);
  for (let i = 0; i < steady.length / 2; i++) {
    steady.writeInt16LE(Math.round(4096 * Math.sin(2 * Math.PI * 925 * i / 16000)), i * 2);
  }
  assert.equal(detectProbe(steady), false);
  const reversed = Buffer.alloc(signal.length);
  for (let i = 0; i < signal.length / 2; i++) {
    reversed.writeInt16LE(signal.readInt16LE(signal.length - 2 - i * 2), i * 2);
  }
  assert.equal(detectProbe(reversed), false);
});

function fakeRoute({ playback = playback_device, capture = [capture_device], ready = 'ready', signal = makeProbeWav().subarray(44), played = true } = {}) {
  const calls = [];
  const slot = createPlaySlot();
  const deps = {
    slot,
    audio: {
      platform: 'win32',
      async listDevices() {
        calls.push('list');
        return {
          playback: [{ name: playback, id: renderId }],
          capture: capture.map((name, i) => ({ name, id: `capture-device-${i}` })),
        };
      },
      async play({ device, path, wait, maxMs, reportTimeoutMs, expectedDeviceId }) {
        calls.push('play');
        assert.equal(device, playback);
        assert.equal(wait, true);
        assert.equal(maxMs, 4500);
        assert.equal(reportTimeoutMs, 20000);
        assert.equal(expectedDeviceId, renderId);
        assert.deepEqual(await readFile(path), makeProbeWav());
        const started_at = '2026-12-07T22:40:00.000Z';
        return played ?
          { started_at, done: Promise.resolve({ ended_at: '2026-12-07T22:40:01.000Z' }) } :
          { started_at, done: Promise.reject(new Error('fake playback failure')) };
      },
    },
    async findCaptureDevice(name) {
      calls.push('discover');
      assert.equal(name, capture_device);
      return alternative;
    },
    startCapture(id) {
      calls.push('capture');
      assert.equal(id, alternative);
      return {
        ready: Promise.resolve(ready),
        done: Promise.resolve({ ok: true, pcm: signal }),
        stop() { calls.push('stop'); },
      };
    },
  };
  return { deps, calls, slot };
}

test('probe reuses named playback, returns detection only, and releases its shared slot', async () => {
  const { deps, calls, slot } = fakeRoute();
  const result = await probeNamedAudioLoopback(args, deps);
  assert.deepEqual(result, { ok: true, detected: true, playback_device, capture_device });
  assert.deepEqual(calls, ['list', 'discover', 'list', 'capture', 'play', 'stop']);
  assert.equal(slot.busy, false);
});

test('probe refuses a replaced or newly ambiguous render endpoint before play', async () => {
  for (const playback of [
    [{ name: playback_device, id: 'replacement-render' }],
    [{ name: playback_device, id: renderId }, { name: playback_device.toLowerCase(), id: 'duplicate-render' }],
  ]) {
    const { deps, calls } = fakeRoute();
    const list = deps.audio.listDevices;
    let reads = 0;
    deps.audio.listDevices = async () => {
      const devices = await list();
      return ++reads === 1 ? devices : { ...devices, playback };
    };
    const result = await probeNamedAudioLoopback(args, deps);
    assert.equal(result.code, 'device_not_found');
    assert.deepEqual(calls, ['list', 'discover', 'list']);
  }
});

test('probe refuses other inputs and duplicate endpoints before capture or playback', async () => {
  const { deps, calls, slot } = fakeRoute();
  assert.equal((await probeNamedAudioLoopback({ ...args, capture_device: 'Microphone' }, deps)).code, 'unsupported_pair');
  assert.equal((await probeNamedAudioLoopback({ ...args, capture_device: undefined }, deps)).code, 'unsupported_pair');
  assert.equal((await probeNamedAudioLoopback({
    ...args, playback_device: 'Speakers',
  }, deps)).code, 'unsupported_pair');
  assert.deepEqual(calls, []);
  const duplicate = fakeRoute({ capture: [capture_device, capture_device.toLowerCase()] });
  assert.equal((await probeNamedAudioLoopback(args, duplicate.deps)).code, 'device_not_unique');
  assert.deepEqual(duplicate.calls, ['list']);
  const unavailable = fakeRoute();
  unavailable.deps.findCaptureDevice = async () => null;
  assert.equal((await probeNamedAudioLoopback(args, unavailable.deps)).code, 'capture_unavailable');
  assert.deepEqual(unavailable.calls, ['list']);
  assert.equal((await probeNamedAudioLoopback(args, { audio: { platform: 'linux' } })).code, 'unsupported_platform');
  assert.equal(slot.tryEnter(), true);
  assert.equal((await probeNamedAudioLoopback(args, deps)).code, 'playback_busy');
  assert.deepEqual(calls, []);
  slot.leave();
});

test('probe accepts the explicit 16-channel cable input with the same exact capture endpoint', async () => {
  const { deps } = fakeRoute({ playback: sixteenChannelPlayback });
  const result = await probeNamedAudioLoopback({ playback_device: sixteenChannelPlayback, capture_device }, deps);
  assert.deepEqual(result, { ok: true, detected: true, playback_device: sixteenChannelPlayback, capture_device });
});

test('probe accepts the full VB-Audio Speakers name with the same exact capture endpoint', async () => {
  const { deps, calls, slot } = fakeRoute({ playback: cableSpeakersPlayback });
  const result = await probeNamedAudioLoopback({ playback_device: cableSpeakersPlayback, capture_device }, deps);
  assert.deepEqual(result, { ok: true, detected: true, playback_device: cableSpeakersPlayback, capture_device });
  assert.deepEqual(calls, ['list', 'discover', 'list', 'capture', 'play', 'stop']);
  assert.equal(slot.busy, false);
});

test('active or stalled capture and failed playback produce no success or retained capture', async () => {
  for (const [options, code, shouldPlay] of [
    [{ ready: 'active' }, 'capture_already_active', false],
    [{ ready: 'failed' }, 'capture_unavailable', false],
    [{ played: false }, 'playback_failed', true],
    [{ signal: Buffer.alloc(1000) }, 'signal_not_detected', true],
  ]) {
    const { deps, calls, slot } = fakeRoute(options);
    const result = await probeNamedAudioLoopback(args, deps);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(calls.includes('play'), shouldPlay);
    assert.equal(calls.at(-1), 'stop');
    assert.equal(slot.busy, false);
    assert.equal('pcm' in result, false);
  }
});

test('probe uses a bounded capture subprocess and the in-memory PCM it returns', { skip: process.platform === 'win32' }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'uefn-loopback-test-'));
  const playbackFile = join(scratch, 'played.pcm');
  const fakeFfmpeg = join(scratch, 'ffmpeg-fixture');
  try {
    const makeFfmpeg = (baseline) => `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('-list_devices')) {
  process.stderr.write(${JSON.stringify(transcript)});
  process.exitCode = 1;
} else {
  if (args[args.indexOf('-i') + 1] !== ${JSON.stringify('audio=' + alternative)} || args.at(-1) !== 'pipe:1') {
    process.exit(2);
  }
  process.stdout.write(Buffer.alloc(3200, ${baseline}));
  const started = Date.now();
  const timer = setInterval(() => {
    if (fs.existsSync(${JSON.stringify(playbackFile)})) {
      clearInterval(timer);
      process.stdout.write(fs.readFileSync(${JSON.stringify(playbackFile)}));
    } else if (Date.now() - started > 3000) {
      clearInterval(timer);
      process.exitCode = 3;
    }
  }, 10);
}
`;
    await writeFile(fakeFfmpeg, makeFfmpeg(0), { mode: 0o700 });
    const { deps } = fakeRoute();
    deps.ffmpeg = fakeFfmpeg;
    delete deps.findCaptureDevice;
    delete deps.startCapture;
    const fakePlay = deps.audio.play;
    deps.audio.play = async (request) => {
      const result = await fakePlay(request);
      const sample = (await readFile(request.path)).subarray(44);
      await writeFile(playbackFile + '.tmp', sample);
      await rename(playbackFile + '.tmp', playbackFile);
      return result;
    };
    assert.deepEqual(await probeNamedAudioLoopback(args, deps), {
      ok: true, detected: true, playback_device, capture_device,
    });
    await writeFile(fakeFfmpeg, makeFfmpeg(1));
    deps.audio.play = async () => assert.fail('active pre-roll must not play the synthetic signal');
    assert.equal((await probeNamedAudioLoopback(args, deps)).code, 'capture_already_active');
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('only local stdio clients register the opt-in playtest probe', () => {
  const local = createUeFnMcpServer({ localClipInspection: true });
  assert.equal(local._registeredTools.check_virtual_mic_loopback.enabled, false);
  assert.equal(createUeFnMcpServer({ toolsets: 'all' })._registeredTools.check_virtual_mic_loopback, undefined);
});

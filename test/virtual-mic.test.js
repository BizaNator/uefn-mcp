import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { lintPs1Source } from '../scripts/check-ps1-parse.mjs';
import { createUeFnMcpServer } from '../src/server.js';
import { enableToolsetOnServer, TOOLSETS } from '../src/toolsets.js';
import { CLIP_ID_RE, redactSecrets, voiceClipUrl } from '../src/voice-clip.js';
import {
  applyGainPcm16,
  assertHostedClipUrl,
  buildDeviceScriptArgs,
  createLineReader,
  createPlaySlot,
  encodePcm16Wav,
  listAudioDevices,
  parseScriptResult,
  parseWav,
  PARTY_NOTICE,
  playClipToVirtualMic,
  PLAY_CLIP_DESCRIPTION,
} from '../src/virtual-mic.js';

const CABLE = 'CABLE Input (VB-Audio Virtual Cable)';
const CLIP = 'vc_2QBXKQ3FFWKGSWS6PR7E35PU4I';
const HOSTED = 'https://uefnmcp.com/mcp';
const KEY = 'uefn_sk_testkeyvalue';
const BANNED = /\b(EROS|HYDRA|BEAR|BRAINZ|PocketTTS|BizaNator|brandon-lap)\b/i;
const SETTINGS = [/SetDefaultEndpoint/, /IPolicyConfig/, /AudioEndpointVolume/, /SendKeys/, /keybd_event/, /CustomVoiceChat/, /Registry::/, /Set-ItemProperty/];

function wav(samples = new Int16Array([1000, -1000, 0]), sampleRate = 48000, channels = 1) {
  return encodePcm16Wav({ sampleRate, channels, samples });
}

function asArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function deviceList() {
  return {
    playback: [
      { name: CABLE, id: 'cable-in' },
      { name: 'Speakers', id: 'spk' },
    ],
    capture: [{ name: 'CABLE Output (VB-Audio Virtual Cable)', id: 'cable-out' }],
  };
}

function harness(play) {
  const calls = [];
  const audio = {
    platform: 'win32',
    async listDevices() {
      calls.push('list');
      return deviceList();
    },
    async play(req) {
      calls.push('play');
      if (play) return play(req);
      return {
        started_at: '2026-12-06T23:00:00.000Z',
        done: Promise.resolve({ ended_at: '2026-12-06T23:00:01.960Z' }),
      };
    },
  };
  const forbidden = ['setDefaultDevice', 'setMicrophone', 'writeRegistry', 'sendKeys', 'record', 'setEndpointVolume', 'setDefaultEndpoint'];
  const guarded = new Proxy(audio, {
    get(target, prop, receiver) {
      if (forbidden.includes(prop)) throw new Error(`settings call ${String(prop)}`);
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { calls, audio: guarded };
}

describe('virtual mic playback', () => {
  it('distinguishes closed stdout from the deadline and accepts final JSON without a newline', async () => {
    function reader() {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      return { stdout: child.stdout, input: createLineReader(child) };
    }
    const closed = reader();
    const pending = closed.input.next(100);
    closed.stdout.end();
    await assert.rejects(pending, /closed before sending a result/);
    const quiet = reader();
    await assert.rejects(quiet.input.next(5), /timed out waiting for a result/);
    quiet.stdout.end();
    const complete = reader();
    const finalLine = complete.input.next(100);
    complete.stdout.end('{"ok":false,"code":"playback_failed"}');
    assert.equal(await finalLine, '{"ok":false,"code":"playback_failed"}');
  });

  it('parses 16-bit PCM wavs, including a chunk before data', () => {
    const samples = new Int16Array([1000, -2000, 3000, -4000]);
    const encoded = wav(samples);
    const parsed = parseWav(encoded);
    assert.equal(parsed.sampleRate, 48000);
    assert.equal(parsed.channels, 1);
    assert.equal(parsed.bitsPerSample, 16);
    assert.equal(parsed.frames, 4);
    assert.deepEqual([...parsed.samples], [...samples]);
    const junk = Buffer.alloc(12);
    junk.write('JUNK', 0);
    junk.writeUInt32LE(4, 4);
    junk.write('pad!', 8);
    const withJunk = Buffer.concat([encoded.subarray(0, 36), junk, encoded.subarray(36)]);
    assert.deepEqual([...parseWav(withJunk).samples], [...samples]);
    const truncated = Buffer.from(encoded);
    truncated.writeUInt32LE(encoded.readUInt32LE(40) + 8, 40);
    assert.throws(() => parseWav(truncated), /truncated/);
    assert.throws(() => parseWav(Buffer.from('not a wav')), /PCM wav/);
    const stereo = wav(new Int16Array([1, 2, 3, 4]), 48000, 2);
    const stereoParsed = parseWav(stereo);
    assert.equal(stereoParsed.channels, 2);
    assert.equal(stereoParsed.frames, 2);
    assert.equal(parseWav(wav(new Int16Array(480))).durationMs, 10);
  });

  it('clamps amplified 16-bit samples and leaves unity gain unchanged', () => {
    const peaked = applyGainPcm16(Int16Array.from([32767, -32768, 20000, -20000]), 6);
    assert.equal(peaked[0], 32767);
    assert.equal(peaked[1], -32768);
    assert.equal(peaked[2], 32767);
    assert.equal(peaked[3], -32768);
    const quiet = applyGainPcm16(Int16Array.from([1000]), -12);
    assert.equal(quiet[0], Math.round(1000 * 10 ** (-12 / 20)));
    assert.deepEqual([...applyGainPcm16(Int16Array.from([1000, -1000]), 0)], [1000, -1000]);
  });

  it('rejects bad arguments before touching audio', async () => {
    const { calls, audio } = harness();
    for (const [args, code] of [
      [{ device: CABLE }, 'source_required'],
      [{ source: 'line.wav' }, 'device_required'],
      [{ source: 'line.wav', device: CABLE, gain_db: 7 }, 'invalid_gain'],
      [{ source: 'line.wav', device: CABLE, gain_db: -13 }, 'invalid_gain'],
      [{ source: 'line.wav', device: CABLE, gain_db: Number.NaN }, 'invalid_gain'],
      [{ source: 'line.wav', device: 'bad\nname' }, 'device_invalid'],
      [{ source: 'line.wav', device: CABLE, wait: 'yes' }, 'invalid_wait'],
    ]) {
      const result = await playClipToVirtualMic(args, { audio });
      assert.equal(result.code, code, JSON.stringify(result));
      assert.equal(result.played, false);
      assert.equal(result.notice, PARTY_NOTICE);
    }
    assert.deepEqual(calls, []);
  });

  it('returns device_not_found and does not play or download', async () => {
    const { calls, audio } = harness();
    let fetched = false;
    const result = await playClipToVirtualMic({
      source: `https://uefnmcp.com/voice/${CLIP}.wav`,
      device: 'Missing Device',
    }, {
      audio,
      hostedUrl: 'https://uefnmcp.com/mcp',
      fetchImpl: async () => { fetched = true; throw new Error('download'); },
    });
    assert.equal(result.code, 'device_not_found');
    assert.equal(result.played, false);
    assert.deepEqual(result.devices.playback, [CABLE, 'Speakers']);
    assert.deepEqual(result.devices.capture, ['CABLE Output (VB-Audio Virtual Cable)']);
    assert.equal(fetched, false);
    assert.deepEqual(calls, ['list']);
    const duplicate = await playClipToVirtualMic({ source: 'line.wav', device: 'Speakers' }, {
      audio: {
        platform: 'win32',
        async listDevices() { return { playback: [{ name: 'Speakers', id: 'a' }, { name: 'Speakers', id: 'b' }], capture: [] }; },
        async play() { throw new Error('played'); },
      },
    });
    assert.equal(duplicate.code, 'device_not_found');
    assert.equal(duplicate.played, false);
  });

  it('reports real start and end timestamps and the measured duration', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'uefn-mic-time-'));
    try {
      const path = join(dir, 'line.wav');
      await writeFile(path, wav(new Int16Array(48)));
      const { audio } = harness();
      const result = await playClipToVirtualMic({ source: path, device: CABLE, wait: true }, { audio, workspace: dir });
      assert.equal(result.played, true);
      assert.equal(result.ok, true);
      assert.equal(result.device, CABLE);
      assert.equal(result.started_at, '2026-12-06T23:00:00.000Z');
      assert.equal(result.ended_at, '2026-12-06T23:00:01.960Z');
      assert.equal(result.duration_ms, 1960);
      assert.equal(result.notice, PARTY_NOTICE);
      const folded = await playClipToVirtualMic({ source: path, device: CABLE.toLowerCase() }, { audio, workspace: dir });
      assert.equal(folded.device, CABLE);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('writes clamped gain into a temp wav and leaves the source file unchanged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'uefn-mic-gain-'));
    try {
      const path = join(dir, 'line.wav');
      const original = wav(Int16Array.from([32767, 1000]));
      await writeFile(path, original);
      let played;
      const { calls, audio } = harness(async (req) => {
        played = parseWav(await readFile(req.path));
        assert.notEqual(req.path, path);
        return {
          started_at: '2026-12-06T23:00:00.000Z',
          done: Promise.resolve({ ended_at: '2026-12-06T23:00:00.010Z' }),
        };
      });
      const loud = await playClipToVirtualMic({ source: path, device: CABLE, gain_db: 6 }, { audio, workspace: dir });
      assert.equal(loud.played, true);
      assert.equal(played.samples[0], 32767);
      assert.equal(played.samples[1], Math.min(32767, Math.round(1000 * 10 ** (6 / 20))));
      assert.deepEqual([...(await readFile(path))], [...original]);
      let quietSample;
      await playClipToVirtualMic({ source: path, device: CABLE, gain_db: -12 }, {
        audio: {
          platform: 'win32',
          listDevices: audio.listDevices,
          async play(req) {
            quietSample = parseWav(await readFile(req.path)).samples[1];
            return {
              started_at: '2026-12-06T23:00:00.000Z',
              done: Promise.resolve({ ended_at: '2026-12-06T23:00:00.010Z' }),
            };
          },
        },
        workspace: dir,
      });
      assert.equal(quietSample, Math.round(1000 * 10 ** (-12 / 20)));
      assert.ok(calls.includes('play'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps a second play out until the first clip finishes when wait is false', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'uefn-mic-wait-'));
    const slot = createPlaySlot();
    let finish;
    let plays = 0;
    try {
      const path = join(dir, 'line.wav');
      await writeFile(path, wav(new Int16Array(480)));
      const audio = {
        platform: 'win32',
        async listDevices() { return deviceList(); },
        async play() {
          plays += 1;
          return { started_at: '2026-12-06T23:00:00.000Z', done: new Promise((resolve) => { finish = resolve; }) };
        },
      };
      const first = await playClipToVirtualMic({ source: path, device: CABLE, wait: false }, { audio, workspace: dir, slot });
      assert.equal(first.played, true);
      assert.equal(first.ended_at, null);
      assert.equal(first.duration_ms, 10);
      assert.equal(slot.busy, true);
      const second = await playClipToVirtualMic({ source: path, device: CABLE, wait: false }, { audio, workspace: dir, slot });
      assert.equal(second.code, 'playback_busy');
      assert.equal(second.played, false);
      assert.equal(plays, 1);
      finish({ ended_at: null });
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(slot.busy, false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses paths outside the workspace, including a symlink', async () => {
    const root = await mkdtemp(join(tmpdir(), 'uefn-mic-root-'));
    const outside = await mkdtemp(join(tmpdir(), 'uefn-mic-out-'));
    try {
      const workspace = join(root, 'project');
      await writeFile(join(outside, 'secret.wav'), wav());
      const { mkdir } = await import('node:fs/promises');
      await mkdir(workspace);
      await symlink(join(outside, 'secret.wav'), join(workspace, 'link.wav'));
      const { audio } = harness();
      const escaped = await playClipToVirtualMic({ source: join('..', '..', 'secret.wav'), device: CABLE }, { audio, workspace });
      assert.equal(escaped.played, false);
      assert.equal(escaped.code, 'path_outside_workspace');
      const linked = await playClipToVirtualMic({ source: 'link.wav', device: CABLE }, { audio, workspace });
      assert.equal(linked.code, 'path_outside_workspace');
      assert.equal(linked.played, false);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('builds a shots clip URL, downloads it with no key, and refuses other hosts', async () => {
    const { calls, audio } = harness();
    const bytes = wav();
    const fetched = [];
    let signedIn = false;
    const shot = voiceClipUrl(CLIP);
    assert.equal(shot.ok, true);
    assert.equal(shot.url, `https://shots.uefnmcp.com/voice/${CLIP}.wav`);
    const result = await playClipToVirtualMic({ source: CLIP, device: CABLE }, {
      audio,
      hostedUrl: HOSTED,
      resolveToken: async () => { signedIn = true; return { ok: true, token: KEY }; },
      fetchImpl: async (url, init) => {
        fetched.push(url);
        assert.equal(init.redirect, 'manual');
        assert.equal(init.headers.authorization, undefined);
        assert.equal(Object.keys(init.headers).join(','), 'accept');
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name) => {
              const key = String(name).toLowerCase();
              if (key === 'content-type') return 'audio/wav';
              if (key === 'x-machine-made') return 'true';
              if (key === 'cache-control') return 'no-store';
              return null;
            },
          },
          arrayBuffer: async () => asArrayBuffer(bytes),
        };
      },
    });
    assert.equal(result.played, true);
    assert.deepEqual(fetched, [shot.url]);
    assert.equal(signedIn, false);
    assert.equal(calls.includes('play'), true);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(KEY));
    const badId = await playClipToVirtualMic({ source: 'vc_01HXYZTEST', device: CABLE }, {
      audio,
      hostedUrl: HOSTED,
      fetchImpl: async () => { throw new Error('should not download'); },
    });
    assert.equal(badId.code, 'invalid_clip_id');
    assert.equal(badId.played, false);
    assert.equal(voiceClipUrl(CLIP.toLowerCase()).code, 'invalid_clip_id');
    assert.equal(voiceClipUrl(`${CLIP}A`).code, 'invalid_clip_id');
    const playedWav = parseWav(bytes);
    assert.equal(playedWav.bitsPerSample, 16);
    assert.equal(playedWav.channels, 1);
    assert.equal(playedWav.sampleRate, 48000);
    for (const host of ['uefnmcp.com', 'shots.uefnmcp.com']) {
      const allowed = assertHostedClipUrl(`https://${host}/voice/${CLIP}.wav`, HOSTED);
      assert.equal(allowed.ok, true, host);
    }
    assert.equal(assertHostedClipUrl('https://example.test/voice/clip.wav', HOSTED).code, 'host_not_allowed');
    assert.equal(assertHostedClipUrl('https://shots.uefnmcp.com.evil.test/voice/clip.wav', HOSTED).code, 'host_not_allowed');
    assert.equal(assertHostedClipUrl('https://uefnmcp.com.evil.test/voice/clip.wav', HOSTED).code, 'host_not_allowed');
    const foreign = await playClipToVirtualMic({ source: 'https://shots.uefnmcp.com.evil.test/voice/clip.wav', device: CABLE }, {
      audio,
      hostedUrl: HOSTED,
      fetchImpl: async () => { throw new Error('should not download'); },
    });
    assert.equal(foreign.code, 'host_not_allowed');
    assert.equal(foreign.played, false);
    const missing = await playClipToVirtualMic({ source: CLIP, device: CABLE }, {
      audio,
      hostedUrl: HOSTED,
      fetchImpl: async () => ({ ok: false, status: 404, headers: { get: () => null } }),
    });
    assert.equal(missing.code, 'clip_not_found');
    assert.equal(missing.played, false);
    const redirected = [];
    const offHost = await playClipToVirtualMic({ source: `https://uefnmcp.com/voice/${CLIP}.wav`, device: CABLE }, {
      audio,
      hostedUrl: HOSTED,
      fetchImpl: async (url) => {
        redirected.push(url);
        return {
          ok: false,
          status: 302,
          headers: { get: (name) => (String(name).toLowerCase() === 'location' ? `https://shots.uefnmcp.com.evil.test/voice/${CLIP}.wav` : null) },
        };
      },
    });
    assert.equal(offHost.code, 'redirect_refused');
    assert.equal(offHost.played, false);
    assert.deepEqual(redirected, [`https://uefnmcp.com/voice/${CLIP}.wav`]);
    assert.doesNotMatch(JSON.stringify(offHost), /evil\.test|uefn_sk_/);
    const followed = [];
    const onHost = await playClipToVirtualMic({ source: shot.url, device: CABLE }, {
      audio,
      hostedUrl: HOSTED,
      fetchImpl: async (url, init) => {
        followed.push(url);
        assert.equal(init.headers.authorization, undefined);
        if (followed.length === 1) {
          return {
            ok: false,
            status: 302,
            headers: { get: (name) => (String(name).toLowerCase() === 'location' ? `https://uefnmcp.com/voice/${CLIP}.wav` : null) },
          };
        }
        return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => asArrayBuffer(bytes) };
      },
    });
    assert.equal(onHost.played, true);
    assert.deepEqual(followed, [shot.url, `https://uefnmcp.com/voice/${CLIP}.wav`]);
  });

  it('accepts a hosted base32 clip id, including I and U, and rejects 0, 1, 8, and 9', async () => {
    assert.equal(String(CLIP_ID_RE), '/^vc_[A-Z2-7]{26}$/');
    assert.match(CLIP, /I/);
    assert.match(CLIP, /U/);
    assert.equal(CLIP.slice(3).length, 26);
    const { calls, audio } = harness();
    const fetched = [];
    const bytes = wav();
    const accepted = await playClipToVirtualMic({ source: CLIP, device: CABLE }, {
      audio,
      hostedUrl: HOSTED,
      fetchImpl: async (url, init) => {
        fetched.push(url);
        assert.equal(init.headers.authorization, undefined);
        return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => asArrayBuffer(bytes) };
      },
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.played, true);
    assert.deepEqual(fetched, [`https://shots.uefnmcp.com/voice/${CLIP}.wav`]);
    assert.equal(calls.includes('play'), true);
    const letters = 'vc_ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    assert.match(letters, /I/);
    assert.match(letters, /U/);
    const letterClip = await playClipToVirtualMic({ source: letters, device: CABLE }, {
      audio,
      hostedUrl: HOSTED,
      fetchImpl: async (url) => {
        fetched.push(url);
        return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => asArrayBuffer(bytes) };
      },
    });
    assert.equal(letterClip.played, true);
    assert.equal(fetched.at(-1), `https://shots.uefnmcp.com/voice/${letters}.wav`);
    for (const digit of ['0', '1', '8', '9']) {
      const id = `vc_${'A'.repeat(25)}${digit}`;
      assert.equal(id.length, 29);
      assert.match(id, /^vc_[0-9A-Z]{26}$/);
      let downloaded = false;
      const rejected = await playClipToVirtualMic({ source: id, device: CABLE }, {
        audio,
        hostedUrl: HOSTED,
        fetchImpl: async () => { downloaded = true; throw new Error('should not download'); },
      });
      assert.equal(rejected.code, 'invalid_clip_id', id);
      assert.equal(rejected.played, false);
      assert.equal(rejected.ok, false);
      assert.equal(downloaded, false);
      assert.equal(voiceClipUrl(id).code, 'invalid_clip_id');
    }
  });

  it('keeps a wait failure, stall, or timeout from being reported as played', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'uefn-mic-wait-outcome-'));
    try {
      const path = join(dir, 'line.wav');
      await writeFile(path, wav());
      for (const code of ['playback_failed', 'playback_stalled', 'playback_timeout']) {
        const audio = {
          platform: 'win32',
          async listDevices() { return deviceList(); },
          async play() {
            const err = new Error('Playback did not finish.');
            err.result = { ok: false, played: false, code, ended_at: '2026-12-06T23:00:01.960Z' };
            throw err;
          },
        };
        const result = await playClipToVirtualMic({ source: path, device: CABLE, wait: true }, { audio, workspace: dir });
        assert.equal(result.ok, false, code);
        assert.equal(result.played, false, code);
        assert.equal(result.code, code);
        assert.equal(result.ended_at, undefined);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('returns unsupported_platform without listing or playing', async () => {
    const listed = await listAudioDevices();
    assert.equal(listed.code, 'unsupported_platform');
    assert.match(listed.error, /Windows/);
    const played = await playClipToVirtualMic({ source: 'line.wav', device: CABLE }, {
      audio: {
        platform: 'linux',
        async listDevices() { throw new Error('listed'); },
        async play() { throw new Error('played'); },
      },
    });
    assert.equal(played.code, 'unsupported_platform');
    assert.equal(played.played, false);
  });

  it('surfaces a player device_not_found without claiming the clip played', async () => {
    const { audio } = harness(async () => {
      const err = new Error('missing');
      err.result = { code: 'device_not_found', devices: { playback: ['Speakers'], capture: [] } };
      throw err;
    });
    const dir = await mkdtemp(join(tmpdir(), 'uefn-mic-race-'));
    try {
      const path = join(dir, 'line.wav');
      await writeFile(path, wav());
      const result = await playClipToVirtualMic({ source: path, device: CABLE }, { audio, workspace: dir });
      assert.equal(result.played, false);
      assert.equal(result.code, 'device_not_found');
      assert.deepEqual(result.devices.playback, ['Speakers']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('builds a script command that only runs the device script', () => {
    const play = buildDeviceScriptArgs({
      scriptPath: 'client/play-to-device.ps1',
      action: 'Play',
      device: CABLE,
      wavPath: 'C:\\clips\\line.wav',
      maxMs: 5000,
      wait: true,
    });
    assert.deepEqual(play.slice(0, 7), ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', 'client/play-to-device.ps1']);
    assert.equal(play.includes('-Command'), false);
    assert.equal(play.includes('-EncodedCommand'), false);
    assert.ok(play.includes('-Wait'));
    const list = buildDeviceScriptArgs({ scriptPath: 'client/play-to-device.ps1', action: 'List' });
    assert.equal(list.includes('-Wait'), false);
    assert.equal(list.includes(CABLE), false);
    assert.deepEqual(parseScriptResult('noise\n{"ok":true,"playback":[]}\n'), { ok: true, playback: [] });
    assert.equal(assertHostedClipUrl('https://user:pw@uefnmcp.com/voice/a.wav', HOSTED).code, 'invalid_url');
    assert.equal(assertHostedClipUrl('http://uefnmcp.com/voice/a.wav', HOSTED).code, 'https_required');
    assert.equal(assertHostedClipUrl(`https://shots.uefnmcp.com/other/${CLIP}.wav`, HOSTED).code, 'invalid_url');
    assert.equal(assertHostedClipUrl(`https://uefnmcp.com/voice/${CLIP}.mp3`, HOSTED).code, 'invalid_url');
    assert.equal(redactSecrets(`Bearer ${KEY} and ${KEY}`).includes(KEY), false);
  });

  it('does not call settings APIs from the Windows script or the client module', async () => {
    const script = await readFile(new URL('../client/play-to-device.ps1', import.meta.url), 'utf8');
    const source = await readFile(new URL('../src/virtual-mic.js', import.meta.url), 'utf8');
    assert.deepEqual(lintPs1Source(script, 'client/play-to-device.ps1'), []);
    for (const pattern of SETTINGS) {
      assert.doesNotMatch(script, pattern, pattern);
      assert.doesNotMatch(source, pattern, pattern);
    }
    assert.match(script, /AudioDevice/);
    assert.match(script, /Resolve-PlaybackWait/);
    assert.match(script, /\$outcome = Wait-Playback/);
    assert.match(script, /\$null = \$player\.add_MediaFailed\(/);
    assert.match(script, /\$null = \$player\.add_MediaEnded\(/);
    assert.match(script, /Format-PlaybackJson \$outcome/);
    assert.match(script, /PositionTicks -gt \$lastTicks/);
    assert.match(script, /playback_stalled/);
    assert.match(script, /playback_timeout/);
    assert.match(script, /playback_failed/);
    assert.doesNotMatch(script, /if \(\$Wait -and -not \$reported -and \$started\)/);
    assert.doesNotMatch(script, /console\./);
    assert.doesNotMatch(source, /console\./);
    assert.match(PLAY_CLIP_DESCRIPTION, /cannot detect a live public party voice channel/);
    const skill = await readFile(new URL('../skills/uefn-voice-lines/SKILL.md', import.meta.url), 'utf8');
    const plugin = await readFile(new URL('../plugins/uefnmcp/skills/uefn-voice-lines/SKILL.md', import.meta.url), 'utf8');
    const docs = await readFile(new URL('../docs/VOICE-MIC.md', import.meta.url), 'utf8');
    assert.equal(plugin, skill);
    assert.ok(skill.split('\n').length < 30);
    assert.match(skill, /docs\/VOICE-MIC\.md/);
    assert.match(docs, /cannot detect a live public party voice channel/);
    const claude = await readFile(new URL('../CLAUDE.md', import.meta.url), 'utf8');
    const agents = await readFile(new URL('../AGENTS.md', import.meta.url), 'utf8');
    const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
    const clipSource = await readFile(new URL('../src/voice-clip.js', import.meta.url), 'utf8');
    for (const text of [skill, docs, script, source, claude, agents, readme, clipSource]) {
      assert.doesNotMatch(text, /get_voice_clip/);
    }
    for (const text of [skill, docs, script, source, clipSource]) assert.doesNotMatch(text, BANNED);
  });

  it('registers both tools on playtest and keeps check_clip stdio-only', async () => {
    const playtest = TOOLSETS.find((entry) => entry.id === 'playtest');
    const clip = playtest.tools.indexOf('check_clip');
    assert.equal(playtest.tools[clip + 1], 'list_audio_devices');
    assert.equal(playtest.tools[clip + 2], 'play_clip_to_virtual_mic');
    assert.ok(playtest.hosted_skills.includes('uefn-voice-lines'));
    assert.ok(playtest.hosted_skills.includes('uefn-audio-routing'));
    const server = createUeFnMcpServer({ nativeDiscovery: false });
    assert.ok(server._registeredTools.list_audio_devices);
    assert.ok(server._registeredTools.play_clip_to_virtual_mic);
    const enabled = enableToolsetOnServer(server, 'playtest');
    assert.equal(enabled.ok, true);
    assert.deepEqual(enabled.missing, ['link_editor_frame', 'record_playtest_clip', 'share_playtest_clip', 'check_clip', 'check_virtual_mic_loopback', 'install_virtual_audio_cable', 'install_recorder', 'start_recording', 'stop_recording', 'recording_status']);
    assert.ok(enabled.newly_enabled.includes('list_audio_devices'));
    assert.ok(enabled.newly_enabled.includes('play_clip_to_virtual_mic'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'virtual-mic-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const listed = await client.callTool({ name: 'play_clip_to_virtual_mic', arguments: { source: CLIP, device: CABLE } });
      const body = JSON.parse(listed.content[0].text);
      assert.equal(body.code, 'unsupported_platform');
      assert.equal(body.played, false);
      assert.equal(listed.isError, true);
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      const described = (await client.listTools()).tools.find((tool) => tool.name === 'play_clip_to_virtual_mic');
      assert.ok(names.includes('list_audio_devices'));
      assert.match(described.description, /cannot detect a live public party voice channel/);
      assert.match(described.description, /no default/);
    } finally {
      await client.close();
    }
  });
});

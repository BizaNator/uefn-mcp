import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'child_process';
import { mkdirSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { mkdtempSync } from 'fs';
import { fileURLToPath } from 'url';
import { optimizeAudio, analyzeAudio, measureAudioLoudness, audioToMidi } from '../src/audio-convert.js';
import { TOOLSETS, CORE_TOOLS } from '../src/toolsets.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const py = process.platform === 'win32' ? 'python' : 'python3';

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function writeTone(path, { subtype = 'PCM_16', stereo = true, rate = 44100, seconds = 1, freq = 440, amplitude = 0.6 } = {}) {
  const code = `
import json, sys
import numpy as np, soundfile as sf
path, subtype, stereo, rate, seconds, freq, amp = sys.argv[1:]
rate = int(rate)
seconds = float(seconds)
freq = float(freq)
amp = float(amp)
n = int(rate * seconds)
t = np.linspace(0, seconds, n, endpoint=False)
tone = (amp * np.sin(2 * np.pi * freq * t)).astype(np.float32)
data = np.column_stack([tone, tone * 0.5]) if stereo == '1' else tone
sf.write(path, data, rate, subtype=subtype)
info = sf.info(path)
print(json.dumps({"channels": info.channels, "sample_rate": info.samplerate, "subtype": info.subtype, "bytes": info.frames}))
`;
  const r = spawnSync(py, [
    '-c', code, path, subtype, stereo ? '1' : '0', String(rate), String(seconds), String(freq), String(amplitude),
  ], { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(r.stderr || r.stdout);
  }
  return JSON.parse(r.stdout);
}

function readWav(path) {
  const code = `
import json, sys, soundfile as sf
info = sf.info(sys.argv[1])
print(json.dumps({"channels": info.channels, "sample_rate": info.samplerate, "subtype": info.subtype}))
`;
  const r = spawnSync(py, ['-c', code, path], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}

function readMidi(path) {
  const code = `
import json, sys, mido
mid = mido.MidiFile(sys.argv[1])
ons = [m for t in mid.tracks for m in t if m.type == 'note_on' and m.velocity > 0]
print(json.dumps({"type": mid.type, "notes": [m.note for m in ons], "channels": [m.channel for m in ons]}))
`;
  const r = spawnSync(py, ['-c', code, path], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}

describe('audio convert tools', () => {
  it('registers optimize_audio and audio_to_midi on the audio toolset', () => {
    assert.match(read('src/server.js'), /server\.tool\(\s*'optimize_audio'/);
    assert.match(read('src/server.js'), /server\.tool\(\s*'measure_audio_loudness'/);
    assert.match(read('src/server.js'), /server\.tool\(\s*'audio_to_midi'/);
    assert.match(read('scripts/smoke.js'), /'optimize_audio'/);
    assert.match(read('scripts/smoke.js'), /'measure_audio_loudness'/);
    assert.match(read('scripts/smoke.js'), /'audio_to_midi'/);
    const audio = TOOLSETS.find((t) => t.id === 'audio');
    assert.ok(audio);
    assert.deepEqual(audio.tools, ['optimize_audio', 'analyze_audio', 'measure_audio_loudness', 'audio_to_midi']);
    assert.match(read('src/server.js'), /server\.tool\(\s*'analyze_audio'/);
    assert.match(read('scripts/smoke.js'), /'analyze_audio'/);
    assert.ok(audio.hosted_skills.includes('uefn-audio-optimize'));
    assert.ok(audio.hosted_skills.includes('uefn-audio-midi'));
    assert.ok(!CORE_TOOLS.includes('optimize_audio'));
    assert.ok(!CORE_TOOLS.includes('measure_audio_loudness'));
    assert.ok(!CORE_TOOLS.includes('audio_to_midi'));
    assert.match(read('skills/uefn-audio/uefn-audio-optimize/SKILL.md'), /measure_audio_loudness/);
    assert.match(read('skills/uefn-audio/uefn-audio-optimize/SKILL.md'), /-23 LUFS/);
    assert.doesNotMatch(read('client/audio_convert.py'), /I=-21|-21 LUFS|target_lufs['"]?\s*[:=]\s*-21/);
    for (const id of ['uefn-audio-optimize', 'uefn-audio-midi']) {
      assert.match(read(`skills/uefn-audio/${id}/SKILL.md`), new RegExp(`^name: ${id}$`, 'm'));
      assert.match(read(`skills/uefn-audio/${id}/SKILL.md`), new RegExp(`get_skill\\('${id}'\\)`));
    }
    execFileSync(py, ['-m', 'py_compile', join(ROOT, 'client/audio_convert.py')], { stdio: 'pipe' });
  });

  it('turns a stereo tone into mono at a lower rate and a float into 16-bit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-audio-'));
    const stereo = join(dir, 'stereo.wav');
    const wide = join(dir, 'wide.wav');
    writeTone(stereo, { subtype: 'PCM_16', stereo: true, rate: 44100 });
    writeTone(wide, { subtype: 'FLOAT', stereo: true, rate: 48000 });

    const optimized = await optimizeAudio({
      inputPath: stereo,
      outputPath: join(dir, 'stereo.optimized.wav'),
    });
    assert.equal(optimized.ok, true);
    assert.equal(optimized.unchanged, false);
    assert.ok(optimized.saved_bytes > 0);
    assert.ok(optimized.applied.includes('mono'));
    assert.ok(optimized.applied.includes('sample_rate'));
    const wav = readWav(optimized.output);
    assert.equal(wav.channels, 1);
    assert.ok(wav.sample_rate < 44100);
    assert.equal(wav.subtype, 'PCM_16');

    const narrowed = await optimizeAudio({
      inputPath: wide,
      outputPath: join(dir, 'wide.optimized.wav'),
    });
    assert.equal(narrowed.ok, true);
    assert.ok(narrowed.saved_bytes > 0);
    assert.ok(narrowed.applied.includes('bit_depth'));
    const wideOut = readWav(narrowed.output);
    assert.equal(wideOut.channels, 1);
    assert.equal(wideOut.sample_rate, 24000);
    assert.equal(wideOut.subtype, 'PCM_16');
  });

  it('lowers bit depth only when the file shrinks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-audio-depth-'));
    const src = join(dir, 'mono.wav');
    writeTone(src, { subtype: 'PCM_16', stereo: false, rate: 22050, seconds: 0.5 });
    const eight = await optimizeAudio({
      inputPath: src,
      outputPath: join(dir, 'mono8.wav'),
      bitDepth: 8,
    });
    assert.equal(eight.ok, true);
    assert.ok(eight.applied.includes('bit_depth'));
    assert.ok(eight.saved_bytes > 0);
    assert.equal(readWav(eight.output).subtype, 'PCM_U8');

    const wider = await optimizeAudio({
      inputPath: src,
      outputPath: join(dir, 'mono24.wav'),
      bitDepth: 24,
    });
    assert.equal(wider.ok, true);
    assert.equal(wider.unchanged, true);
    assert.ok(wider.skipped.includes('bit_depth_not_lower'));
    assert.equal(wider.output, null);
  });

  it('writes a MIDI file with the A4 tone on channel 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-audio-midi-'));
    const src = join(dir, 'a4.wav');
    writeTone(src, { subtype: 'PCM_16', stereo: true, rate: 44100, seconds: 1, freq: 440 });
    const midi = await audioToMidi({
      inputPath: src,
      outputPath: join(dir, 'a4.mid'),
    });
    assert.equal(midi.ok, true);
    assert.ok(midi.note_count >= 1);
    assert.ok(midi.note_numbers.includes(69));
    assert.equal(midi.midi_channel, 1);
    assert.equal(midi.midi_type, 0);
    const parsed = readMidi(midi.output);
    assert.equal(parsed.type, 0);
    assert.ok(parsed.notes.length >= 1);
    assert.ok(parsed.notes.includes(69));
    assert.ok(parsed.channels.every((channel) => channel === 0));
  });

  it('measures input_i and true peak of a generated tone against -23 LUFS', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-audio-lufs-'));
    const loud = join(dir, 'half.wav');
    const anchored = join(dir, 'anchor.wav');
    writeTone(loud, { subtype: 'PCM_16', stereo: false, rate: 44100, seconds: 2, freq: 1000, amplitude: 0.5 });
    // 0.5 amplitude is about -6 dBTP. A second tone is scaled toward the -23 LUFS anchor.
    writeTone(anchored, { subtype: 'PCM_16', stereo: false, rate: 44100, seconds: 2, freq: 1000, amplitude: 0.1 });

    const measured = await measureAudioLoudness({ inputPath: loud });
    assert.equal(measured.ok, true);
    assert.equal(measured.rewritten, false);
    assert.equal(typeof measured.input_i, 'number');
    assert.equal(typeof measured.input_tp, 'number');
    assert.ok(Math.abs(measured.input_tp - (-6.02)) < 1.5, `true peak ${measured.input_tp}`);
    assert.equal(measured.broadcast_anchor_lufs, -23);
    assert.equal(measured.near_window_lu, 1);
    assert.equal(measured.near_broadcast_anchor, Math.abs(measured.input_i - (-23)) <= 1);
    assert.equal(measured.output_i, undefined);
    assert.doesNotMatch(JSON.stringify(measured), /-21/);

    const near = await measureAudioLoudness({ inputPath: anchored });
    assert.equal(near.ok, true);
    assert.equal(typeof near.input_i, 'number');
    assert.ok(Math.abs(near.input_i - (-23)) <= 1, `input_i ${near.input_i} is not near -23`);
    assert.equal(near.near_broadcast_anchor, true);
    assert.doesNotMatch(JSON.stringify(near), /-21/);
  });

  it('refuses to write converted audio under Content/Verse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-audio-verse-'));
    const src = join(dir, 'tone.wav');
    writeTone(src, { seconds: 0.25 });
    const verse = join(dir, 'Content', 'Verse');
    mkdirSync(verse, { recursive: true });
    const refused = await optimizeAudio({
      inputPath: src,
      outputPath: join(verse, 'tone.wav'),
    });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /Content\/Verse/);
  });
});

describe('audio convert tools: analyze_audio and the trim / loop fixes', () => {
  function writeLoop(path) {
    const code = `
import sys, numpy as np, soundfile as sf
sr = 48000
rng = np.random.default_rng(1)
pat = np.concatenate([0.3 * rng.standard_normal(sr), 0.4 * np.sin(2 * np.pi * 330 * np.arange(sr * 2) / sr), 0.2 * np.sin(2 * np.pi * 880 * np.arange(sr) / sr)])
x = np.concatenate([np.zeros(int(sr * 1.5)), np.tile(pat, 5), np.zeros(sr * 2)]).astype(np.float32)
sf.write(sys.argv[1], np.column_stack([x, x]), sr, subtype='PCM_24')
`;
    const r = spawnSync(py, ['-c', code, path], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  }

  it('finds edge silence, a 4 s loop and fake stereo, and the apply arguments shrink it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-analyze-'));
    const src = join(dir, 'bed.wav');
    writeLoop(src);
    const a = await analyzeAudio({ inputPath: src });
    assert.equal(a.ok, true);
    assert.equal(a.silence.leading_s, 1.5);
    assert.equal(a.silence.trailing_s, 2);
    assert.equal(a.stereo.mono_safe, true);
    assert.equal(a.loop.found, true);
    assert.equal(a.loop.period_s, 4);
    assert.deepEqual(a.recommendations.map((r) => r.id), ['trim_silence', 'loop', 'mono', 'bit_depth']);
    assert.ok(a.cooked_pcm_bytes_after < a.cooked_pcm_bytes_now / 10);
    assert.deepEqual(a.apply, { mono: true, sampleRate: 48000, trimSilence: true, loopSeconds: 4, bitDepth: 16 });
    const out = join(dir, 'bed.loop.wav');
    const o = await optimizeAudio({ inputPath: src, outputPath: out, ...a.apply });
    assert.equal(o.ok, true);
    assert.deepEqual(o.applied, ['trim_silence', 'loop', 'mono', 'bit_depth']);
    assert.equal(o.loop.length_s, 4);
    assert.deepEqual(readWav(out), { channels: 1, sample_rate: 48000, subtype: 'PCM_16' });
  });

  it('real stereo noise gets no recommendations; a bad purpose is refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-analyze-'));
    const src = join(dir, 'tone.wav');
    writeTone(src, { stereo: true, seconds: 1 });
    const a = await analyzeAudio({ inputPath: src, purpose: 'voice' });
    assert.equal(a.ok, true);
    assert.ok(a.recommendations.some((r) => r.id === 'mono'));
    await assert.rejects(analyzeAudio({ inputPath: src, purpose: 'podcast' }), /purpose/);
  });
});

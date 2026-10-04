import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'child_process';
import { mkdirSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { mkdtempSync } from 'fs';
import { fileURLToPath } from 'url';
import { optimizeAudio, audioToMidi } from '../src/audio-convert.js';
import { TOOLSETS, CORE_TOOLS } from '../src/toolsets.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const py = process.platform === 'win32' ? 'python' : 'python3';

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function writeTone(path, { subtype = 'PCM_16', stereo = true, rate = 44100, seconds = 1, freq = 440 } = {}) {
  const code = `
import json, sys
import numpy as np, soundfile as sf
path, subtype, stereo, rate, seconds, freq = sys.argv[1:]
rate = int(rate)
seconds = float(seconds)
freq = float(freq)
n = int(rate * seconds)
t = np.linspace(0, seconds, n, endpoint=False)
tone = (0.6 * np.sin(2 * np.pi * freq * t)).astype(np.float32)
data = np.column_stack([tone, tone * 0.5]) if stereo == '1' else tone
sf.write(path, data, rate, subtype=subtype)
info = sf.info(path)
print(json.dumps({"channels": info.channels, "sample_rate": info.samplerate, "subtype": info.subtype, "bytes": info.frames}))
`;
  const r = spawnSync(py, [
    '-c', code, path, subtype, stereo ? '1' : '0', String(rate), String(seconds), String(freq),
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
    assert.match(read('src/server.js'), /server\.tool\(\s*'audio_to_midi'/);
    assert.match(read('scripts/smoke.js'), /'optimize_audio'/);
    assert.match(read('scripts/smoke.js'), /'audio_to_midi'/);
    const audio = TOOLSETS.find((t) => t.id === 'audio');
    assert.ok(audio);
    assert.deepEqual(audio.tools, ['optimize_audio', 'audio_to_midi']);
    assert.ok(audio.hosted_skills.includes('uefn-audio-optimize'));
    assert.ok(audio.hosted_skills.includes('uefn-audio-midi'));
    assert.ok(!CORE_TOOLS.includes('optimize_audio'));
    assert.ok(!CORE_TOOLS.includes('audio_to_midi'));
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

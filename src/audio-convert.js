// CLIENT optimize_audio / analyze_audio / measure_audio_loudness / audio_to_midi.
// Spawns client/audio_convert.py on the machine Python (soundfile, soxr, mido).
// Not the in-editor Unreal interpreter: those wheels are not part of UEFN's Python.

import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const HERE = dirname(fileURLToPath(import.meta.url));
const PY = join(HERE, '..', 'client', 'audio_convert.py');

function pythonExe() {
  return process.env.UEFN_AUDIO_PYTHON
    || process.env.UEFN_DIGEST_PYTHON
    || process.env.UEFN_CU_PYTHON
    || process.env.ICON_PYTHON
    || (process.platform === 'win32' ? 'python' : 'python3');
}

export function runAudioConvert(cmd, opts = {}) {
  const exe = pythonExe();
  const timeoutMs = opts.timeoutMs || 120_000;
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [PY, ...cmd], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`audio-convert timed out after ${timeoutMs}ms (${cmd[0]})`));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(
        `Cannot run audio-convert via ${exe}: ${err.message}. `
        + 'Set UEFN_AUDIO_PYTHON to a Python 3 interpreter and pip install -r client/requirements-audio.txt.'
      ));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const text = stdout.trim();
      if (text) {
        try {
          resolve(JSON.parse(text));
          return;
        } catch {
          // fall through
        }
      }
      if (code !== 0) {
        reject(new Error(`audio-convert exited ${code}: ${(stderr || stdout).trim()}`));
        return;
      }
      reject(new Error(`audio-convert returned non-JSON: ${stdout.slice(0, 400)}`));
    });
  });
}

export function optimizeAudio(args = {}, opts = {}) {
  if (!args.inputPath) {
    return Promise.reject(new Error('inputPath is required'));
  }
  const cmd = ['optimize', '--input', args.inputPath];
  if (args.outputPath) cmd.push('--output', args.outputPath);
  if (args.sampleRate != null) cmd.push('--sample-rate', String(args.sampleRate));
  if (args.bitDepth != null) cmd.push('--bit-depth', String(args.bitDepth));
  if (args.mono === false) cmd.push('--keep-stereo');
  if (args.trimSilence) cmd.push('--trim-silence');
  if (args.loopSeconds != null) cmd.push('--loop-seconds', String(args.loopSeconds));
  if (args.loopStart != null) cmd.push('--loop-start', String(args.loopStart));
  return runAudioConvert(cmd, opts);
}

export const AUDIO_PURPOSES = ['auto', 'music', 'ambience', 'voice', 'sfx'];

export function analyzeAudio(args = {}, opts = {}) {
  if (!args.inputPath) {
    return Promise.reject(new Error('inputPath is required'));
  }
  const cmd = ['analyze', '--input', args.inputPath];
  if (args.purpose) {
    if (!AUDIO_PURPOSES.includes(args.purpose)) return Promise.reject(new Error(`purpose must be one of ${AUDIO_PURPOSES.join(', ')}`));
    cmd.push('--purpose', args.purpose);
  }
  return runAudioConvert(cmd, opts);
}

export function measureAudioLoudness(args = {}, opts = {}) {
  if (!args.inputPath) {
    return Promise.reject(new Error('inputPath is required'));
  }
  return runAudioConvert(['loudness', '--input', args.inputPath], opts);
}

export function audioToMidi(args = {}, opts = {}) {
  if (!args.inputPath) {
    return Promise.reject(new Error('inputPath is required'));
  }
  const cmd = ['midi', '--input', args.inputPath];
  if (args.outputPath) cmd.push('--output', args.outputPath);
  if (args.bpm != null) cmd.push('--bpm', String(args.bpm));
  return runAudioConvert(cmd, opts);
}

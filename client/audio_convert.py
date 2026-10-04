#!/usr/bin/env python3
"""CLIENT file conversion and loudness measurement for UEFN audio import.

optimize: stereo to mono, lower sample rate, lower bit depth when the file shrinks.
loudness: integrated LUFS (input_i) and true peak via ffmpeg loudnorm. No rewrite.
midi: dominant-pitch transcription to a Type 0 MIDI file on channel 1.

Prints one JSON object on stdout. Dependencies live in
client/requirements-audio.txt (soundfile, soxr, mido, numpy). This is the
machine Python, not the in-editor Unreal interpreter.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from importlib.metadata import version as pkg_version
from pathlib import Path

# Highest standard rate at or under half the source. 44100 -> 22050, 48000 -> 24000.
_STANDARD_RATES = (8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000)
_WIDTH = {
    'PCM_U8': 8,
    'PCM_16': 16,
    'PCM_24': 24,
    'PCM_32': 32,
    'FLOAT': 32,
    'DOUBLE': 64,
}
_SUBTYPE_FOR_DEPTH = {8: 'PCM_U8', 16: 'PCM_16', 24: 'PCM_24'}
# EBU R128 broadcast anchor. ebu-norm's default normalize target is this same
# level; this client only measures and compares. It does not rewrite the file.
_BROADCAST_ANCHOR_LUFS = -23.0
_NEAR_ANCHOR_LU = 1.0
_UEFN_NOTE = (
    'UEFN accepts .wav .aif .flac .ogg and converts imports to 16-bit PCM before cook. '
    'Channel count and sample rate are what shrink the cooked asset. '
    'Import the file under Content (example mount /ExampleProject), not under Content/Verse.'
)


def emit(payload, code=0):
    json.dump(payload, sys.stdout)
    sys.stdout.write('\n')
    raise SystemExit(code)


def fail(error, **extra):
    emit({'ok': False, 'error': error, **extra}, 1)


def require(names):
    missing = []
    mods = {}
    for name in names:
        try:
            mods[name] = __import__(name)
        except ImportError:
            missing.append(name)
    if missing:
        fail(
            'missing python packages: ' + ', '.join(missing),
            install='pip install -r client/requirements-audio.txt',
        )
    return mods


def library_version(dist):
    try:
        return pkg_version(dist)
    except Exception:
        return 'unknown'


def verse_dump(path):
    parts = [p.lower() for p in Path(path).parts]
    for i, part in enumerate(parts[:-1]):
        if part == 'content' and i + 1 < len(parts) - 1 and parts[i + 1] == 'verse':
            return True
    return False


def default_target_rate(sample_rate):
    if sample_rate <= 24000:
        return None
    half = sample_rate / 2.0
    choices = [rate for rate in _STANDARD_RATES if rate <= half + 1e-6]
    return choices[-1] if choices else None


def choose_subtype(source_subtype, bit_depth):
    """Return (subtype, applied_name or None, skip_reason or None)."""
    source_width = _WIDTH.get(source_subtype)
    if bit_depth is None:
        if source_width is not None and source_width <= 16 and source_subtype in ('PCM_16', 'PCM_U8'):
            return source_subtype, None, None
        return 'PCM_16', 'bit_depth', None
    if bit_depth not in _SUBTYPE_FOR_DEPTH:
        fail('bit_depth must be 8, 16, or 24')
    target = _SUBTYPE_FOR_DEPTH[bit_depth]
    target_width = _WIDTH[target]
    if source_width is not None and target_width > source_width:
        return source_subtype if source_subtype in _SUBTYPE_FOR_DEPTH.values() else 'PCM_16', None, 'bit_depth_not_lower'
    if source_subtype == target:
        return target, None, None
    return target, 'bit_depth', None


def optimize(input_path, output_path=None, sample_rate=None, bit_depth=None, mono=True):
    mods = require(('numpy', 'soundfile', 'soxr'))
    np = mods['numpy']
    sf = mods['soundfile']
    soxr = mods['soxr']
    src = Path(input_path)
    if not src.is_file():
        fail('input not found: ' + str(src))
    dest = Path(output_path) if output_path else src.with_name(src.stem + '.optimized.wav')
    if dest.resolve() == src.resolve():
        fail('output must be a different file than the input')
    if verse_dump(dest):
        fail('refusing to write under Content/Verse; that folder is Verse source')
    if not dest.parent.is_dir():
        fail('output directory does not exist: ' + str(dest.parent))

    info = sf.info(str(src))
    data, sr = sf.read(str(src), always_2d=True, dtype='float32')
    before = {
        'channels': int(info.channels),
        'sample_rate': int(info.samplerate),
        'subtype': info.subtype,
        'format': info.format,
    }
    applied = []
    skipped = []

    if mono and data.shape[1] > 1:
        data = data.mean(axis=1, keepdims=True)
        applied.append('mono')
    elif not mono:
        skipped.append('mono')

    target_sr = int(sample_rate) if sample_rate else default_target_rate(sr)
    if sample_rate and int(sample_rate) >= sr:
        target_sr = None
        skipped.append('sample_rate_not_lower')
    if target_sr and target_sr < sr:
        data = soxr.resample(data, sr, int(target_sr))
        if data.ndim == 1:
            data = data.reshape(-1, 1)
        sr = int(target_sr)
        applied.append('sample_rate')
    elif sample_rate is None and default_target_rate(before['sample_rate']) is None:
        skipped.append('sample_rate_already_low')

    subtype, depth_name, depth_skip = choose_subtype(info.subtype, bit_depth)
    if depth_skip:
        skipped.append(depth_skip)
    # A narrower PCM write that does not shrink is dropped after the size check
    # when it is the only change. Channel and rate changes stay, because those
    # are the cooked-size levers even when a compressed source is smaller on disk.
    depth_requested = depth_name == 'bit_depth'

    data = np.clip(data, -1.0, 1.0)
    with tempfile.NamedTemporaryFile(prefix='.uefn-audio-', suffix='.wav', dir=dest.parent, delete=False) as handle:
        tmp = Path(handle.name)
    try:
        sf.write(str(tmp), data, sr, subtype=subtype, format='WAV')
        bytes_in = src.stat().st_size
        bytes_out = tmp.stat().st_size
        if depth_requested and bytes_out >= bytes_in and 'mono' not in applied and 'sample_rate' not in applied:
            tmp.unlink(missing_ok=True)
            skipped.append('bit_depth_did_not_shrink')
            emit({
                'ok': True,
                'action': 'optimize',
                'unchanged': True,
                'input': str(src),
                'output': None,
                'bytes_in': bytes_in,
                'bytes_out': bytes_in,
                'saved_bytes': 0,
                'before': before,
                'after': before,
                'applied': [],
                'skipped': skipped,
                'libraries': {
                    'soundfile': library_version('soundfile'),
                    'soxr': library_version('soxr'),
                    'numpy': library_version('numpy'),
                },
                'uefn_note': _UEFN_NOTE,
            })
        if depth_requested:
            applied.append('bit_depth')
        if not applied:
            tmp.unlink(missing_ok=True)
            emit({
                'ok': True,
                'action': 'optimize',
                'unchanged': True,
                'input': str(src),
                'output': None,
                'bytes_in': bytes_in,
                'bytes_out': bytes_in,
                'saved_bytes': 0,
                'before': before,
                'after': before,
                'applied': [],
                'skipped': skipped,
                'libraries': {
                    'soundfile': library_version('soundfile'),
                    'soxr': library_version('soxr'),
                    'numpy': library_version('numpy'),
                },
                'uefn_note': _UEFN_NOTE,
            })
        tmp.replace(dest)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise

    out_info = sf.info(str(dest))
    saved = bytes_in - bytes_out
    emit({
        'ok': True,
        'action': 'optimize',
        'unchanged': False,
        'input': str(src),
        'output': str(dest),
        'bytes_in': bytes_in,
        'bytes_out': bytes_out,
        'saved_bytes': saved,
        'shrinks_source_file': saved > 0,
        'before': before,
        'after': {
            'channels': int(out_info.channels),
            'sample_rate': int(out_info.samplerate),
            'subtype': out_info.subtype,
            'format': out_info.format,
        },
        'applied': applied,
        'skipped': skipped,
        'libraries': {
            'soundfile': library_version('soundfile'),
            'soxr': library_version('soxr'),
            'numpy': library_version('numpy'),
        },
        'uefn_note': _UEFN_NOTE,
        'content_mount_example': '/ExampleProject',
    })


def dominant_midi(frame, sample_rate, np):
    window = frame * np.hanning(len(frame))
    spec = np.fft.rfft(window)
    mag = np.abs(spec)
    freqs = np.fft.rfftfreq(len(frame), 1.0 / sample_rate)
    band = (freqs >= 50.0) & (freqs <= 4000.0)
    if not np.any(band):
        return None
    masked = mag.copy()
    masked[~band] = 0.0
    index = int(np.argmax(masked))
    if masked[index] <= 0.0:
        return None
    freq = float(freqs[index])
    if 0 < index < len(mag) - 1:
        left, center, right = float(mag[index - 1]), float(mag[index]), float(mag[index + 1])
        denom = left - 2.0 * center + right
        if denom != 0.0:
            delta = 0.5 * (left - right) / denom
            delta = max(-1.0, min(1.0, delta))
            freq += delta * float(freqs[1] - freqs[0])
    if freq <= 0.0:
        return None
    note = int(np.round(69.0 + 12.0 * np.log2(freq / 440.0)))
    return max(0, min(127, note))


def transcribe(data, sample_rate, np):
    if data.ndim == 2:
        data = data.mean(axis=1)
    data = np.asarray(data, dtype=np.float64)
    frame = 4096
    hop = 1024
    if len(data) < frame:
        data = np.pad(data, (0, frame - len(data)))
    events = []
    current = None
    for start in range(0, len(data) - frame + 1, hop):
        chunk = data[start:start + frame]
        rms = float(np.sqrt(np.mean(chunk ** 2)))
        note = dominant_midi(chunk, sample_rate, np) if rms >= 0.02 else None
        if note is None:
            if current is not None:
                events.append(current)
                current = None
            continue
        if current is not None and current[2] == note:
            current = (current[0], start + frame, note)
        else:
            if current is not None:
                events.append(current)
            current = (start, start + frame, note)
    if current is not None:
        events.append(current)
    minimum = int(0.04 * sample_rate)
    return [item for item in events if item[1] - item[0] >= minimum]


def audio_to_midi(input_path, output_path=None, bpm=120):
    mods = require(('numpy', 'soundfile', 'mido'))
    np = mods['numpy']
    sf = mods['soundfile']
    mido = mods['mido']
    src = Path(input_path)
    if not src.is_file():
        fail('input not found: ' + str(src))
    dest = Path(output_path) if output_path else src.with_suffix('.mid')
    if dest.resolve() == src.resolve():
        fail('output must be a different file than the input')
    if verse_dump(dest):
        fail('refusing to write under Content/Verse; that folder is Verse source')
    if not dest.parent.is_dir():
        fail('output directory does not exist: ' + str(dest.parent))
    try:
        bpm = int(bpm)
    except (TypeError, ValueError):
        fail('bpm must be an integer')
    if bpm < 20 or bpm > 300:
        fail('bpm must be between 20 and 300')

    data, sr = sf.read(str(src), always_2d=False, dtype='float32')
    notes = transcribe(data, sr, np)
    if not notes:
        fail('no pitched notes detected', input=str(src))

    ppq = 480

    def ticks(sample):
        seconds = sample / float(sr)
        return int(round(seconds * (bpm / 60.0) * ppq))

    timed = []
    for start, end, note in notes:
        on = ticks(start)
        off = max(ticks(end), on + 1)
        timed.append((on, 1, note))
        timed.append((off, 0, note))
    timed.sort()

    mid = mido.MidiFile(type=0, ticks_per_beat=ppq)
    track = mido.MidiTrack()
    mid.tracks.append(track)
    track.append(mido.MetaMessage('set_tempo', tempo=mido.bpm2tempo(bpm), time=0))
    last = 0
    for tick, kind, note in timed:
        delta = max(0, tick - last)
        last = tick
        if kind == 1:
            track.append(mido.Message('note_on', channel=0, note=note, velocity=96, time=delta))
        else:
            track.append(mido.Message('note_off', channel=0, note=note, velocity=0, time=delta))
    track.append(mido.MetaMessage('end_of_track', time=0))
    mid.save(str(dest))
    numbers = [note for _, _, note in notes]
    emit({
        'ok': True,
        'action': 'midi',
        'input': str(src),
        'output': str(dest),
        'note_count': len(notes),
        'note_numbers': numbers,
        'midi_channel': 1,
        'midi_type': 0,
        'bpm': bpm,
        'transcription': 'dominant pitch, one note at a time',
        'libraries': {
            'soundfile': library_version('soundfile'),
            'mido': library_version('mido'),
            'numpy': library_version('numpy'),
        },
        'uefn_note': (
            'Import the .mid as a MIDI asset for Song Sync, a Patchwork player, or a drum device. '
            'Notes are on MIDI channel 1. Example mount /ExampleProject.'
        ),
        'content_mount_example': '/ExampleProject',
    })


def parse_loudnorm_number(raw):
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    if value != value or value == float('inf') or value == float('-inf'):
        return None
    return value


def measure_loudness(input_path):
    src = Path(input_path)
    if not src.is_file():
        fail('input not found: ' + str(src))
    ffmpeg = os_ffmpeg()
    # Measurement pass only. loudnorm's print_format=json reports input_i
    # (integrated LUFS) and input_tp (true peak, dBTP). The filter's own
    # default target is left untouched and its output_* fields are not returned.
    cmd = [
        ffmpeg, '-hide_banner', '-nostats',
        '-i', str(src),
        '-af', 'loudnorm=print_format=json',
        '-f', 'null', '-',
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    except subprocess.TimeoutExpired:
        fail('ffmpeg loudnorm timed out')
    if proc.returncode != 0:
        fail('ffmpeg loudnorm failed', detail=(proc.stderr or proc.stdout or '')[-800:])
    stats = parse_loudnorm_json(proc.stderr)
    input_i = parse_loudnorm_number(stats.get('input_i'))
    input_tp = parse_loudnorm_number(stats.get('input_tp'))
    if input_i is None:
        delta = None
        near = False
    else:
        delta = round(input_i - _BROADCAST_ANCHOR_LUFS, 2)
        near = abs(input_i - _BROADCAST_ANCHOR_LUFS) <= _NEAR_ANCHOR_LU
    emit({
        'ok': True,
        'action': 'loudness',
        'input': str(src),
        'input_i': input_i,
        'input_tp': input_tp,
        'input_lra': parse_loudnorm_number(stats.get('input_lra')),
        'input_thresh': parse_loudnorm_number(stats.get('input_thresh')),
        'units': {'input_i': 'LUFS', 'input_tp': 'dBTP'},
        'broadcast_anchor_lufs': _BROADCAST_ANCHOR_LUFS,
        'delta_from_anchor_lu': delta,
        'near_window_lu': _NEAR_ANCHOR_LU,
        'near_broadcast_anchor': near,
        'rewritten': False,
        'reference': (
            'ffmpeg loudnorm print_format=json. '
            'chmaha/ebu-norm-tools ebu-scan shells out to ffmpeg ebur128 for the same kind of measurement.'
        ),
        'anchor_note': (
            'EBU R128 broadcast anchor is -23 LUFS. '
            'near_broadcast_anchor is true when measured input_i is within 1 LU of that anchor.'
        ),
    })


def os_ffmpeg():
    exe = (os.environ.get('UEFN_FFMPEG') or '').strip() or shutil.which('ffmpeg')
    if not exe:
        fail(
            'ffmpeg not found',
            install='Install ffmpeg and put it on PATH, or set UEFN_FFMPEG. ebu-scan uses the same ffmpeg loudness filters.',
        )
    return exe


def parse_loudnorm_json(stderr):
    start = (stderr or '').rfind('{')
    end = (stderr or '').rfind('}')
    if start < 0 or end < start:
        fail('ffmpeg loudnorm did not return JSON', detail=(stderr or '')[-800:])
    try:
        data = json.loads(stderr[start:end + 1])
    except json.JSONDecodeError:
        fail('ffmpeg loudnorm JSON did not parse', detail=(stderr or '')[-800:])
    if 'input_i' not in data:
        fail('ffmpeg loudnorm JSON has no input_i', detail=json.dumps(data)[:800])
    return data


def main(argv):
    parser = argparse.ArgumentParser(description='Convert audio for UEFN import')
    sub = parser.add_subparsers(dest='command', required=True)

    opt = sub.add_parser('optimize')
    opt.add_argument('--input', required=True)
    opt.add_argument('--output')
    opt.add_argument('--sample-rate', type=int)
    opt.add_argument('--bit-depth', type=int)
    opt.add_argument('--keep-stereo', action='store_true')

    midi = sub.add_parser('midi')
    midi.add_argument('--input', required=True)
    midi.add_argument('--output')
    midi.add_argument('--bpm', type=int, default=120)

    loud = sub.add_parser('loudness')
    loud.add_argument('--input', required=True)

    args = parser.parse_args(argv)
    try:
        if args.command == 'optimize':
            optimize(
                args.input,
                args.output,
                sample_rate=args.sample_rate,
                bit_depth=args.bit_depth,
                mono=not args.keep_stereo,
            )
        elif args.command == 'loudness':
            measure_loudness(args.input)
        else:
            audio_to_midi(args.input, args.output, bpm=args.bpm)
    except SystemExit:
        raise
    except Exception as exc:
        fail(str(exc))


if __name__ == '__main__':
    main(sys.argv[1:])

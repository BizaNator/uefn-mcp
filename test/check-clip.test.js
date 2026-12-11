import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createUeFnMcpServer } from '../src/server.js';
import { checkClip, readCheckedPlaytestVideo } from '../src/check-clip.js';

test('generated recordings exercise local clip verdicts', async t => {
  try {
    for (const bin of ['ffmpeg', 'ffprobe']) execFileSync(bin, ['-version']);
  } catch (err) {
    if (err.code === 'ENOENT') return t.skip('FFmpeg and ffprobe required');
    throw err;
  }
  const dir = await mkdtemp(join(tmpdir(), 'clip-fixtures-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  function make(name, video, secondAudio) {
    const path = join(dir, name + '.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', video,
      '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000',
      '-f', 'lavfi', '-i', secondAudio, '-map', '0:v', '-map', '1:a', '-map', '2:a',
      '-filter:a:0', 'volume=6dB', '-t', '4', '-c:v', 'mpeg4', '-c:a', 'aac', '-movflags', '+faststart', path]);
    return path;
  }
  const clean = make('clean', 'testsrc2=size=1280x720:rate=30', 'sine=frequency=440');
  assert.equal((await checkClip({ path: clean })).verdict, 'INDETERMINATE');
  const small = make('small', 'testsrc2=size=640x360:rate=30', 'sine=frequency=440');
  const bad = make('bad', 'color=black:size=1280x720:rate=30', 'anullsrc');
  for (const path of [clean, bad, small]) await utimes(path, new Date(0), new Date(0));
  const opts = { finalMixTrack: 0, stems: [{ track: 1, name: 'voice' }] };
  const good = await checkClip({ ...opts, path: clean, evidence: true });
  assert.equal(good.verdict, 'PASS', JSON.stringify(good));
  t.after(() => rm(dirname(good.contactSheet), { recursive: true, force: true }));
  assert.ok((await stat(good.contactSheet)).size > 0);
  assert.equal((await checkClip({ ...opts, path: clean, profile: 'trailer' })).verdict, 'PASS');
  for (const profile of ['playtest', 'trailer']) {
    const capture = await checkClip({ ...opts, path: small, profile });
    assert.equal(capture.verdict, 'PASS', JSON.stringify(capture));
    assert.deepEqual(capture.advisories.map(finding => finding.code), ['dimensions']);
    const target = await checkClip({ ...opts, path: small, profile, strictDimensions: true });
    assert.equal(target.verdict, 'FAIL', JSON.stringify(target));
    assert.deepEqual(target.findings.map(finding => finding.code), ['dimensions']);
  }
  const fail = await checkClip({ ...opts, path: bad });
  assert.equal(fail.verdict, 'FAIL');
  assert.equal(fail.contactSheet, undefined);
  for (const code of ['black', 'dark', 'frozen', 'stem_silent']) {
    assert.ok(fail.findings.some(f => f.code === code), JSON.stringify(fail));
  }
  const bytes = await readFile(clean);
  const truncated = join(dir, 'truncated.mp4');
  await writeFile(truncated, bytes.subarray(0, Math.floor(bytes.length * 0.65)));
  await utimes(truncated, new Date(0), new Date(0));
  assert.equal((await checkClip({ ...opts, path: truncated })).verdict, 'INDETERMINATE');
  assert.equal((await checkClip({ ...opts, path: clean }, { ffprobe: join(dir, 'missing') })).verdict, 'INDETERMINATE');
  assert.equal((await checkClip({ ...opts, path: clean, stems: [{ track: 9, name: 'absent' }] })).verdict, 'FAIL');
});

test('check_clip is exposed only by the stdio client', () => {
  assert.ok(createUeFnMcpServer({ localClipInspection: true })._registeredTools.check_clip);
  assert.equal(createUeFnMcpServer()._registeredTools.check_clip, undefined);
});

test('social master delivery requirements each reject an isolated mismatch', async t => {
  try {
    for (const bin of ['ffmpeg', 'ffprobe']) execFileSync(bin, ['-version']);
  } catch (err) {
    if (err.code === 'ENOENT') return t.skip('FFmpeg and ffprobe required');
    throw err;
  }
  const encoders = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  if (!/\blibx264\b/.test(encoders)) return t.skip('FFmpeg with libx264 required');
  const dir = await mkdtemp(join(tmpdir(), 'clip-social-fixtures-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cases = [
    ['master', {}, []],
    ['fractional-30', { fps: '30000/1001' }, []],
    ['master-60', { fps: '60' }, []],
    ['fractional-60', { fps: '60000/1001' }, []],
    ['smaller-portrait', { size: '720x1280' }, []],
    ['wrong-aspect', { size: '720x1200' }, ['aspect_ratio']],
    ['wrong-fps', { fps: '24' }, ['frame_rate']],
    ['wrong-video-codec', { codec: 'mpeg4' }, ['video_codec']],
    ['wrong-pixel-format', { pixel: 'yuv444p' }, ['pixel_format']],
    ['wrong-audio-codec', { audioCodec: 'alac' }, ['audio_codec']],
    ['wrong-audio-rate', { audioRate: '44100' }, ['audio_sample_rate']],
  ];
  for (const [name, options, findings] of cases) await t.test(name, async () => {
    const { size = '1080x1920', fps = '30', codec = 'libx264', pixel = 'yuv420p',
      audioCodec = 'aac', audioRate = '48000' } = options;
    const path = join(dir, name + '.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-filter_threads', '1',
      '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${fps}`,
      '-f', 'lavfi', '-i', `sine=frequency=880:sample_rate=${audioRate}`,
      '-af', 'volume=6dB', '-t', '3', '-c:v', codec, '-pix_fmt', pixel,
      '-threads:v', '2', ...(codec === 'libx264' ? ['-preset', 'ultrafast'] : []),
      '-c:a', audioCodec, path]);
    await utimes(path, new Date(0), new Date(0));
    const result = await checkClip({ path, profile: 'social_vertical' });
    assert.equal(result.verdict, findings.length ? 'FAIL' : 'PASS', JSON.stringify(result));
    assert.deepEqual(result.findings.map(finding => finding.code), findings);
    if (name === 'smaller-portrait' || name === 'master') {
      const smaller = name === 'smaller-portrait';
      assert.deepEqual(result.advisories.map(finding => finding.code), smaller ? ['dimensions'] : []);
      const strict = await checkClip({ path, profile: 'social_vertical', strictDimensions: true });
      assert.equal(strict.verdict, smaller ? 'FAIL' : 'PASS', JSON.stringify(strict));
      assert.deepEqual(strict.findings.map(finding => finding.code), smaller ? ['dimensions'] : []);
    }
    if (name === 'master') {
      for (const [angle, verdict, code] of [
        ['90', 'FAIL', 'display_orientation'],
        ['45', 'INDETERMINATE', 'display_orientation_unverified'],
      ]) {
        const rotated = join(dir, `rotation-${angle}.mp4`);
        execFileSync('ffmpeg', ['-v', 'error', '-display_rotation:v:0', angle,
          '-i', path, '-map', '0', '-c', 'copy', rotated]);
        await utimes(rotated, new Date(0), new Date(0));
        const result = await checkClip({ path: rotated, profile: 'social_vertical' });
        assert.equal(result.verdict, verdict, JSON.stringify(result));
        assert.ok(result.findings.some(finding => finding.code === code));
        if (angle === '90') {
          assert.equal(result.video.displayWidth, 1920);
          assert.equal(result.video.displayHeight, 1080);
        }
      }
    }
  });
});

test('a quiet or loud mix is reported but does not refuse a playtest upload', async t => {
  let encoders;
  try {
    execFileSync('ffprobe', ['-version']);
    encoders = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  } catch (err) {
    if (err.code === 'ENOENT') return t.skip('FFmpeg and ffprobe required');
    throw err;
  }
  if (!/\blibx264\b/.test(encoders)) return t.skip('FFmpeg with libx264 required');
  const dir = await mkdtemp(join(tmpdir(), 'clip-upload-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const make = (name, mix) => {
    const path = join(dir, name + '.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-f', 'lavfi', '-i', mix,
      '-map', '0:v', '-map', '1:a', '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', path]);
    return path;
  };
  const { createHash } = await import('node:crypto');
  const hash = async path => createHash('sha256').update(await readFile(path)).digest('hex');
  const quiet = make('quiet', 'sine=frequency=440:sample_rate=48000,volume=-40dB');
  const silent = make('silent', 'anullsrc=r=48000:cl=stereo');
  const loud = make('loud', 'sine=frequency=440:sample_rate=48000,volume=24dB');
  for (const [path, codes] of [[quiet, ['mix_loudness']], [silent, ['mix_loudness']], [loud, ['mix_loudness', 'mix_peak']]]) {
    const checked = await readCheckedPlaytestVideo(path, await hash(path));
    assert.equal(checked.check.verdict, 'FAIL');
    assert.deepEqual(checked.check.findings.map(finding => finding.code), codes);
  }
  // Any other finding still refuses the upload.
  const mpeg4 = join(dir, 'mpeg4.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '3', '-c:v', 'mpeg4', '-movflags', '+faststart', mpeg4]);
  await assert.rejects(readCheckedPlaytestVideo(mpeg4, await hash(mpeg4)), /bounded H\.264 MP4/);
});

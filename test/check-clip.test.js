import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createUeFnMcpServer } from '../src/server.js';
import { checkClip } from '../src/check-clip.js';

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
  const bad = make('bad', 'color=black:size=1280x720:rate=30', 'anullsrc');
  const vertical = make('vertical', 'testsrc2=size=720x1280:rate=30', 'sine=frequency=440');
  assert.equal((await checkClip({ path: clean })).verdict, 'INDETERMINATE');
  for (const path of [clean, bad, vertical]) await utimes(path, new Date(0), new Date(0));
  const opts = { finalMixTrack: 0, stems: [{ track: 1, name: 'voice' }] };
  const good = await checkClip({ ...opts, path: clean, evidence: true });
  assert.equal(good.verdict, 'PASS', JSON.stringify(good));
  t.after(() => rm(dirname(good.contactSheet), { recursive: true, force: true }));
  assert.ok((await stat(good.contactSheet)).size > 0);
  assert.equal((await checkClip({ ...opts, path: vertical, profile: 'social_vertical' })).verdict, 'PASS');
  assert.equal((await checkClip({ ...opts, path: clean, profile: 'trailer' })).verdict, 'PASS');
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

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

test('wait=true distinguishes completion, failure, stall, and timeout', () => {
  const run = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-File', 'test/play-to-device-wait.mock.ps1'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(run.error, undefined, run.error?.message);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /PASS: playback wait outcomes/);
});

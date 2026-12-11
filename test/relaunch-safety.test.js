import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
test('entry point emits one correlated refusal marker before any host operations', () => {
  const operationId = '00000000-0000-0000-0000-000000000001';
  const run = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-File', 'client/relaunch_editor.ps1',
    '-ProjectPath', '/fixture/not-contacted.uefnproject', '-Action', 'invalid', '-OperationId', operationId], {
    cwd: root, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(run.error, undefined, run.error?.message);
  assert.equal(run.status, 1);
  const lines = run.stdout.trim().split(/\r?\n/);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].startsWith('UEFN_LIFECYCLE_RESULT='), run.stdout);
  const result = JSON.parse(lines[0].slice('UEFN_LIFECYCLE_RESULT='.length));
  assert.equal(result.operationId, operationId);
  assert.equal(result.ok, false);
  assert.equal(result.uncertain, false);
  assert.equal(result.launched, false);
  assert.equal(result.closed, false);
  assert.match(result.error, /Invalid action/);
});
test('inert PowerShell lifecycle safety scenarios', () => {
  const run = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-File', 'test/relaunch-processes.mock.ps1'], {
    cwd: root, encoding: 'utf8', timeout: 60000,
  });
  assert.equal(run.error, undefined, run.error?.message);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /PASS: .* inert lifecycle scenarios/);
});

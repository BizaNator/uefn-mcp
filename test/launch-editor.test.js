import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  resolveProjectFile,
  projectNameFromFile,
  sameProject,
  buildRelaunchArgs,
  powershellExe,
} from '../src/launch-editor.js';

describe('launch_editor helpers', () => {
  it('resolves a folder that contains exactly one .uefnproject', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-launch-'));
    try {
      writeFileSync(join(dir, 'MyIsland.uefnproject'), '{}');
      writeFileSync(join(dir, 'readme.txt'), 'no');
      const file = resolveProjectFile(dir);
      assert.equal(file, join(dir, 'MyIsland.uefnproject'));
      assert.equal(projectNameFromFile(file), 'MyIsland');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a folder with zero or many .uefnproject files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-launch-'));
    try {
      assert.throws(() => resolveProjectFile(dir), /no \.uefnproject/);
      writeFileSync(join(dir, 'A.uefnproject'), '{}');
      writeFileSync(join(dir, 'B.uefnproject'), '{}');
      assert.throws(() => resolveProjectFile(dir), /2 \.uefnproject/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sameProject is case-insensitive', () => {
    assert.equal(sameProject('Template_CharacterCamerasAndNPCs', 'template_charactercamerasandnpcs'), true);
    assert.equal(sameProject('A', 'B'), false);
    assert.equal(sameProject('', 'A'), false);
  });

  it('buildRelaunchArgs passes switches as separate argv tokens', () => {
    const args = buildRelaunchArgs({
      scriptPath: 'C:\\uefn-mcp\\client\\relaunch_editor.ps1',
      projectPath: 'C:\\proj\\X.uefnproject',
      timeoutSec: 90,
      relayPort: 8765,
      versePort: 1962,
      action:'launch', operationId:'00000000-0000-4000-8000-000000000001',
      approvalFile:'C:\\operator\\intent.json',
    });
    assert.deepEqual(args.slice(0, 7), [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
      'C:\\uefn-mcp\\client\\relaunch_editor.ps1', '-ProjectPath',
    ]);
    assert.equal(args[args.indexOf('-Action') + 1], 'launch');
    assert.equal(args[args.indexOf('-ApprovalFile') + 1], 'C:\\operator\\intent.json');
    assert.equal(args[args.indexOf('-TimeoutSec') + 1], '90');
    assert.equal(powershellExe({}, 'win32'), 'powershell.exe');
    assert.equal(powershellExe({ UEFN_POWERSHELL: 'pwsh' }, 'win32'), 'pwsh');
  });


});

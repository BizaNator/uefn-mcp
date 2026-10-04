import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { EventEmitter } from 'events';
import {
  resolveProjectFile,
  projectNameFromFile,
  sameProject,
  buildRelaunchArgs,
  parseRelaunchResult,
  launchEditor,
  powershellExe,
  exitHint,
  shouldApplyEpicSettings,
} from '../src/launch-editor.js';

function fakeSpawn(exitCode, stdout, stderr = '', sink = null) {
  return (exe, args) => {
    if (sink) sink.last = { exe, args };
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stdout.emit('data', stdout);
      if (stderr) child.stderr.emit('data', stderr);
      child.emit('close', exitCode);
    });
    return child;
  };
}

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
      noClearVerse: true,
      useScheduledTask: true,
      epicMcpUrl: 'http://127.0.0.1:8010/mcp',
    });
    assert.deepEqual(args.slice(0, 6), [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
      'C:\\uefn-mcp\\client\\relaunch_editor.ps1', '-ProjectPath',
    ]);
    assert.ok(args.includes('-NoClearVerse'));
    assert.ok(args.includes('-UseScheduledTask'));
    assert.equal(args[args.indexOf('-EpicMcpUrl') + 1], 'http://127.0.0.1:8010/mcp');
    assert.equal(args[args.indexOf('-TimeoutSec') + 1], '90');
    assert.equal(powershellExe({}, 'win32'), 'powershell.exe');
    assert.equal(powershellExe({ UEFN_POWERSHELL: 'pwsh' }, 'win32'), 'pwsh');
  });

  it('parseRelaunchResult extracts pid, session, and port probes', () => {
    const parsed = parseRelaunchResult({
      exitCode: 0,
      stdout: [
        'OK   launched PID 61996 in session 1',
        'OK   :1962 up (Verse workflow)',
        'OK   :8765 up (Python relay armed)',
      ].join('\n'),
    });
    assert.equal(parsed.ok, true);
    assert.equal(parsed.pid, 61996);
    assert.equal(parsed.sessionId, 1);
    assert.equal(parsed.verseWorkflow, true);
    assert.equal(parsed.relay, true);
  });

  it('exitHint names the session-0 rubber-stamp failure', () => {
    assert.match(exitHint(7), /session 0/i);
    assert.match(exitHint(6), /8765/);
  });
});

describe('launchEditor', () => {
  function island() {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-island-'));
    writeFileSync(join(dir, 'MyIsland.uefnproject'), '{}');
    mkdirSync(join(dir, 'client'), { recursive: true });
    writeFileSync(join(dir, 'client', 'relaunch_editor.ps1'), '# stub\n');
    return dir;
  }

  it('skips relaunch when the requested island is already armed', async () => {
    const dir = island();
    try {
      let spawned = 0;
      const result = await launchEditor({
        projectPath: dir,
        ping: async () => true,
        getProjectInfo: async () => ({ project_name: 'MyIsland' }),
        spawn: () => { spawned += 1; throw new Error('should not spawn'); },
        scriptPath: join(dir, 'client', 'relaunch_editor.ps1'),
        sessionId: 1,
        platform: 'win32',
      });
      assert.equal(result.ok, true);
      assert.equal(result.alreadyOpen, true);
      assert.equal(result.launched, false);
      assert.equal(spawned, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('relaunches when a different island is open', async () => {
    const dir = island();
    const sink = {};
    try {
      const result = await launchEditor({
        projectPath: dir,
        ping: async () => true,
        getProjectInfo: async () => ({ project_name: 'OtherIsland' }),
        spawn: fakeSpawn(0, 'OK   launched PID 42 in session 1\nOK   :1962 up (Verse workflow)\nOK   :8765 up (Python relay armed)\n', '', sink),
        scriptPath: join(dir, 'client', 'relaunch_editor.ps1'),
        sessionId: 1,
        platform: 'win32',
      });
      assert.equal(result.ok, true);
      assert.equal(result.alreadyOpen, false);
      assert.equal(result.launched, true);
      assert.equal(result.pid, 42);
      assert.ok(sink.last.args.includes('-ProjectPath'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('retries with -UseScheduledTask after a session-0 refusal', async () => {
    const dir = island();
    let calls = 0;
    const spawn = (exe, args) => {
      calls += 1;
      if (calls === 1) {
        assert.equal(args.includes('-UseScheduledTask'), false);
        return fakeSpawn(7, 'FAIL cannot safely launch an interactive editor from session 0')(exe, args);
      }
      assert.equal(args.includes('-UseScheduledTask'), true);
      return fakeSpawn(0, 'OK   launched PID 9 in session 1\nOK   :1962 up (Verse workflow)\nOK   :8765 up (Python relay armed)\n')(exe, args);
    };
    try {
      const result = await launchEditor({
        projectPath: dir,
        ping: async () => false,
        spawn,
        scriptPath: join(dir, 'client', 'relaunch_editor.ps1'),
        sessionId: 1,
        platform: 'win32',
      });
      assert.equal(result.ok, true);
      assert.equal(result.retriedWithScheduledTask, true);
      assert.equal(result.pid, 9);
      assert.equal(calls, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-passes -UseScheduledTask when this process is in session 0', async () => {
    const dir = island();
    const sink = {};
    try {
      const result = await launchEditor({
        projectPath: dir,
        ping: async () => false,
        spawn: fakeSpawn(0, 'OK   launched PID 3 in session 1\nOK   :1962 up (Verse workflow)\nOK   :8765 up (Python relay armed)\n', '', sink),
        scriptPath: join(dir, 'client', 'relaunch_editor.ps1'),
        sessionId: 0,
        platform: 'win32',
      });
      assert.equal(result.ok, true);
      assert.equal(result.usedScheduledTask, true);
      assert.ok(sink.last.args.includes('-UseScheduledTask'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });


  it('does not claim launched when termination aborts before editor start', async () => {
    const dir = island();
    try {
      const result = await launchEditor({ projectPath: dir, ping: async () => false,
        spawn: fakeSpawn(10, 'FAIL target processes still running after termination: UEFN (PID 71444)'),
        scriptPath: join(dir, 'client', 'relaunch_editor.ps1'), sessionId: 1, platform: 'win32' });
      assert.equal(result.ok, false);
      assert.equal(result.launched, false);
      assert.equal(result.pid, null);
      assert.match(result.error, /not attempted/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('reports actual PID launch while keeping port verification failure', async () => {
    const dir = island();
    try {
      const result = await launchEditor({ projectPath: dir, ping: async () => false,
        spawn: fakeSpawn(5, 'OK launched PID 42 in session 1\nFAIL :1962 never came up'),
        scriptPath: join(dir, 'client', 'relaunch_editor.ps1'), sessionId: 1, platform: 'win32' });
      assert.equal(result.ok, false);
      assert.equal(result.launched, true);
      assert.equal(result.pid, 42);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('does not infer a launch from successful kill-only/no-PID output', async () => {
    const dir = island();
    try {
      const result = await launchEditor({ projectPath: dir, killOnly: true,
        spawn: fakeSpawn(0, 'OK KillOnly - stopping here'),
        scriptPath: join(dir, 'client', 'relaunch_editor.ps1'), platform: 'win32' });
      assert.equal(result.ok, true);
      assert.equal(result.launched, false);
      assert.equal(result.pid, null);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('returns a structured error when ProjectPath is missing', async () => {
    const result = await launchEditor({
      env: {},
      ping: async () => false,
      platform: 'win32',
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /projectPath is required/i);
  });

  it('skips live INI writes under NODE_TEST_CONTEXT unless epicIniPath is set', () => {
    assert.equal(shouldApplyEpicSettings({}), false);
    assert.equal(shouldApplyEpicSettings({ skipEpicSettings: true }), false);
    assert.equal(shouldApplyEpicSettings({ epicIniPath: 'C:\\tmp\\ini' }), true);
  });

  it('writes Epic MCP Editor Preferences before spawn when epicIniPath is set', async () => {
    const dir = island();
    const ini = join(dir, 'EditorPerProjectUserSettings.ini');
    writeFileSync(join(dir, '.mcp.json'), JSON.stringify({
      mcpServers: { 'uefn-epic': { type: 'http', url: 'http://127.0.0.1:8010/mcp' } },
    }));
    try {
      const result = await launchEditor({
        projectPath: dir,
        ping: async () => false,
        spawn: fakeSpawn(0, 'OK   launched PID 5 in session 1\nOK   :1962 up (Verse workflow)\nOK   :8765 up (Python relay armed)\n'),
        scriptPath: join(dir, 'client', 'relaunch_editor.ps1'),
        sessionId: 1,
        platform: 'win32',
        epicIniPath: ini,
      });
      assert.equal(result.ok, true);
      assert.equal(result.epicEditorSettings.written, true);
      assert.match(readFileSync(ini, 'utf8'), /ServerPortNumber=8010/);
      assert.match(readFileSync(ini, 'utf8'), /ServerUrlPath=\/mcp/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('already-open reports Epic settings without writing the INI', async () => {
    const dir = island();
    const ini = join(dir, 'EditorPerProjectUserSettings.ini');
    try {
      const result = await launchEditor({
        projectPath: dir,
        ping: async () => true,
        getProjectInfo: async () => ({ project_name: 'MyIsland' }),
        spawn: () => { throw new Error('should not spawn'); },
        scriptPath: join(dir, 'client', 'relaunch_editor.ps1'),
        sessionId: 1,
        platform: 'win32',
        epicIniPath: ini,
      });
      assert.equal(result.ok, true);
      assert.equal(result.alreadyOpen, true);
      assert.equal(result.epicEditorSettings.written, false);
      assert.equal(result.epicEditorSettings.dryRun, true);
      assert.equal(existsSync(ini), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

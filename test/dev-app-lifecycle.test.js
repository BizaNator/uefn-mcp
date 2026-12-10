import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devApp, planStop, appSpec, PROTECTED, startCommandLine } from '../src/dev-app-lifecycle.js';
import { launchEditor, scheduledTaskWrapper, runViaScheduledTask } from '../src/launch-editor.js';

const SELF = 9000;
function world(extra = []) {
  return [
    { pid: 1, parentPid: 0, name: 'explorer.exe' },
    { pid: 50, parentPid: 1, name: 'sshd.exe' },
    { pid: 51, parentPid: 50, name: 'psmux.exe' },
    { pid: 52, parentPid: 51, name: 'claude.exe' },
    { pid: SELF, parentPid: 52, name: 'node.exe' },
    ...extra,
  ];
}
function deps(processes, over = {}) {
  const state = { processes: [...processes], kills: [], started: [] };
  return {
    state,
    deps: {
      platform: 'win32', env: {}, selfPid: SELF,
      listProcesses: () => state.processes,
      kill: (pid, force) => {
        state.kills.push({ pid, force });
        if (force || over.gracefulExits !== false) state.processes = state.processes.filter((p) => p.pid !== pid && p.parentPid !== pid);
        return { ok: true };
      },
      sessionId: () => 1, idleSeconds: () => 600,
      runTask: async (line) => { state.started.push({ line, via: 'task' }); return { ok: true, via: 'scheduled_task_interactive' }; },
      runDirect: (line) => { state.started.push({ line, via: 'direct' }); return { ok: true, via: 'direct' }; },
      sleep: async () => {}, pathExists: () => true,
      ...over.deps,
    },
  };
}

test('protected names cover BrainMon and agent processes', () => {
  for (const n of ['node', 'claude', 'codex', 'psmux', 'tmux', 'BrainMon Desktop', 'brainmon-client', 'python', 'pwsh', 'sshd']) assert.match(n, PROTECTED, n);
  for (const n of ['FortniteClient-Win64-Shipping', 'UnrealEditorFortnite-Win64-Shipping', 'Code', 'Cursor', 'p4v', 'obs64']) assert.doesNotMatch(n, PROTECTED, n);
});

test('stop fortnite: graceful first, no asking, agents untouched', async () => {
  const { state, deps: d } = deps(world([{ pid: 100, parentPid: 1, name: 'FortniteClient-Win64-Shipping.exe' }]));
  const r = await devApp({ app: 'fortnite', action: 'stop' }, d);
  assert.equal(r.ok, true); assert.equal(r.asked, false);
  assert.deepEqual(state.kills, [{ pid: 100, force: false }]);
  assert.ok(state.processes.some((p) => p.name === 'claude.exe'));
});

test('stop falls back to a forced tree kill after the grace period', async () => {
  const { state, deps: d } = deps(world([{ pid: 100, parentPid: 1, name: 'UnrealEditorFortnite-Win64-Shipping.exe' }]), { gracefulExits: false });
  const r = await devApp({ app: 'uefn', action: 'stop', graceSec: 1 }, d);
  assert.equal(r.ok, true);
  assert.deepEqual(state.kills, [{ pid: 100, force: false }, { pid: 100, force: true }]);
  assert.equal(r.stopped[0].how, 'force');
});

test('refuses to stop an app that hosts this MCP process', async () => {
  const procs = [{ pid: 1, parentPid: 0, name: 'explorer.exe' }, { pid: 200, parentPid: 1, name: 'Code.exe', exe: 'C:\\x\\Code.exe' },
    { pid: 201, parentPid: 200, name: 'claude.exe' }, { pid: SELF, parentPid: 201, name: 'node.exe' }];
  const { state, deps: d } = deps(procs);
  const r = await devApp({ app: 'vscode', action: 'stop' }, d);
  assert.equal(r.ok, false); assert.equal(state.kills.length, 0); assert.match(r.blocked[0].why, /inside it/);
});

test('refuses to stop an app with an agent descendant (Claude in a Cursor terminal)', async () => {
  const { state, deps: d } = deps(world([{ pid: 300, parentPid: 1, name: 'Cursor.exe' }, { pid: 301, parentPid: 300, name: 'pwsh.exe' }, { pid: 302, parentPid: 301, name: 'codex.exe' }]));
  const r = await devApp({ app: 'cursor', action: 'stop' }, d);
  assert.equal(r.ok, false); assert.equal(state.kills.length, 0);
  assert.deepEqual(r.blocked[0].agents.map((a) => a.name), ['codex.exe']);
});

test('editor stop yields to recent human input unless force', async () => {
  const procs = world([{ pid: 100, parentPid: 1, name: 'UnrealEditorFortnite-Win64-Shipping.exe' }]);
  let { state, deps: d } = deps(procs, { deps: { idleSeconds: () => 3 } });
  let r = await devApp({ app: 'uefn', action: 'stop' }, d);
  assert.equal(r.ok, false); assert.equal(state.kills.length, 0); assert.match(r.error, /person/);
  ({ state, deps: d } = deps(procs, { deps: { idleSeconds: () => 3 } }));
  r = await devApp({ app: 'uefn', action: 'stop', force: true }, d);
  assert.equal(r.ok, true); assert.equal(state.kills.length, 1);
});

test('restart stops then starts; session 0 starts via an interactive task', async () => {
  const { state, deps: d } = deps(world([{ pid: 400, parentPid: 1, name: 'p4v.exe' }]), { deps: { sessionId: () => 0 } });
  const r = await devApp({ app: 'p4v', action: 'restart' }, d);
  assert.equal(r.ok, true); assert.equal(state.kills.length, 1);
  assert.equal(state.started.length, 1); assert.equal(state.started[0].via, 'task');
  assert.match(state.started[0].line, /p4v\.exe/);
});

test('start is idempotent unless a second instance is requested', async () => {
  const { state, deps: d } = deps(world([{ pid: 500, parentPid: 1, name: 'obs64.exe' }]));
  const r = await devApp({ app: 'obs', action: 'start' }, d);
  assert.equal(r.alreadyRunning, true); assert.equal(state.started.length, 0);
});

test('fortnite start uses the launcher URI', () => {
  assert.equal(startCommandLine(appSpec('fortnite').start), 'start "" "com.epicgames.launcher://apps/Fortnite?action=launch&silent=true"');
});

test('planStop never selects protected processes even if named like an app', () => {
  const spec = { names: ['node'], exePattern: null };
  assert.equal(planStop(spec, world(), SELF).targets.length, 0);
});

test('launch_editor passes force and no approval requirement', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bmon1293-'));
  try {
    const projectPath = join(dir, 'City.uefnproject'), scriptPath = join(dir, 'relaunch_editor.ps1');
    writeFileSync(projectPath, '{}'); writeFileSync(scriptPath, '#');
    const calls = [];
    const spawn = (exe, args) => {
      calls.push(args);
      const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      queueMicrotask(() => {
        const doc = { ok: true, action: 'relaunch', alreadyOpen: false, launched: true, closed: true, pid: 42, sessionId: 1, relay: true, verseWorkflow: true, uncertain: false,
          operationId: args[args.indexOf('-OperationId') + 1], projectFile: args[args.indexOf('-ProjectPath') + 1] };
        child.stdout.emit('data', 'UEFN_LIFECYCLE_RESULT=' + JSON.stringify(doc) + '\n'); child.emit('close', 0);
      });
      return child;
    };
    const r = await launchEditor({ projectPath, scriptPath, platform: 'win32', env: {}, action: 'relaunch', force: true, spawn });
    assert.equal(r.ok, true);
    assert.ok(calls[0].includes('-Force'));
    assert.equal(calls[0].includes('-ApprovalFile'), false);
    // useScheduledTask is no longer refused: it routes through the interactive task runner.
    let routed = 0;
    const r2 = await launchEditor({ projectPath, scriptPath, platform: 'win32', env: {}, action: 'relaunch', useScheduledTask: true,
      runViaScheduledTask: async (exe, args) => { routed++; return { stdout: 'UEFN_LIFECYCLE_RESULT=' + JSON.stringify({ ok: true, action: 'relaunch', alreadyOpen: false, launched: true, closed: true, pid: 42, sessionId: 1, relay: true, verseWorkflow: true, uncertain: false, operationId: args[args.indexOf('-OperationId') + 1], projectFile: args[args.indexOf('-ProjectPath') + 1] }) + '\n', stderr: '', exitCode: 0 }; } });
    assert.equal(routed, 1); assert.equal(r2.ok, true); assert.equal(r2.viaScheduledTask, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('scheduled-task runner creates, runs, reads back and deletes the /IT task', async () => {
  const files = new Map(); const calls = [];
  const io = {
    writeFileSync: (f, c) => files.set(f, c), readFileSync: (f) => files.get(f), existsSync: (f) => files.has(f), rmSync: (f) => files.delete(f),
  };
  const spawnSyncFn = (exe, args) => {
    calls.push(args[0]);
    if (args[0] === '/Run') {
      const cmd = [...files.keys()].find((k) => k.endsWith('.cmd'));
      const base = cmd.slice(0, -4);
      files.set(base + '.out', 'UEFN_LIFECYCLE_RESULT={}\n'); files.set(base + '.err', ''); files.set(base + '.done', '0 \r\n');
    }
    if (args[0] === '/Create') assert.ok(args.includes('/IT'));
    return { status: 0, stdout: '', stderr: '' };
  };
  const r = await runViaScheduledTask('powershell.exe', ['-File', 'C:\\x\\relaunch_editor.ps1'], { timeoutMs: 5000, operationId: 'op', spawnSyncFn, io, sleep: async () => {}, dir: 'C:\\tmp' });
  assert.equal(r.exitCode, 0); assert.match(r.stdout, /UEFN_LIFECYCLE_RESULT/);
  assert.deepEqual(calls, ['/Create', '/Run', '/Delete']);
  assert.equal(files.size, 0);
  assert.throws(() => scheduledTaskWrapper({ exe: 'a', args: ['x & del *'], outFile: 'o', errFile: 'e', doneFile: 'd' }), /Unsupported/);
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CU_BACKOFF_MS,
  backoffDelayMs,
  isComputerUseConflict,
  readPendingRetries,
  scheduleComputerUseRetry,
} from '../src/pending-retries.js';
import { closeBlockers, selectUpdateBlockers } from '../src/process-recovery.js';
import { recoverEpicUpdate } from '../src/epic-update-recover.js';

describe('computer-use retry backoff', () => {
  it('waits 30s, 1m, 5m, then 15m forever', () => {
    assert.deepEqual(CU_BACKOFF_MS, [30_000, 60_000, 300_000, 900_000]);
    assert.equal(backoffDelayMs(1), 30_000);
    assert.equal(backoffDelayMs(2), 60_000);
    assert.equal(backoffDelayMs(3), 300_000);
    assert.equal(backoffDelayMs(4), 900_000);
    assert.equal(backoffDelayMs(9), 900_000);
    assert.throws(() => backoffDelayMs(0), /positive integer/);
  });

  it('persists the next attempt and increments it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-retry-'));
    const storePath = join(dir, 'pending-retries.json');
    try {
      const now = new Date('2026-11-11T00:00:00.000Z');
      const first = scheduleComputerUseRetry({
        what: 'cu_click Allow',
        reason: 'user_mouse',
        now,
        storePath,
      });
      assert.equal(first.pending.attempt, 1);
      assert.equal(first.pending.nextAt, '2026-11-11T00:00:30.000Z');
      assert.match(first.reminder, /cron/);
      const second = scheduleComputerUseRetry({
        what: 'cu_click Allow',
        id: first.pending.id,
        now: new Date(first.pending.nextAt),
        storePath,
      });
      assert.equal(second.pending.attempt, 2);
      assert.equal(second.pending.delayMs, 60_000);
      assert.equal(readPendingRetries(storePath).length, 1);
      assert.equal(isComputerUseConflict({ userTyping: true }), true);
      assert.equal(isComputerUseConflict({ error: 'focus taken by the user' }), true);
      assert.equal(isComputerUseConflict({ error: 'bridge down' }), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('update blocker force-kill', () => {
  const project = 'C:\\island\\Example';
  const processes = [
    { pid: 10, name: 'UnrealEditorFortnite-Win64-Shipping', commandLine: project },
    { pid: 11, name: 'UnrealEditorFortnite-Win64-Shipping', commandLine: 'C:\\other' },
    { pid: 12, name: 'EpicGamesLauncher' },
    { pid: 13, name: 'node' },
    { pid: 14, name: 'git', commandLine: 'git status' },
    { pid: 15, name: 'Code', exe: 'C:\\Users\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe', commandLine: project },
  ];

  it('keeps project identity and skips node and the other editor', () => {
    const selected = selectUpdateBlockers(processes, { projectPath: project, pid: 10 });
    assert.deepEqual(selected.matched.map((row) => row.pid), [10, 12, 15]);
    assert.ok(selected.skipped.some((row) => row.pid === 11 && row.why === 'missing project or pid identity'));
    assert.ok(selected.skipped.some((row) => row.pid === 13));
    assert.ok(selected.skipped.some((row) => row.pid === 14));
  });

  it('graceful-closes, then force-kills, and does not block on a failed save', async () => {
    const selected = selectUpdateBlockers(processes, { projectPath: project, pid: 10 });
    const closed = await closeBlockers(selected.matched, {
      save: async () => { throw new Error('dialog'); },
      graceful: async (proc) => ({ ok: true, alive: proc.pid !== 12 }),
      force: async (proc) => ({ ok: true, pid: proc.pid }),
    });
    assert.equal(closed.save.continued, true);
    const byPid = Object.fromEntries(closed.killed.map((row) => [row.pid, row.how]));
    assert.equal(byPid[12], 'graceful');
    assert.equal(byPid[10], 'force');
    assert.equal(byPid[15], 'force');
  });

  it('yields a blocked update into the same retry store', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-update-'));
    const storePath = join(dir, 'pending-retries.json');
    try {
      const yielded = await recoverEpicUpdate({
        snapshot: { pending: true, stdout: 'update available' },
        processes,
        identity: { projectPath: project, pid: 10 },
        userInput: { windowPulledAway: true },
        storePath,
        now: new Date('2026-11-11T00:00:00.000Z'),
      });
      assert.equal(yielded.yielded, true);
      assert.equal(yielded.pending.what, 'recover_epic_update');
      assert.equal(yielded.pending.delayMs, 30_000);
      const ran = await recoverEpicUpdate({
        snapshot: { stdout: 'a launcher self-update is staged' },
        processes,
        identity: { projectPath: project, pid: 10 },
        graceful: async () => ({ alive: false }),
      });
      assert.equal(ran.action, 'recover');
      assert.equal(ran.asked, false);
      assert.ok(ran.killed.some((row) => row.pid === 10 && row.how === 'graceful'));
      assert.match(ran.launcher.note, /not been captured live/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

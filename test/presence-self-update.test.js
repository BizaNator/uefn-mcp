import test from 'node:test';
import assert from 'node:assert/strict';
import { createPresenceSelfUpdate } from '../src/presence-self-update.js';

test('after an update presence toasts once and restarts at once when no editor call is in flight', async () => {
  let restarts = 0, toasts = 0;
  const tick = createPresenceSelfUpdate({
    check: async () => ({ applied: true }), idle: async () => true,
    notify: async () => { toasts++; }, restart: async () => { restarts++; },
  });
  assert.equal((await tick()).state, 'restarting');
  assert.deepEqual([toasts, restarts], [1, 1]);
});

test('a busy editor call gets the grace minute, then presence restarts without waiting for the agent', async () => {
  let t = 0, restarts = 0;
  const tick = createPresenceSelfUpdate({
    check: async () => ({ applied: true }), idle: async () => false,
    restart: async () => { restarts++; }, now: () => t, graceMs: 60_000,
  });
  assert.equal((await tick()).state, 'waiting_grace');
  t = 59_999;
  assert.equal((await tick()).state, 'waiting_grace');
  t = 60_000;
  assert.equal((await tick()).state, 'restarting');
  assert.equal(restarts, 1);
});

test('a running machine command (a sync, an open or close) is never cut off', async () => {
  let t = 0, running = true, restarts = 0;
  const tick = createPresenceSelfUpdate({
    check: async () => ({ applied: true }), idle: async () => true, commandRunning: () => running,
    restart: async () => { restarts++; }, now: () => t,
  });
  t = 10 * 60_000;
  assert.equal((await tick()).state, 'waiting_command');
  running = false;
  assert.equal((await tick()).state, 'restarting');
  assert.equal(restarts, 1);
});

test('presence keeps running when nothing was applied or the check fails', async () => {
  const restart = async () => assert.fail('must not restart');
  const current = createPresenceSelfUpdate({ check: async () => ({ applied: false, stale: false }), idle: async () => true, restart });
  assert.equal((await current()).state, 'current');
  const stale = createPresenceSelfUpdate({ check: async () => ({ applied: false, stale: true }), idle: async () => true, restart });
  assert.equal((await stale()).state, 'stale');
  const failing = createPresenceSelfUpdate({ check: async () => { throw new Error('offline'); }, idle: async () => true, restart });
  assert.equal((await failing()).state, 'check_failed');
});

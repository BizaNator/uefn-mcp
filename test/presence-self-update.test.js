import test from 'node:test';
import assert from 'node:assert/strict';
import { createPresenceSelfUpdate } from '../src/presence-self-update.js';

test('presence restarts itself after an applied update, and only while idle', async () => {
  let restarts = 0;
  let busy = true;
  const tick = createPresenceSelfUpdate({
    check: async () => ({ applied: true }),
    idle: async () => !busy,
    restart: async () => { restarts++; },
  });
  assert.equal((await tick()).state, 'waiting_idle');
  assert.equal(restarts, 0);
  busy = false;
  assert.equal((await tick()).state, 'restarting');
  assert.equal(restarts, 1);
});

test('presence keeps running when nothing was applied or the check fails', async () => {
  let checks = 0;
  const restart = async () => assert.fail('must not restart');
  const current = createPresenceSelfUpdate({ check: async () => { checks++; return { applied: false, stale: false }; }, idle: async () => true, restart });
  assert.equal((await current()).state, 'current');
  const stale = createPresenceSelfUpdate({ check: async () => ({ applied: false, stale: true }), idle: async () => true, restart });
  assert.equal((await stale()).state, 'stale');
  const failing = createPresenceSelfUpdate({ check: async () => { throw new Error('offline'); }, idle: async () => true, restart });
  assert.equal((await failing()).state, 'check_failed');
  assert.equal(checks, 1);
});

test('an idle probe that throws counts as busy', async () => {
  const tick = createPresenceSelfUpdate({
    check: async () => ({ applied: true }),
    idle: async () => { throw new Error('relay_caller_mismatch'); },
    restart: async () => assert.fail('must not restart'),
  });
  assert.equal((await tick()).state, 'waiting_idle');
});

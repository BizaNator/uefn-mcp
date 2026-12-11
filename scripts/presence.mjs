#!/usr/bin/env node
// Background presence is started by the existing per-user Windows Run entry.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMachinePresence, transferPresenceLock } from '../src/machine-presence.js';
import {
  createPresenceSelfUpdate, preparePresenceUpdate, SELF_UPDATE_FIRST_MS, SELF_UPDATE_TICK_MS,
} from '../src/presence-self-update.js';

const log = line => { try { process.stderr.write(`[uefn-mcp presence] ${line}\n`); } catch { /* ignore */ } };
const standby = process.argv[2] === '--presence-update-standby';
const exchange = standby ? process.argv[3] : null;

// Each message handler is installed before its corresponding request goes out.
function expect(endpoint, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('presence_handoff_timed_out')), 10_000);
    const receive = value => { if (value === message) finish(); };
    const closed = () => finish(new Error('presence_handoff_disconnected'));
    function finish(error) {
      clearTimeout(timer);
      endpoint.off('message', receive);
      endpoint.off('disconnect', closed);
      endpoint.off('error', closed);
      if (error) reject(error);
      else resolve();
    }
    endpoint.on('message', receive);
    endpoint.once('disconnect', closed);
    endpoint.once('error', closed);
  });
}

async function waitForActivation() {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (existsSync(join(exchange, 'abort'))) throw new Error('presence_handoff_aborted');
    if (existsSync(join(exchange, 'activate'))) return;
    await wait(100);
  }
  throw new Error('presence_handoff_timed_out');
}

if (standby && (!process.send || !exchange)) process.exit(1);
const stop = await startMachinePresence({
  tray: true,
  ...(standby ? {
    async beforeAcquire() {
      const acquired = expect(process, 'take');
      process.send('ready');
      await acquired;
    },
    async beforeActivate() {
      process.send('owned');
      await waitForActivation();
      if (process.connected) {
        process.send('activated');
        process.disconnect();
      }
    },
  } : {}),
});
if (!stop) {
  log('another presence process is running for this user, or presence is off');
  process.exit(standby ? 1 : 0);
}
setInterval(() => {}, 1 << 30);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stop(); process.exit(0); });

const root = fileURLToPath(new URL('..', import.meta.url));
const selfUpdate = createPresenceSelfUpdate({
  check: () => preparePresenceUpdate(root),
  park: () => stop.parkForUpdate(),
  resume: () => stop.resumeAfterUpdate(),
  async restart(transaction) {
    const child = fork(fileURLToPath(import.meta.url), ['--presence-update-standby', transaction.exchange], {
      cwd: root, detached: true, windowsHide: true, execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let transferred = false;
    try {
      await expect(child, 'ready');
      if (!await stop.recheckUpdateIdle() || !transferPresenceLock(process.pid, child.pid)) {
        throw new Error('presence_handoff_custody_changed');
      }
      transferred = true;
      const owned = expect(child, 'owned');
      child.send('take');
      await owned;
      // The new process is loaded and owns the lock, but makes no check-in until activated.
      const activated = expect(child, 'activated');
      await Promise.all([transaction.commit(), activated]);
      await transaction.finish();
      stop();
      child.unref();
      process.exit(0);
    } catch (error) {
      if (existsSync(join(transaction.exchange, 'activate'))) {
        // The durable activation may already have admitted work in the new process.
        log('update=activation_receipt_unavailable');
        stop();
        child.unref();
        process.exit(1);
      }
      if (transferred && !transferPresenceLock(child.pid, process.pid)) {
        log('update=presence_custody_recovery_required');
        stop();
      }
      if (child.connected) child.disconnect();
      child.kill();
      throw error;
    }
  },
  log,
});
setTimeout(() => {
  void selfUpdate();
  setInterval(() => { void selfUpdate(); }, SELF_UPDATE_TICK_MS);
}, SELF_UPDATE_FIRST_MS);

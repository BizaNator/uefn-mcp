#!/usr/bin/env node
// Background presence is started by the existing per-user Windows Run entry.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMachinePresence, transferPresenceLock } from '../src/machine-presence.js';
import { expectPresenceMessage, handoffPresence } from '../src/presence-handoff.js';
import { serveDesktopPresenceHandoff } from '../src/presence-desktop-handoff.js';
import {
  createPresenceSelfUpdate, preparePresenceUpdate, SELF_UPDATE_FIRST_MS, SELF_UPDATE_TICK_MS,
} from '../src/presence-self-update.js';

const log = line => { try { process.stderr.write(`[uefn-mcp presence] ${line}\n`); } catch { /* ignore */ } };
const standby = process.argv[2] === '--presence-update-standby';
const exchange = standby ? process.argv[3] : null;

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
      const acquired = expectPresenceMessage(process, 'take');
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
let disposeHandoff = () => {};
try { disposeHandoff = serveDesktopPresenceHandoff(stop); } catch { log('desktop_presence_handoff_unavailable'); }
process.once('exit', disposeHandoff);
setInterval(() => {}, 1 << 30);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stop(); process.exit(0); });

const root = fileURLToPath(new URL('..', import.meta.url));
const selfUpdate = createPresenceSelfUpdate({
  check: () => preparePresenceUpdate(root),
  park: () => stop.parkForUpdate(),
  recheck: () => stop.recheckUpdateIdle(),
  resume: () => stop.resumeAfterUpdate(),
  async restart(transaction) {
    const child = fork(fileURLToPath(import.meta.url), ['--presence-update-standby', transaction.exchange], {
      cwd: root, detached: true, windowsHide: true, execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    await handoffPresence({
      child, transaction, transfer: transferPresenceLock, pid: process.pid,
      idle: () => stop.recheckUpdateIdle(), stop, log,
    });
    process.exit(0);
  },
  log,
});
setTimeout(() => {
  void selfUpdate();
  setInterval(() => { void selfUpdate(); }, SELF_UPDATE_TICK_MS);
}, SELF_UPDATE_FIRST_MS);

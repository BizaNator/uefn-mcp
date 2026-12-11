#!/usr/bin/env node
// Background machine presence (started at Windows sign-in by the installer's per-user UEFN-MCP-Presence Run entry).
// Keeps this PC on every Studio's Machines page and the editor connector up, with no agent app open.
// It does nothing until a hosted sign-in exists (it never opens the browser), and only one presence
// process runs per user: an agent app's own client steps aside while this one holds the lock.
// Opt out: UEFN_MACHINE_PRESENCE=0, or install.ps1 -NoBackgroundPresence.
import { startMachinePresence } from '../src/machine-presence.js';

const stop = await startMachinePresence({ tray: true });
if (!stop) {
  process.stderr.write('[uefn-mcp presence] another presence process is running for this user, or presence is off\n');
  process.exit(0);
}
// Stay alive: the presence timer is unref'd so a stdio client can exit freely.
setInterval(() => {}, 1 << 30);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stop(); process.exit(0); });

// Self-update (src/presence-self-update.js): check on start and every few hours; after an update,
// a toast, then a restart within a minute (sooner when no editor call is in flight).
const { createPresenceSelfUpdate, SELF_UPDATE_TICK_MS, SELF_UPDATE_FIRST_MS, SELF_UPDATE_RETRY_MS } = await import('../src/presence-self-update.js');
const { runBootUpdateCheck } = await import('../src/client-update.js');
const { machineCommandRunning } = await import('../src/machine-launch.js');
const { editorRelayStatus } = await import('../src/editor-hosted-relay.js');
const log = line => { try { process.stderr.write(`[uefn-mcp presence] ${line}\n`); } catch { /* ignore */ } };
const selfUpdate = createPresenceSelfUpdate({
  check: () => runBootUpdateCheck({ log }),
  idle: () => !editorRelayStatus()?.active_call,
  commandRunning: () => machineCommandRunning(),
  notify: async () => {
    if (process.platform !== 'win32') return;
    const { toastScript, toastOff } = await import('../src/studio-alerts.js');
    if (toastOff()) return;
    const { execFile } = await import('node:child_process');
    const script = toastScript('UEFNMCP updated', 'The background client restarts within a minute. UEFN stays open.', undefined, { tag: 'uefnmcp-update' });
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    await new Promise(resolve => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 5000 }, () => resolve()));
  },
  restart: async () => {
    const { spawn } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const script = fileURLToPath(import.meta.url);
    // Free the per-user lock first: the new process exits at once if it is still held.
    stop();
    spawn(process.execPath, [script], { detached: true, stdio: 'ignore', windowsHide: true, cwd: fileURLToPath(new URL('..', import.meta.url)) }).unref();
    process.exit(0);
  },
  log,
});
const runSelfUpdate = async () => {
  const { state } = await selfUpdate();
  // After an update, look again soon so the restart lands inside the grace minute.
  if (state === 'waiting_grace' || state === 'waiting_command') setTimeout(() => { void runSelfUpdate(); }, SELF_UPDATE_RETRY_MS);
};
setTimeout(() => { void runSelfUpdate(); setInterval(() => { void runSelfUpdate(); }, SELF_UPDATE_TICK_MS); }, SELF_UPDATE_FIRST_MS);

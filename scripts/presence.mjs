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

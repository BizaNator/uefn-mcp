// A PC owner's privacy switches, one set per PC across every Studio (owner, 11 Dec 2026:
// "everything should default on, with optional pause or disable/synced to portal").
//
//   autostart        presence starts at Windows sign-in (HKCU Run UEFN-MCP-Presence)
//   remote_commands  a person or agent may open, close or p4 sync UEFN on this PC
//   stills           timed pictures of the UEFN window
//   paused_until     epoch ms: no commands and no pictures until then (at most 7 days)
//
// The PC's copy is the truth: %LOCALAPPDATA%\uefn-mcp\privacy.json, written by the tray icon
// (scripts/tray.ps1) or by presence when it applies a change the owner asked for on Machines.
// Presence reports it in every check-in; a Studio refuses commands and takes no pictures while
// they are off or paused. A missing or broken file reads as every switch on.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const PAUSE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const SWITCHES = ['autostart', 'remote_commands', 'stills'];
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'UEFN-MCP-Presence';

export const stateDir = (env = process.env) => join(env.LOCALAPPDATA || homedir(), 'uefn-mcp');
export const privacyPath = (env = process.env) => join(stateDir(env), 'privacy.json');
export const statusPath = (env = process.env) => join(stateDir(env), 'presence-status.json');

/** Every switch on, nothing paused. */
export const DEFAULT_PRIVACY = Object.freeze({ autostart: true, remote_commands: true, stills: true, paused_until: null, updated_at: 0 });

/** Read the PC's switches. Anything missing or unreadable reads on; a pause is capped at 7 days from now. */
export function readPrivacy({ path = privacyPath(), now = Date.now() } = {}) {
  let raw = {};
  try { raw = JSON.parse(readFileSync(path, 'utf8')) || {}; } catch { /* defaults */ }
  return normalize(raw, now);
}

function normalize(raw, now) {
  const out = { ...DEFAULT_PRIVACY };
  for (const key of SWITCHES) if (typeof raw?.[key] === 'boolean') out[key] = raw[key];
  const until = Number(raw?.paused_until);
  out.paused_until = Number.isFinite(until) && until > now ? Math.min(until, now + PAUSE_MAX_MS) : null;
  const at = Number(raw?.updated_at);
  out.updated_at = Number.isFinite(at) && at > 0 ? Math.floor(at) : 0;
  return out;
}

/** Write atomically, so the tray never reads half a file. */
export function writePrivacy(privacy, { path = privacyPath() } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(privacy, null, 2));
  renameSync(tmp, path);
}

export const isPaused = (p, now = Date.now()) => typeof p?.paused_until === 'number' && p.paused_until > now;
export const commandsAllowed = (p, now = Date.now()) => !p || (p.remote_commands !== false && !isPaused(p, now));
export const stillsAllowed = (p, now = Date.now()) => !p || (p.stills !== false && !isPaused(p, now));

/** What goes in the check-in: the switches and when they last changed on this PC. No path, no user name. */
export function privacyReport(p) {
  return { autostart: p.autostart, remote_commands: p.remote_commands, stills: p.stills, paused_until: p.paused_until, updated_at: p.updated_at };
}

/**
 * Apply the newest change the owner asked for on Machines (one per Studio may come back; each
 * Studio clears its own once this PC reports an updated_at at or after it). A request older than
 * the PC's last change is already settled and is not applied again.
 */
export function applyPrivacyRequests(local, checkin, now = Date.now()) {
  const asks = (checkin?.studios || []).filter(s => s?.ok && s.privacy_request && typeof s.privacy_request === 'object')
    .map(s => s.privacy_request).filter(r => Number(r.requested_at) > (local.updated_at || 0))
    .sort((a, b) => Number(a.requested_at) - Number(b.requested_at));
  if (!asks.length) return { privacy: local, changed: false };
  const next = { ...local };
  for (const ask of asks) {
    for (const key of SWITCHES) if (typeof ask[key] === 'boolean') next[key] = ask[key];
    if (typeof ask.paused_until === 'number') next.paused_until = ask.paused_until > now ? Math.min(ask.paused_until, now + PAUSE_MAX_MS) : null;
  }
  // Stamp at or after the newest request, so every Studio that asked clears it on the next check-in.
  next.updated_at = Math.max(now, ...asks.map(a => Number(a.requested_at)));
  return { privacy: next, changed: true };
}

const presenceScript = () => join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'presence.mjs');

/** The same sign-in entry install.ps1 writes. */
export function autostartCommand({ node = process.execPath, script = presenceScript() } = {}) {
  return `powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& '${node}' '${script}'"`;
}

/**
 * Add or remove the per-user sign-in entry (Windows only, no administrator rights).
 * Resolves to 'on', 'off', 'unchanged' or 'skipped'.
 */
export function setAutostart(on, { platform = process.platform, run = execFile, command = autostartCommand() } = {}) {
  if (platform !== 'win32') return Promise.resolve('skipped');
  const reg = (args) => new Promise(resolve => run('reg.exe', args, { timeout: 10_000, windowsHide: true }, error => resolve(!error)));
  return reg(['query', RUN_KEY, '/v', RUN_NAME]).then(async present => {
    if (on === present) return 'unchanged';
    const ok = on
      ? await reg(['add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', command, '/f'])
      : await reg(['delete', RUN_KEY, '/v', RUN_NAME, '/f']);
    return ok ? (on ? 'on' : 'off') : 'unchanged';
  });
}

/** Whether the sign-in entry exists (Windows only; null elsewhere or when it cannot be read). */
export function autostartPresent({ platform = process.platform, run = execFile } = {}) {
  if (platform !== 'win32') return Promise.resolve(null);
  return new Promise(resolve => run('reg.exe', ['query', RUN_KEY, '/v', RUN_NAME], { timeout: 10_000, windowsHide: true },
    error => resolve(!error ? true : error.code === 1 ? false : null)));
}

/** For the tray tooltip: how presence is doing, in a few words. */
export function writePresenceStatus(status, { path = statusPath() } = {}) {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(status));
    renameSync(tmp, path);
  } catch { /* the tray shows its last state */ }
}

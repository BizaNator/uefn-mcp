import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyPrivacyRequests, autostartCommand, commandsAllowed, DEFAULT_PRIVACY, PAUSE_MAX_MS, privacyReport, readPrivacy,
  setAutostart, stillsAllowed, writePrivacy,
} from '../src/machine-privacy.js';
import { presenceTick, startMachinePresence, startTray, trayStatus } from '../src/machine-presence.js';

const T0 = Date.parse('2026-12-11T17:00:00Z');

test('a missing or broken privacy file reads as every switch on; a pause is capped at 7 days', () => {
  const dir = mkdtempSync(join(tmpdir(), 'privacy-'));
  const path = join(dir, 'privacy.json');
  assert.deepEqual(readPrivacy({ path, now: T0 }), DEFAULT_PRIVACY);
  writeFileSync(path, '{not json');
  assert.deepEqual(readPrivacy({ path, now: T0 }), DEFAULT_PRIVACY);
  writeFileSync(path, JSON.stringify({ stills: false, remote_commands: 'no', paused_until: T0 + 365 * 86_400_000, updated_at: T0 }));
  const p = readPrivacy({ path, now: T0 });
  assert.equal(p.stills, false);
  assert.equal(p.remote_commands, true, 'only a boolean turns a switch off');
  assert.equal(p.paused_until, T0 + PAUSE_MAX_MS);
  // A pause that has passed reads as none.
  writeFileSync(path, JSON.stringify({ paused_until: T0 - 1 }));
  assert.equal(readPrivacy({ path, now: T0 }).paused_until, null);
  writePrivacy({ ...DEFAULT_PRIVACY, autostart: false, updated_at: T0 }, { path });
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).autostart, false);
  assert.equal(existsSync(`${path}.${process.pid}.tmp`), false);
});

test('commands and pictures stop while off or paused, and the report holds no path', () => {
  const on = { ...DEFAULT_PRIVACY };
  assert.equal(commandsAllowed(on, T0), true);
  assert.equal(stillsAllowed(on, T0), true);
  assert.equal(commandsAllowed({ ...on, remote_commands: false }, T0), false);
  assert.equal(stillsAllowed({ ...on, stills: false }, T0), false);
  const paused = { ...on, paused_until: T0 + 60_000 };
  assert.equal(commandsAllowed(paused, T0), false);
  assert.equal(stillsAllowed(paused, T0), false);
  assert.equal(commandsAllowed(paused, T0 + 60_001), true);
  assert.deepEqual(Object.keys(privacyReport(on)).sort(), ['autostart', 'paused_until', 'remote_commands', 'stills', 'updated_at']);
});

test('the newest Machines request wins, a settled one is not applied twice, and the stamp clears every Studio', () => {
  const local = { ...DEFAULT_PRIVACY, updated_at: T0 };
  const checkin = { studios: [
    { org_id: 'a', ok: true, privacy_request: { stills: false, requested_at: T0 + 10 } },
    { org_id: 'b', ok: true, privacy_request: { stills: true, remote_commands: false, requested_at: T0 + 20 } },
    { org_id: 'c', ok: false, privacy_request: { autostart: false, requested_at: T0 + 30 } },
    { org_id: 'd', ok: true, privacy_request: { autostart: false, requested_at: T0 - 5 } },
  ] };
  const { privacy, changed } = applyPrivacyRequests(local, checkin, T0 + 5);
  assert.equal(changed, true);
  assert.equal(privacy.stills, true);
  assert.equal(privacy.remote_commands, false);
  assert.equal(privacy.autostart, true, 'a refused Studio and a settled request change nothing');
  assert.equal(privacy.updated_at, T0 + 20);
  assert.equal(applyPrivacyRequests(privacy, checkin, T0 + 30).changed, false);
  // A pause and a resume from Machines.
  const paused = applyPrivacyRequests(local, { studios: [{ ok: true, privacy_request: { paused_until: T0 + 3_600_000, requested_at: T0 + 1 } }] }, T0 + 2).privacy;
  assert.equal(paused.paused_until, T0 + 3_600_000);
  const resumed = applyPrivacyRequests(paused, { studios: [{ ok: true, privacy_request: { paused_until: 0, requested_at: T0 + 3 } }] }, T0 + 4).privacy;
  assert.equal(resumed.paused_until, null);
});

test('start at sign-in adds or removes the same per-user entry the installer writes, on Windows only', async () => {
  assert.equal(await setAutostart(true, { platform: 'linux' }), 'skipped');
  const calls = [];
  const reg = present => (file, args, opts, done) => { calls.push(args); done(args[0] === 'query' && !present ? Object.assign(new Error('x'), { code: 1 }) : null); };
  assert.equal(await setAutostart(false, { platform: 'win32', run: reg(true), command: 'cmd' }), 'off');
  assert.deepEqual(calls.at(-1), ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'UEFN-MCP-Presence', '/f']);
  assert.equal(await setAutostart(true, { platform: 'win32', run: reg(false), command: 'cmd' }), 'on');
  assert.deepEqual(calls.at(-1).slice(0, 4), ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'UEFN-MCP-Presence']);
  assert.equal(await setAutostart(true, { platform: 'win32', run: reg(true), command: 'cmd' }), 'unchanged');
  assert.match(autostartCommand({ node: 'C:\\node\\node.exe', script: 'C:\\uefn-mcp\\scripts\\presence.mjs' }),
    /^powershell\.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& 'C:\\node\\node\.exe' 'C:\\uefn-mcp\\scripts\\presence\.mjs'"$/);
});

const tickDeps = (privacy, checkin = { checked_in: 1, studios: [] }) => {
  const calls = [];
  let written = null;
  return {
    calls, written: () => written,
    deps: {
      env: {}, signedIn: async () => true, machineId: 'EROS', checkUefn: async () => true,
      lastRelay: { state: 'running', project_id: 'city', org_id: 'o' },
      superviseRelay: async () => ({ state: 'running', project_id: 'city', org_id: 'o' }),
      hosted: { call: async (name, args) => { calls.push(args); return checkin; } },
      privacy: { read: () => privacy, write: next => { written = next; } },
      now: () => T0,
      takeLaunches: () => { calls.push('launch'); return { state: 'started' }; },
      scheduleStill: () => { calls.push('still'); },
    },
  };
};

test('a tick sends the switches, and runs no command and takes no picture while they are off or paused', async () => {
  const on = tickDeps({ ...DEFAULT_PRIVACY, updated_at: 5 });
  await presenceTick(on.deps);
  assert.deepEqual(on.calls[0].privacy, { autostart: true, remote_commands: true, stills: true, paused_until: null, updated_at: 5 });
  assert.ok(on.calls.includes('launch'));
  const off = tickDeps({ ...DEFAULT_PRIVACY, remote_commands: false, stills: false });
  await presenceTick(off.deps);
  assert.ok(!off.calls.includes('launch'));
  assert.ok(!off.calls.includes('still'));
  const paused = tickDeps({ ...DEFAULT_PRIVACY, paused_until: T0 + 60_000 });
  const result = await presenceTick({ ...paused.deps, takeLaunches: () => { paused.calls.push('launch'); return { state: 'none' }; } });
  assert.ok(!paused.calls.includes('launch') && !paused.calls.includes('still'));
  assert.equal(trayStatus(result, T0).state, 'paused');
});

test('a tick applies the owner\'s Machines request and says so, so presence reports it straight back', async () => {
  const t = tickDeps({ ...DEFAULT_PRIVACY, updated_at: 1 }, { checked_in: 1, studios: [{ ok: true, privacy_request: { remote_commands: false, requested_at: T0 - 10 } }] });
  const result = await presenceTick(t.deps);
  assert.equal(result.privacyChanged, true);
  assert.equal(t.written().remote_commands, false);
  assert.ok(!t.calls.includes('launch'), 'the switch holds from this tick on');
  assert.equal(trayStatus(result, T0).state, 'limited');
});

test('start at sign-in follows a switch flipped in the tray, and a first run reads what the installer left', async () => {
  let stored = { ...DEFAULT_PRIVACY };
  const set = [];
  const privacy = { read: () => stored, write: next => { stored = next; }, autostart: on => { set.push(on); }, autostartPresent: async () => false };
  const stop = await startMachinePresence({ env: {}, lock: { take: () => true, release: () => {} }, signedIn: async () => false,
    hosted: { call: async () => ({}) }, receipts: { pending: () => [] }, log: () => {}, privacy, writeStatus: () => {}, watchPrivacy: false,
    startTray: () => null, notifications: { stop() {} }, intervalMs: 60_000 });
  stop();
  assert.equal(stored.autostart, false, 'installed with -NoBackgroundPresence: reads off, nothing added');
  assert.deepEqual(set, []);
});

test('the tray starts on Windows only, and UEFN_MACHINE_TRAY=0 keeps it off', () => {
  const spawned = [];
  const spawnTray = (file, args) => { spawned.push([file, args]); return { on() {}, unref() {}, kill() {} }; };
  assert.equal(startTray({ platform: 'linux', stateDir: 'x', spawnTray }), null);
  assert.equal(startTray({ platform: 'win32', env: { UEFN_MACHINE_TRAY: '0' }, stateDir: 'x', spawnTray }), null);
  const tray = startTray({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, stateDir: 'C:\\Users\\a\\AppData\\Local\\uefn-mcp', spawnTray });
  assert.ok(tray);
  assert.match(spawned[0][0], /powershell\.exe$/);
  assert.ok(spawned[0][1].includes('-STA'));
  assert.match(spawned[0][1][spawned[0][1].indexOf('-File') + 1], /tray\.ps1$/);
  assert.equal(spawned[0][1][spawned[0][1].indexOf('-ParentPid') + 1], String(process.pid));
});

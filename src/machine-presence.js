// Hands-off machine presence: keep this PC on every Studio's Machines page and keep
// the editor connector up, without anyone running a setup step.
//
// Every 60 seconds (and once at start):
//   1. studio_machine_checkin_all says this PC is on, UEFN open or not, in every
//      Studio of the signed-in account (the server enrolls this credential where needed).
//   2. The editor connector is (re)started when a UEFN project is open and none is
//      running, and restarted when a different project is open. It used to try once at
//      client start only, so a PC whose UEFN opened later never connected.
//
// Only one process per Windows user does this: the background task at sign-in, or an
// agent app's stdio client when no background process holds the lock. Nothing runs
// before a hosted sign-in exists: a tick never opens the browser.
//   3. When a person in the Portal or an agent of this account sent this PC a command (open,
//      close, p4 sync with the editor closed, or sync and reopen), the check-in answer says so
//      once; src/machine-launch.js runs it with the local launcher and p4 and reports each step.
//   4. A verified, unlocked UEFN project can send an editor-window picture to its own
//      Studio at that Studio's interval (src/machine-stills.js).
//   5. Owner-enabled Studio notices use the same authenticated check-in and local Windows
//      submission receipts (src/studio-notify.js). Opt out: UEFN_STUDIO_NOTIFY=0.
//   6. The PC owner's privacy switches (src/machine-privacy.js): start at sign-in, remote
//      commands, timed pictures, pause. Read every tick, sent in the check-in, applied from a
//      Machines request; set from the tray icon (scripts/tray.ps1). Tray opt out: UEFN_MACHINE_TRAY=0.
// Opt out: UEFN_MACHINE_PRESENCE=0 (all parts), UEFN_HOSTED_EDITOR_RELAY=0 (connector and pictures),
// UEFN_MACHINE_STILLS=0 (pictures only).
// Sends no IP address, user name or file path.
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rememberSharedOperatorPC } from './operator-seat.js';
import { createMachineCommandReceipts } from './machine-command-receipts.js';
import { applyPrivacyRequests, autostartPresent, commandsAllowed, isPaused, privacyPath, privacyReport, readPrivacy, setAutostart, stillsAllowed, writePresenceStatus, writePrivacy } from './machine-privacy.js';

export const PRESENCE_INTERVAL_MS = 60_000;

const lockPath = (env = process.env) => join(env.LOCALAPPDATA || tmpdir(), 'uefn-mcp', 'presence.lock');

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/** Take the per-user presence lock. True when this process holds it. A stale lock (dead pid) is taken over. */
export function takePresenceLock({ path = lockPath(), pid = process.pid, isAlive = alive } = {}) {
  try { mkdirSync(join(path, '..'), { recursive: true }); } catch { /* the open below reports it */ }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx');
      writeFileSync(fd, String(pid));
      closeSync(fd);
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') return false;
      const held = Number(String(safeRead(path)).trim());
      if (held === pid) return true;
      if (held && isAlive(held)) return false;
      try { unlinkSync(path); } catch { return false; }
    }
  }
  return false;
}

export function releasePresenceLock({ path = lockPath(), pid = process.pid } = {}) {
  if (Number(String(safeRead(path)).trim()) === pid) { try { unlinkSync(path); } catch { /* gone */ } }
}

function safeRead(path) { try { return readFileSync(path, 'utf8'); } catch { return ''; } }

/** True when a UEFN editor process runs on this PC (Windows only; false elsewhere). */
export function uefnRunning({ platform = process.platform, run = execFile } = {}) {
  if (platform !== 'win32') return Promise.resolve(false);
  return new Promise(resolve => {
    run('tasklist', ['/FI', 'IMAGENAME eq UnrealEditorFortnite-Win64-Shipping.exe', '/NH', '/FO', 'CSV'], { timeout: 10_000, windowsHide: true },
      (error, stdout) => resolve(!error && /UnrealEditorFortnite/i.test(String(stdout))));
  });
}

/**
 * One presence tick. deps (all optional) exist for tests: signedIn, hosted, checkUefn,
 * superviseRelay, machineId, version, env.
 */
export async function presenceTick(deps = {}) {
  const env = deps.env || process.env;
  if (env.UEFN_MACHINE_PRESENCE === '0') return { state: 'disabled' };
  if (!(await deps.signedIn())) {
    deps.notifications?.stop?.();
    return { state: 'not_signed_in' };
  }
  const machine_id = deps.machineId || env.UEFN_HOSTED_MACHINE_ID || hostname();
  const before = deps.lastRelay || null;
  const running = before?.state === 'running' || await deps.checkUefn();
  // The check-in goes first and never waits on the editor connector: a PC with UEFN
  // closed, or a connector that is reconnecting, still shows on Machines.
  let checkin;
  let commandContext;
  // The owner's switches on this PC, as the tray or the last Machines request left them.
  let privacy = deps.privacy ? deps.privacy.read() : null;
  try {
    const args = {
      machine_id, label: machine_id.slice(0, 80), client_version: deps.version || '',
      uefn_running: running, ...(before?.state === 'running' && before.project_id ? { project_id: String(before.project_id).slice(0, 63) } : {}),
      ...(privacy ? { privacy: privacyReport(privacy) } : {}),
    };
    if (deps.hosted.checkInMachine) {
      let replayPending = false;
      try { replayPending = Boolean(deps.receipts?.pending().length); } catch { /* Check-in itself needs no local receipt file. */ }
      ({ checkin, ...commandContext } = await deps.hosted.checkInMachine(args, { replayPending, notifications: deps.notifications }));
      rememberSharedOperatorPC({ endpoint: commandContext.ownerEndpoint, machineId: machine_id, checkin });
    } else {
      checkin = await deps.hosted.call('studio_machine_checkin_all', args);
    }
  } catch (error) {
    checkin = { error: String(error?.message || error).slice(0, 200) };
  }
  // A change the owner asked for on Machines: apply it here; the next check-in reports it back.
  let privacyChanged = false;
  if (deps.privacy && privacy && !checkin?.error) {
    const applied = applyPrivacyRequests(privacy, checkin, deps.now?.() ?? Date.now());
    if (applied.changed) {
      try {
        deps.privacy.write(applied.privacy);
        privacy = applied.privacy;
        privacyChanged = true;
      } catch { /* the request stays pending in the Studio and is tried again next minute */ }
    }
  }
  const now = deps.now?.() ?? Date.now();
  // Studio notifications new since this PC's last check-in: one toast each.
  // A command for this PC (open, close, sync, sync_reopen): start it in the background.
  // Remote commands run when the server hands one out, unless this PC opts out (UEFN_MACHINE_COMMANDS=0).
  // Off or paused on this PC: no command runs, whatever an older Studio sends.
  const launch = deps.takeLaunches && !checkin?.error && env.UEFN_MACHINE_COMMANDS !== '0' && commandsAllowed(privacy, now) ? deps.takeLaunches(checkin, commandContext) : null;
  // One reconnect loop: this supervisor, once a minute, only while UEFN runs.
  const relay = running
    ? await deps.superviseRelay().catch(error => ({ state: 'error', error: String(error?.message || error).slice(0, 200) }))
    : { state: 'uefn_closed' };
  // Wait for a check-in that announced this same canonical project before
  // scheduling a picture. Capture/upload never owns the presence tick.
  if (before?.state === 'running' && relay?.state === 'running'
    && before.project_id === relay.project_id && before.org_id === relay.org_id
    && (!launch || launch.state === 'none') && stillsAllowed(privacy, now)) {
    deps.scheduleStill?.({ checkin, relay, machine_id, matchesRegistration: commandContext?.matchesRegistration,
      identifyStillProject: commandContext?.identifyStillProject, sendStill: commandContext?.sendStill });
  }
  return { state: 'ok', machine_id, relay, checkin, ...(launch && launch.state !== 'none' ? { launch: launch.state } : {}),
    ...(privacy ? { privacy } : {}), ...(privacyChanged ? { privacyChanged: true } : {}) };
}

/** Start presence in this process when it can hold the lock. Returns a stop function, or null. */
export async function startMachinePresence(deps = {}) {
  const env = deps.env || process.env;
  if (env.UEFN_MACHINE_PRESENCE === '0') return null;
  const lock = deps.lock || { take: () => takePresenceLock(), release: () => releasePresenceLock() };
  if (!lock.take()) return null;
  const { superviseEditorRelay, withTimedEditor } = await import('./editor-hosted-relay.js');
  const { takeCommands } = await import('./machine-launch.js');
  const { PlaytestHostedClient } = await import('./playtest-hosted.js');
  const { resolveHostedAccessToken } = await import('./hosted-mcp-client.js');
  const { createStillUploader, captureEditorStill } = await import('./machine-stills.js');
  const hosted = deps.hosted || new PlaytestHostedClient();
  const receipts = deps.receipts || createMachineCommandReceipts({
    path: join(env.LOCALAPPDATA || homedir(), 'uefn-mcp', 'machine-command-receipts.json'),
  });
  const signedIn = deps.signedIn || (async () => {
    try { return (await resolveHostedAccessToken({ oauth: { interactive: false } }))?.ok === true; } catch { return false; }
  });
  let version = '';
  try { version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || ''; } catch { /* unknown */ }
  const log = deps.log || (line => { try { process.stderr.write(`[uefn-mcp presence] ${line}\n`); } catch { /* ignore */ } });
  const uploadStill = deps.uploadStill || createStillUploader({ env,
    capture: (routing, matchesRegistration, identifyStillProject, permitted) => withTimedEditor(routing, matchesRegistration, identifyStillProject,
      async timedEditor => {
        const { captureWindow } = await import('./window-capture.js');
        if (!permitted()) throw new Error('timed_editor_cancelled');
        return captureEditorStill(captureWindow, timedEditor);
      }) });
  const { createStudioNotifications } = await import('./studio-notify.js');
  const notifications = deps.notifications || createStudioNotifications({
    dir: join(env.LOCALAPPDATA || homedir(), 'uefn-mcp', 'studio-notice-receipts'), env, diagnostic: log,
  });
  // The owner's switches live in one file per PC user; the tray icon writes it, so does an applied Machines request.
  const privacy = deps.privacy || {
    read: () => readPrivacy({ path: privacyPath(env) }),
    write: next => writePrivacy(next, { path: privacyPath(env) }),
    autostart: on => setAutostart(on),
    autostartPresent: () => autostartPresent(),
  };
  // First run with no switch ever changed: start-at-sign-in reads as whatever the installer left
  // (-NoBackgroundPresence means off), so the first report is true and nothing is added behind anyone's back.
  try {
    const first = privacy.read();
    if (!first.updated_at) {
      const present = await privacy.autostartPresent?.();
      if (typeof present === 'boolean' && present !== first.autostart) privacy.write({ ...first, autostart: present });
    }
  } catch { /* switches read on */ }
  let lastAutostart = (() => { try { return privacy.read().autostart; } catch { return true; } })();
  // Only the Windows tray reads the status file.
  const status = deps.writeStatus || (process.platform !== 'win32' ? () => {} : value => writePresenceStatus(value, { path: join(env.LOCALAPPDATA || homedir(), 'uefn-mcp', 'presence-status.json') }));
  let last = '';
  let lastRelay = null;
  let busy = false;
  let generation = 0;
  let stopped = false;
  let stillState = '';
  const tick = async () => {
    if (busy) return { state: 'busy' }; // a slow minute never stacks a second pass
    busy = true;
    const tickGeneration = ++generation;
    const scheduleStill = input => {
      void uploadStill({ ...input, current: () => !stopped && generation === tickGeneration })
        .then(({ state }) => {
          if (!['busy', 'waiting_retry'].includes(state) && state !== stillState) {
            stillState = state;
            if (state === 'capture_failed' || state === 'upload_failed') log(`stills=${state}`);
          }
        }).catch(() => log('stills=error'));
    };
    const result = await presenceTick({ ...deps, env, hosted, receipts, signedIn, version, lastRelay, scheduleStill, notifications, privacy, checkUefn: deps.checkUefn || (() => uefnRunning()), superviseRelay: deps.superviseRelay || superviseEditorRelay,
      takeLaunches: deps.takeLaunches || ((answer, context) => takeCommands(answer, {
        ...context, hosted, receipts, uefnRunning: () => uefnRunning(),
        launch: async opts => (await import('./launch-editor.js')).launchEditor(opts),
      })) })
      .catch(error => ({ state: 'error', error: String(error?.message || error) }))
      .finally(() => { busy = false; });
    if (result.relay) lastRelay = result.relay;
    const line = `${result.state}${result.relay?.state ? ` relay=${result.relay.state}` : ''}${result.checkin?.error ? ` checkin_error=${result.checkin.error}` : result.checkin?.checked_in != null ? ` studios=${result.checkin.checked_in}` : ''}`;
    if (line !== last) { log(line); last = line; }
    status(trayStatus(result));
    // Start at sign-in switched in the tray or on Machines: add or remove the sign-in entry once.
    if (result.privacy && result.privacy.autostart !== lastAutostart) {
      lastAutostart = result.privacy.autostart;
      await Promise.resolve(privacy.autostart?.(lastAutostart)).catch(() => {});
    }
    // An applied Machines request is reported back now, not a minute later.
    if (result.privacyChanged && !stopped) setTimeout(() => { void tick(); }, 2_000).unref?.();
    return result;
  };
  await tick();
  const timer = setInterval(() => { void tick(); }, deps.intervalMs || PRESENCE_INTERVAL_MS);
  timer.unref?.();
  // A switch flipped in the tray reaches the Studios within a few seconds, not at the next minute.
  const privacyFile = privacyPath(env);
  let lastStamp = privacy.read().updated_at;
  const watch = deps.watchPrivacy === false ? null : setInterval(() => {
    let stamp;
    try { stamp = privacy.read().updated_at; } catch { return; }
    if (stamp !== lastStamp) { lastStamp = stamp; void tick(); }
  }, 2_000);
  watch?.unref?.();
  const tray = deps.startTray ? deps.startTray() : startTray({ env, stateDir: join(privacyFile, '..') });
  const stop = () => { stopped = true; clearInterval(timer); if (watch) clearInterval(watch); tray?.stop?.(); notifications.stop?.(); lock.release(); };
  process.once?.('exit', stop);
  return stop;
}

/** A few words for the tray tooltip and icon colour. */
export function trayStatus(result, now = Date.now()) {
  const p = result?.privacy;
  const studios = result?.checkin?.checked_in;
  const state = result?.state === 'not_signed_in' ? 'signed_out'
    : result?.state !== 'ok' || result?.checkin?.error ? 'trouble'
    : p && isPaused(p, now) ? 'paused'
    : p && (!p.remote_commands || !p.stills) ? 'limited' : 'ok';
  return { state, studios: typeof studios === 'number' ? studios : null, uefn: result?.relay?.state === 'running', at: now };
}

/**
 * The Windows tray icon (scripts/tray.ps1): status, Open Machines, the three switches, pause and resume.
 * It ends with this process. Windows only; UEFN_MACHINE_TRAY=0 keeps it off (some company antivirus flags
 * hidden PowerShell windows).
 */
export function startTray({ env = process.env, platform = process.platform, stateDir, spawnTray } = {}) {
  if (platform !== 'win32' || env.UEFN_MACHINE_TRAY === '0') return null;
  try {
    const script = fileURLToPath(new URL('../scripts/tray.ps1', import.meta.url));
    const powershell = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const args = ['-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-ParentPid', String(process.pid), '-StateDir', stateDir];
    const child = (spawnTray || spawn)(powershell, args, { windowsHide: true, stdio: 'ignore', detached: false });
    child.on?.('error', () => {});
    child.unref?.();
    return { stop: () => { try { child.kill(); } catch { /* gone */ } } };
  } catch { return null; }
}

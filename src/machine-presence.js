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
//   6. While a verified project is open, the new errors, warnings and known-problem lines of
//      the editor log ride on the check-in to that project's Studio (src/editor-log-stream.js).
//      Opt out: UEFN_EDITOR_LOG_STREAM=0; the PC owner's pause stops it too.
// Opt out: UEFN_MACHINE_PRESENCE=0 (all parts), UEFN_HOSTED_EDITOR_RELAY=0 (connector and pictures),
// UEFN_MACHINE_STILLS=0 (pictures only).
// Sends no IP address, user name or file path.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { rememberSharedOperatorPC } from './operator-seat.js';
import { createMachineCommandReceipts } from './machine-command-receipts.js';
import { captureDiagnostic, relayDiagnostic } from './presence-diagnostics.js';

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

// Transfer a live lock without making it available to a third resident.
export function transferPresenceLock(from, to, { path = lockPath() } = {}) {
  if (![from, to].every(pid => Number.isSafeInteger(pid) && pid > 0) || Number(safeRead(path)) !== from) return false;
  const next = `${path}.${process.pid}.handoff`;
  try {
    writeFileSync(next, String(to), { flag: 'wx' });
    renameSync(next, path);
    return true;
  } catch {
    try { unlinkSync(next); } catch { /* unavailable */ }
    return false;
  }
}

function safeRead(path) { try { return readFileSync(path, 'utf8'); } catch { return ''; } }

async function verifyLogBeforeCheckin(verify) {
  let timer;
  try {
    return await Promise.race([verify(), new Promise(resolve => { timer = setTimeout(() => resolve(false), 3_000); })]);
  } finally { clearTimeout(timer); }
}

/** Report unknown when Windows fails to return a complete process census. */
export function probeUefnRunning({ platform = process.platform, run = execFile, complete = true } = {}) {
  if (platform !== 'win32') return Promise.resolve(false);
  return new Promise(resolve => {
    const args = complete ? ['/NH', '/FO', 'CSV']
      : ['/FI', 'IMAGENAME eq UnrealEditorFortnite-Win64-Shipping.exe', '/NH', '/FO', 'CSV'];
    run('tasklist', args, { timeout: 10_000, windowsHide: true }, (error, stdout) => {
      const rows = String(stdout || '').split(/\r?\n/).map(row => row.trim()).filter(Boolean);
      if (!error && rows.some(row => /^"UnrealEditorFortnite[^"]*"/i.test(row))) return resolve(true);
      const valid = !error && rows.length && rows.every(row => /^"[^"]+","[\d,.]+",/.test(row));
      resolve(valid ? false : null);
    });
  });
}

/** Existing local command and maintenance callers choose how to handle unknown. */
export async function uefnRunning({ failClosed = false, ...options } = {}) {
  return (await probeUefnRunning({ ...options, complete: failClosed })) ?? failClosed;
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
    deps.privacy?.stop?.();
    deps.editorLog?.suspend();
    deps.health?.suspend?.();
    return { state: 'not_signed_in' };
  }
  const machine_id = deps.machineId || env.UEFN_HOSTED_MACHINE_ID || hostname();
  const before = deps.lastRelay || null;
  let observed;
  try { observed = await deps.checkUefn(); } catch { /* Retain the last observation if the probe failed. */ }
  // The hosted boolean has no unknown value. Reserve false for a verified closure;
  // use the last observation only to preserve ordinary connector supervision during a failed probe.
  const running = observed !== false;
  const supervise = observed ?? deps.lastUefnRunning ?? (before?.state === 'running');
  const currentRelay = supervise && before?.state === 'running' && !before.stop_requested ? before : null;
  if (observed === false) deps.retireClosedRelay?.();
  // The check-in goes first and never waits on the editor connector: a PC with UEFN
  // closed, or a connector that is reconnecting, still shows on Machines.
  let checkin;
  let commandContext;
  try {
    const args = {
      machine_id, label: machine_id.slice(0, 80), client_version: deps.version || '',
      uefn_running: running, ...(currentRelay?.project_id ? { project_id: String(currentRelay.project_id).slice(0, 63) } : {}),
    };
    const routing = currentRelay?.engine === 'uefn' && currentRelay.org_id && args.project_id && currentRelay.machine_id === machine_id
      ? { machine_id, org_id: currentRelay.org_id, project_id: args.project_id } : null;
    if (!routing || env.UEFN_EDITOR_LOG_STREAM === '0' || deps.privacy?.allowed('capabilities') === false) deps.editorLog?.suspend();
    if (deps.hosted.checkInMachine) {
      let replayPending = false;
      try { replayPending = Boolean(deps.receipts?.pending().length); } catch { /* Check-in itself needs no local receipt file. */ }
      const editorLog = routing && env.UEFN_EDITOR_LOG_STREAM !== '0' && deps.editorLog && deps.editorLogAuthority ? {
        prepare: async matchesRegistration => {
          try {
            const authority = await deps.editorLogAuthority(routing, matchesRegistration);
            if (!authority) { deps.editorLog.suspend(); return undefined; }
            const field = deps.editorLog.prepare(authority);
            if (field && await verifyLogBeforeCheckin(authority.verify)) return field;
            if (field) deps.editorLog.suspend();
          } catch { deps.editorLog.suspend(); }
        },
        accept: deps.editorLog.accept,
        suspend: deps.editorLog.suspend,
      } : undefined;
      ({ checkin, ...commandContext } = await deps.hosted.checkInMachine(args, { replayPending, notifications: deps.notifications, privacy: deps.privacy, capabilityReport: deps.capabilities, editorLog, healthReport: deps.health, liveView: Boolean(deps.liveView) }));
      try { deps.liveView?.(commandContext.liveSession); } catch { /* A live view hand-off never breaks presence. */ }
      rememberSharedOperatorPC({ endpoint: commandContext.ownerEndpoint, machineId: machine_id, checkin });
    } else {
      checkin = await deps.hosted.call('studio_machine_checkin_all', args);
    }
  } catch (error) {
    checkin = { error: String(error?.message || error).slice(0, 200) };
  }
  // Studio notifications new since this PC's last check-in: one toast each.
  // A command for this PC (open, close, sync, sync_reopen, restart): start it in the background.
  // Remote commands run when the server hands one out, unless this PC opts out (UEFN_MACHINE_COMMANDS=0).
  const launch = deps.takeLaunches && !checkin?.error && env.UEFN_MACHINE_COMMANDS !== '0' &&
    (deps.privacy?.allowed('remote_commands') ?? true) ? deps.takeLaunches(checkin, commandContext) : null;
  // One reconnect loop: this supervisor, once a minute, only while UEFN runs.
  const relay = supervise
    ? await deps.superviseRelay().catch(error => ({ state: 'error', error: relayDiagnostic(error) }))
    : { state: observed === false ? 'uefn_closed' : 'uefn_unknown' };
  // Wait for a check-in that announced this same canonical project before
  // scheduling a picture. Capture/upload never owns the presence tick.
  if (currentRelay && relay?.state === 'running'
    && currentRelay.project_id === relay.project_id && currentRelay.org_id === relay.org_id
    && (!launch || launch.state === 'none') && (deps.privacy?.allowed('stills') ?? true)) {
    deps.scheduleStill?.({ checkin, relay, machine_id, matchesRegistration: commandContext?.matchesRegistration,
      identifyStillProject: commandContext?.identifyStillProject, sendStill: commandContext?.sendStill });
  }
  return { state: 'ok', machine_id, uefn_running: running, uefn_observed: observed ?? null, relay, checkin, ...(launch && launch.state !== 'none' ? { launch: launch.state } : {}) };
}

/** Start presence in this process when it can hold the lock. Returns a stop function, or null. */
export async function startMachinePresence(deps = {}) {
  const env = deps.env || process.env;
  if (env.UEFN_MACHINE_PRESENCE === '0') return null;
  const lock = deps.lock || { take: () => takePresenceLock(), release: () => releasePresenceLock() };
  if (!deps.beforeAcquire && !lock.take()) return null;
  const { superviseEditorRelay, withTimedEditor, relayIdleForPresenceUpdate, parkEditorRelayForDesktopMaintenance, retireClosedEditorRelay, localEditorLogAuthority } =
    await import('./editor-hosted-relay.js');
  const { takeCommands, machineCommandRunning } = await import('./machine-launch.js');
  const { PlaytestHostedClient } = await import('./playtest-hosted.js');
  const { resolveHostedAccessToken } = await import('./hosted-mcp-client.js');
  const { createStillUploader, captureEditorStill } = await import('./machine-stills.js');
  const { createMachineCapabilityReport } = await import('./machine-capabilities.js');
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
  const { createMachinePrivacy, startPrivacyTray } = await import('./machine-privacy.js');
  const notifications = deps.notifications || createStudioNotifications({
    dir: join(env.LOCALAPPDATA || homedir(), 'uefn-mcp', 'studio-notice-receipts'), env, diagnostic: log,
  });
  const privacyRoot = join(env.LOCALAPPDATA || homedir(), 'uefn-mcp');
  // The standby process imports the installed modules before advertising it can take custody.
  if (deps.beforeAcquire) {
    await deps.beforeAcquire();
    if (!lock.take()) return null;
  }
  await deps.beforeActivate?.();
  let tray;
  if (deps.tray !== false && env.UEFN_MACHINE_TRAY !== '0') {
    try { tray = startPrivacyTray({ dir: join(privacyRoot, 'machine-privacy-tray'), env }); } catch { log('privacy_tray_unavailable'); }
  }
  const privacy = deps.privacy || createMachinePrivacy({
    dir: join(privacyRoot, 'machine-privacy'), env, diagnostic: log, tray,
  });
  const capabilities = deps.capabilities || createMachineCapabilityReport({ env });
  const { createMachineHealthReport } = await import('./machine-health.js');
  const health = deps.health === undefined ? createMachineHealthReport({ env }) : deps.health;
  const { createEditorLogStream, createEditorLogDelivery } = await import('./editor-log-stream.js');
  const logStream = deps.logStream === undefined ? createEditorLogStream() : deps.logStream;
  const editorLog = createEditorLogDelivery(logStream, { env });
  const editorLogAuthority = deps.editorLogAuthority || localEditorLogAuthority;
  // Live view: only the desktop app streams. A waiting session is handed to it as one short-lived file.
  const liveView = deps.liveView !== undefined ? deps.liveView
    : env.UEFN_MACHINE_TRAY === 'app' && env.UEFN_DESKTOP_LIVE_VIEW === '1' ? session => {
      if (!session?.ticket || !session.session_id) return;
      const path = join(privacyRoot, 'live-session.json');
      const next = path + '.' + process.pid + '.tmp';
      writeFileSync(next, JSON.stringify({ ...session, written_at: Date.now() }));
      renameSync(next, path);
    } : undefined;
  let last = '';
  let lastRelay = null;
  let lastUefnRunning;
  let busy = false;
  let updatePaused = false;
  let stillWork = 0;
  let commandReports = 0;
  let generation = 0;
  let stopped = false;
  let lastStill = '';
  const logStill = ({ state, reason }) => {
    // Busy, cadence, and retry waits are normal. Keep the last actionable
    // outcome across those ticks so an unchanged failure stays one line.
    if (stopped || !['disabled', 'not_routed', 'capture_failed', 'upload_failed', 'uploaded', 'error'].includes(state)) return;
    const line = 'stills=' + state + (state === 'capture_failed' ? ' reason=' + captureDiagnostic(reason) : '');
    if (line === lastStill) return;
    lastStill = line;
    log(line);
  };
  const tick = async () => {
    if (busy || updatePaused || stopped) return { state: 'busy' }; // a slow minute never stacks a second pass
    busy = true;
    const tickGeneration = ++generation;
    const scheduleStill = input => {
      stillWork++;
      void Promise.resolve().then(() => uploadStill({ ...input, current: () => !stopped && generation === tickGeneration && privacy.allowed('stills') }))
        .then(logStill, () => logStill({ state: 'error' })).finally(() => { stillWork--; });
    };
    const result = await presenceTick({ ...deps, env, hosted, receipts, signedIn, version, lastRelay, lastUefnRunning, scheduleStill, notifications, privacy, capabilities, health, editorLog, editorLogAuthority, liveView, checkUefn: deps.checkUefn || probeUefnRunning, superviseRelay: deps.superviseRelay || superviseEditorRelay,
      retireClosedRelay: deps.retireClosedRelay || retireClosedEditorRelay,
      takeLaunches: (answer, context) => {
        const dispatch = deps.takeLaunches || ((data, binding) => takeCommands(data, {
          ...binding, hosted, receipts, uefnRunning, probeUefnRunning,
          launch: async opts => (await import('./launch-editor.js')).launchEditor(opts),
        }));
        const command = dispatch(answer, context);
        if (command?.done) {
          commandReports++;
          void Promise.resolve(command.done).catch(() => {}).finally(() => { commandReports--; });
        }
        return command;
      } })
      .catch(error => ({ state: 'error', error: String(error?.message || error) }))
      .finally(() => { busy = false; });
    if (stopped) return result;
    if (result.relay) lastRelay = result.relay;
    if (typeof result.uefn_observed === 'boolean') lastUefnRunning = result.uefn_observed;
    tray?.status(result.state==='ok' && result.checkin?.error ? 'trouble' : result.state, result.checkin?.checked_in);
    const relayState = result.relay?.state;
    const knownRelayState = ['uefn_closed', 'uefn_unknown', 'disabled', 'stopped_by_operator', 'starting', 'no_project_open',
      'running', 'switching_project', 'failed', 'error', 'stopped'].includes(relayState) ? relayState : null;
    const relayReason = result.relay?.error ? ' reason=' + relayDiagnostic(result.relay.error) : '';
    const checkedIn = result.checkin?.checked_in;
    const checkinStatus = result.checkin?.error ? ' checkin_error' : Number.isSafeInteger(checkedIn) && checkedIn >= 0 ? ' studios=' + checkedIn : '';
    const line = result.state + (knownRelayState ? ' relay=' + knownRelayState + relayReason : '') + checkinStatus;
    if (line !== last) { log(line); last = line; }
    return result;
  };
  await tick();
  const timer = setInterval(() => { void tick(); }, deps.intervalMs || PRESENCE_INTERVAL_MS);
  timer.unref?.();
  const stop = () => { stopped = true; clearInterval(timer); notifications.stop?.(); privacy.stop?.(); health?.suspend?.(); tray?.stop(); lock.release(); };
  const verifyClosed = deps.confirmEditorClosed || (async () => !await uefnRunning({ failClosed: true }));
  const presenceIdle = () => !stopped && !busy && !stillWork && !commandReports &&
    !machineCommandRunning() && !receipts.pending().length;
  const maintenanceIdle = () => presenceIdle() && relayIdleForPresenceUpdate();
  stop.recheckUpdateIdle = async () => updatePaused && maintenanceIdle() && await verifyClosed();
  stop.parkForDesktopMaintenance = () => {
    if (updatePaused || !presenceIdle() || !parkEditorRelayForDesktopMaintenance()) return false;
    updatePaused = true;
    return true;
  };
  stop.parkForUpdate = async () => {
    if (updatePaused || !maintenanceIdle()) return false;
    updatePaused = true;
    try {
      if (await stop.recheckUpdateIdle()) return true;
    } catch { /* Unknown editor state leaves the resident running. */ }
    updatePaused = false;
    return false;
  };
  stop.resumeAfterUpdate = () => { updatePaused = false; };
  process.once?.('exit', stop);
  return stop;
}

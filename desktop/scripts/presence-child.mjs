// Local pipe between the desktop app and its own bundled presence process.
import { createInterface } from 'node:readline';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function handleControl(stop, operation, beforeStop = () => {}) {
  if (operation === 'resume') {
    stop.resumeAfterUpdate?.();
    return true;
  }
  if (operation === 'park') return (await stop.parkForUpdate?.()) === true;
  if (operation === 'stop' && (await stop.recheckUpdateIdle?.()) === true) {
    beforeStop();
    stop();
    return true;
  }
  return false;
}

const dataDir = (env = process.env) => join(env.LOCALAPPDATA || homedir(), 'uefn-mcp');
/** Agents read this through client_status: the app will save and close UEFN at `deadline_ms`. */
export const noticeFile = env => join(dataDir(env), 'update-notice.json');
/** What the save-and-close reached. Optional failure reason is a fixed local diagnostic. */
export const closeFile = env => join(dataDir(env), 'desktop-update-close.json');
/** The project that was open when the update closed UEFN, reopened once after the app restarts. */
export const reopenFile = env => join(dataDir(env), 'desktop-update-reopen.json');
const admissionFile = env => join(dataDir(env), 'desktop-update-admission.json');
const SAVE_RETRY_MS = 15 * 60_000;

function writeJson(path, value) {
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path + '.tmp', JSON.stringify(value));
  renameSync(path + '.tmp', path);
}

/** The .uefnproject of the running editor, read from its command line. */
export function openProjectFile({ run = execFile, platform = process.platform } = {}) {
  if (platform !== 'win32') return Promise.resolve('');
  return new Promise(done => {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name LIKE 'UnrealEditorFortnite%'\" | ForEach-Object { $_.CommandLine }"],
    { timeout: 20_000, windowsHide: true }, (error, stdout) => {
      done(error ? '' : (/([A-Za-z]:[\\/][^"\r\n]*?\.uefnproject)/i.exec(String(stdout)) || [])[1] || '');
    });
  });
}

async function ownEditorRuntime() {
  const { CONFIG } = await import(pathToFileURL(resolve('src/config.js')));
  const { readEditorPortRuntime } = await import(pathToFileURL(resolve('src/editor-execution-guard.js')));
  return readEditorPortRuntime('127.0.0.1', CONFIG.relay.port);
}

async function holdEditorRuntime(id, operation) {
  const { acquireEditorRuntimeMutex, withEditorRuntimeLock } =
    await import(pathToFileURL(resolve('src/editor-runtime-lock.js')));
  return withEditorRuntimeLock(id, operation, { acquire: runtime => acquireEditorRuntimeMutex(runtime, { waitMs: 0 }) });
}

/**
 * Save everything that is unsaved and close UEFN the normal way. Work is never thrown away: when
 * the save cannot run and UEFN asks about unsaved work, the close fails and the update waits.
 */
export async function saveAndClose(deps = {}) {
  const env = deps.env || process.env;
  // Failure reasons are fixed below; lifecycle error text never enters this receipt.
  const report = (state, note, reason) => writeJson(closeFile(env), {
    id: deps.id, state, note: note || '', at: Date.now(), ...(reason ? { reason } : {}),
  });
  let awaitingRuntimeLock = false;
  report('running');
  try {
    const running = deps.uefnRunning || (await import(pathToFileURL(resolve('src/machine-presence.js')))).uefnRunning;
    if (!await running({ failClosed: true })) {
      report('closed');
      return true;
    }
    const projectFile = await (deps.openProjectFile || openProjectFile)();
    if (!projectFile) return report('failed', 'Could not tell which project UEFN has open.', 'project_unverified');
    const launch = deps.launchEditor || (await import(pathToFileURL(resolve('src/launch-editor.js')))).launchEditor;
    const readRuntime = deps.readRuntime || ownEditorRuntime;
    const runtime = await readRuntime();
    if (!runtime) return report('failed', 'The current editor lifetime could not be verified.', 'runtime_unverified');
    const update = deps.update;
    const retry = update?.retry;
    const same = retry?.runtime === runtime.id && retry.projectFile === projectFile &&
      retry.version === update?.version && retry.attempt !== deps.id;
    const elapsed = same ? update.monotonic() - retry.at : Infinity;
    if (same && elapsed >= 0 && elapsed < SAVE_RETRY_MS) {
      return report('failed', 'The confirmed save failure is waiting for its 15-minute retry.', 'save_retry_wait');
    }
    // Block ordinary editor tools for this exact runtime until save and close finish.
    let blockedReason;
    awaitingRuntimeLock = true;
    const closed = await (deps.holdRuntime || holdEditorRuntime)(runtime.id, async () => {
      awaitingRuntimeLock = false;
      const observed = await readRuntime();
      if (observed?.id !== runtime.id) {
        blockedReason = observed?.id ? 'runtime_changed' : 'runtime_unverified';
        return null;
      }
      if (update && !update.valid()) {
        blockedReason = 'admission_invalidated';
        return null;
      }
      const recovery = update && {
        desktopUpdateRecovery: true,
        secondDesktopSaveFailure: same && elapsed >= SAVE_RETRY_MS && elapsed <= 2 * 60 * 60_000,
        desktopUpdateAttempt: deps.id,
        desktopUpdateVersion: update.version,
      };
      if (recovery) writeJson(admissionFile(env), {
        attempt: deps.id, version: update.version, pid: runtime.pid, fileTime: runtime.fileTime,
        expires: Date.now() + 7 * 60_000,
      });
      try {
        return await launch({ projectPath: projectFile, action: 'close', saveBeforeClose: true,
          allowSavedHungClose: true, expectedEditorPid: runtime.pid, expectedStartFileTime: runtime.fileTime,
          useScheduledTask: false, ...recovery });
      } finally {
        if (recovery) rmSync(admissionFile(env), { force: true });
      }
    });
    if (!closed?.ok || closed.closed !== true) {
      if (update && closed?.status === 'save_failed_responsive' && closed.uncertain === false) {
        update.record({ runtime: runtime.id, projectFile, version: update.version, attempt: deps.id, at: update.monotonic() });
        return report('failed', 'UEFN rejected the save. A second confirmed failure may close it and lose unsaved changes.', 'save_failed_responsive');
      }
      update?.record(undefined);
      const reason = blockedReason ?? (closed?.uncertain === false && closed.status !== 'outcome_unknown_do_not_retry'
        ? (closed.status === 'save_failed_responsive' ? 'save_failed_responsive' : 'refused')
        : 'outcome_unknown_do_not_retry');
      return report('failed', 'The exact UEFN project could not be saved and closed safely.', reason);
    }
    update?.record(undefined);
    writeJson(reopenFile(env), { id: deps.id, projectFile, at: Date.now(), version: null });
    report('closed');
    return true;
  } catch (error) {
    const reason = awaitingRuntimeLock && error?.message === 'editor_runtime_busy'
      ? 'editor_runtime_busy' : 'outcome_unknown_do_not_retry';
    report('failed', 'UEFN could not be closed.', reason);
  }
}

/** After the updated app starts: open the project the update closed, once. */
export async function reopenAfterUpdate(deps = {}) {
  const env = deps.env || process.env;
  let wanted;
  try { wanted = JSON.parse(readFileSync(reopenFile(env), 'utf8')); } catch { return false; }
  const age = Date.now() - Number(wanted?.at);
  if (!deps.version || wanted?.version !== deps.version || !Number.isFinite(age) || age < 0 || age > 60 * 60_000 ||
      typeof wanted.projectFile !== 'string') return false;
  // A lost result must never retry an editor launch.
  rmSync(reopenFile(env), { force: true });
  const launch = deps.launchEditor || (await import(pathToFileURL(resolve('src/launch-editor.js')))).launchEditor;
  return (await launch({ projectPath: wanted.projectFile, action: 'launch', useScheduledTask: false }))?.ok === true;
}

export function createUpdateControl(stop, deps = {}) {
  const env = deps.env || process.env;
  const now = deps.now || Date.now;
  const monotonic = deps.monotonic || (() => performance.now());
  let notice;
  let armedAt;
  let closing = false;
  let closedId;
  let retry;
  let generation = 0;
  const validVersion = version => /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version || '');
  return async (operation, id, argument) => {
    if (operation === 'invalidate' && id === 'read') {
      generation++;
      retry = undefined;
      rmSync(admissionFile(env), { force: true });
      return true;
    }
    if (operation === 'reopen' && validVersion(argument)) return reopenAfterUpdate({ ...deps, version: argument });
    if (!/^[a-f0-9-]{36}$/.test(id)) return false;
    if (operation === 'notice') {
      if (closing || argument !== '60') return false;
      armedAt = monotonic();
      notice = { id, kind: 'desktop_update', deadline_ms: now() + 60_000,
        note: 'UEFNMCP is updating. Finish or pause your editor work before the deadline.' };
      writeJson(noticeFile(env), notice);
      return true;
    }
    if (operation === 'clear') {
      if (closing || (notice?.id !== id && closedId !== id)) return false;
      if (notice?.id === id) retry = undefined;
      if (closedId === id) {
        closedId = undefined;
        stop.resumeAfterUpdate?.();
      }
      notice = undefined;
      rmSync(noticeFile(env), { force: true });
      return true;
    }
    if (operation === 'close') {
      // Refuse an expired, postponed, or replayed notice before touching the editor.
      if (closing || !validVersion(argument) || notice?.id !== id || monotonic() - armedAt < 60_000 || monotonic() - armedAt > 70_000 ||
          !stop.parkForDesktopMaintenance?.()) return false;
      closing = true;
      notice = undefined;
      rmSync(noticeFile(env), { force: true });
      const admission = generation;
      const valid = () => admission === generation;
      const update = { version: argument, retry, monotonic, valid, record: value => { if (valid()) retry = value; } };
      void saveAndClose({ ...deps, id, update }).then(ok => { if (ok) closedId = id; }).catch(() => {}).finally(() => {
        closing = false;
        if (closedId !== id) stop.resumeAfterUpdate?.();
      });
      return true;
    }
    if (operation === 'commit' && closedId === id && validVersion(argument)) {
      let pending;
      try { pending = JSON.parse(readFileSync(reopenFile(env), 'utf8')); } catch { return true; }
      if (pending.id !== id) return false;
      writeJson(reopenFile(env), { ...pending, version: argument });
      return true;
    }
    return false;
  };
}

/** Legacy fallback targets the one confirmed idle v1.0.21 resident. */
export async function takeOverInstalledClient({ env = process.env, run = execFile, platform = process.platform } = {}) {
  if (platform !== 'win32' || !env.LOCALAPPDATA || env.UEFN_MACHINE_PRESENCE === '0') return null;
  const dir = dataDir(env);
  let held;
  try {
    held = Number(readFileSync(join(dir, 'presence.lock'), 'utf8').trim());
    if (JSON.parse(readFileSync(join(dir, 'desktop-presence-capability.json'), 'utf8'))) return null;
  } catch (error) { if (error.code !== 'ENOENT') return null; }
  if (!Number.isInteger(held) || held <= 0 || held > 0x7fffffff || held === process.pid) return null;
  return new Promise(done => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File',
    resolve('client/desktop-legacy-presence.ps1'), '-Holder', String(held)],
  { env, timeout: 20_000, windowsHide: true, maxBuffer: 4096 }, (error, stdout) => {
    try {
      const proof = error ? null : JSON.parse(String(stdout));
      done(proof?.pid === held ? proof : null);
    } catch { done(null); }
  }));
}

/**
 * The PowerShell install's sign-in entry, left behind when its resident was already gone at takeover
 * (closed by hand, or a restart), still starts the old client at the next sign-in and never the app.
 * Once this child holds presence, point that stock entry at the app. A sign-in entry the owner turned
 * off, or any entry that is not the stock PowerShell presence line, is left alone.
 */
const SIGN_IN_ATTEMPT_MS = 60_000;

export async function adoptSignInEntry({
  env = process.env, run = execFile, platform = process.platform, signal, timeout = SIGN_IN_ATTEMPT_MS,
} = {}) {
  const app = env.UEFN_DESKTOP_APP_EXE;
  if (platform !== 'win32' || !app || !env.LOCALAPPDATA || signal?.aborted) return false;
  const powershell = win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise(done => run(powershell, ['-NoProfile', '-NonInteractive', '-File',
    resolve('client/desktop-adopt-startup.ps1'), '-Application', app, '-ChildId', String(process.pid)],
  { env, signal, timeout, windowsHide: true, maxBuffer: 1024 }, (error, stdout) => done(!error && String(stdout).trim() === 'adopted')));
}

/** Retry at these offsets from the first attempt while this resident owns presence. */
const signInRetryOffsets = [2, 10, 30].map(minutes => minutes * 60_000);

export function retrySignInEntry({
  adopt = adoptSignInEntry, now = () => performance.now(), schedule = setTimeout, cancelTimer = clearTimeout,
} = {}) {
  const started = now();
  const deadline = started + signInRetryOffsets.at(-1) + SIGN_IN_ATTEMPT_MS;
  const controller = new AbortController();
  let timer;
  async function attempt(next) {
    const timeout = Math.min(SIGN_IN_ATTEMPT_MS, Math.floor(deadline - now()));
    if (controller.signal.aborted || timeout <= 0) return;
    try {
      if (await adopt({ signal: controller.signal, timeout })) return;
    } catch { /* A temporary failure may be retried while this child still owns presence. */ }
    const elapsed = now() - started;
    const nextIndex = signInRetryOffsets.findIndex((offset, index) => index >= next && offset > elapsed);
    if (controller.signal.aborted || nextIndex < 0) return;
    timer = schedule(() => {
      timer = undefined;
      return attempt(nextIndex + 1);
    }, signInRetryOffsets[nextIndex] - elapsed);
    timer.unref?.();
  }
  void attempt(0);
  return () => {
    controller.abort();
    if (timer !== undefined) cancelTimer(timer);
  };
}

async function run() {
  const { startMachinePresence } = await import(pathToFileURL(resolve('src/machine-presence.js')));
  const { requestDesktopPresenceHandoff, migrateDesktopPresenceAutostart, recordLegacyDesktopPresenceRelease } =
    await import(pathToFileURL(resolve('src/presence-desktop-handoff.js')));
  let previous = await requestDesktopPresenceHandoff().catch(() => null);
  if (!previous) {
    const legacy = await takeOverInstalledClient().catch(() => null);
    if (legacy) {
      try { previous = recordLegacyDesktopPresenceRelease(legacy); } catch { /* startup stays unchanged */ }
    }
  }
  const stop = await startMachinePresence({ tray: true });
  if (!stop) return;
  const keepAlive = setInterval(() => {}, 1 << 30);
  const control = createInterface({ input: process.stdin });
  const cancelAdoption = process.platform === 'win32' ? retrySignInEntry({ adopt: options => previous
    ? migrateDesktopPresenceAutostart(previous, options)
    : adoptSignInEntry(options) }) : () => {};
  process.once('exit', cancelAdoption);
  let chain = Promise.resolve();
  let stopping = false;
  const updateControl = createUpdateControl(stop);
  control.on('line', line => {
    const update = /^(\d{1,12}) (notice|clear|close|commit|reopen|invalidate) ([a-f0-9-]{36}|read)(?: ([0-9A-Za-z.+-]{1,64}))?$/.exec(line);
    if (update) {
      void updateControl(update[2], update[3], update[4]).catch(() => false)
        .then(ok => process.stdout.write(update[1] + (ok ? ' ok\n' : ' busy\n')));
      return;
    }
    const match = /^(\d{1,12}) (park|resume|stop)$/.exec(line);
    if (!match) return;
    chain = chain.then(async () => {
      if (stopping) return;
      const [, id, operation] = match;
      const ok = await handleControl(stop, operation, cancelAdoption).catch(() => false);
      stopping = ok && operation === 'stop';
      process.stdout.write(id + (ok ? ' ok\n' : ' busy\n'), () => {
        if (stopping) process.exit(0);
      });
    });
  });
  control.on('close', () => {
    cancelAdoption();
    // Keep a live editor's resident intact if the parent disappears; stop cleanly at idle.
    if (stopping) return;
    const timer = setInterval(async () => {
      if (stopping) return;
      if (await handleControl(stop, 'park').catch(() => false) &&
          await handleControl(stop, 'stop').catch(() => false)) {
        stopping = true;
        clearInterval(timer);
        clearInterval(keepAlive);
        process.exit(0);
      }
      await handleControl(stop, 'resume').catch(() => {});
    }, 10_000);
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await run();

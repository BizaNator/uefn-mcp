// Local pipe between the desktop app and its own bundled presence process.
import { createInterface } from 'node:readline';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function handleControl(stop, operation) {
  if (operation === 'resume') {
    stop.resumeAfterUpdate?.();
    return true;
  }
  if (operation === 'park') return (await stop.parkForUpdate?.()) === true;
  if (operation === 'stop' && (await stop.recheckUpdateIdle?.()) === true) {
    stop();
    return true;
  }
  return false;
}

const dataDir = (env = process.env) => join(env.LOCALAPPDATA || homedir(), 'uefn-mcp');
/** Agents read this through client_status: the app will save and close UEFN at `deadline_ms`. */
export const noticeFile = env => join(dataDir(env), 'update-notice.json');
/** What the save-and-close reached: { state: running | closed | failed, note }. The app polls it. */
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
  const report = (state, note) => writeJson(closeFile(env), { id: deps.id, state, note: note || '', at: Date.now() });
  report('running');
  try {
    const running = deps.uefnRunning || (await import(pathToFileURL(resolve('src/machine-presence.js')))).uefnRunning;
    if (!await running({ failClosed: true })) {
      report('closed');
      return true;
    }
    const projectFile = await (deps.openProjectFile || openProjectFile)();
    if (!projectFile) return report('failed', 'Could not tell which project UEFN has open.');
    const launch = deps.launchEditor || (await import(pathToFileURL(resolve('src/launch-editor.js')))).launchEditor;
    const readRuntime = deps.readRuntime || ownEditorRuntime;
    const runtime = await readRuntime();
    if (!runtime) return report('failed', 'The current editor lifetime could not be verified.');
    const update = deps.update;
    const retry = update?.retry;
    const same = retry?.runtime === runtime.id && retry.projectFile === projectFile &&
      retry.version === update?.version && retry.attempt !== deps.id;
    const elapsed = same ? update.monotonic() - retry.at : Infinity;
    if (same && elapsed >= 0 && elapsed < SAVE_RETRY_MS) {
      return report('failed', 'The confirmed save failure is waiting for its 15-minute retry.');
    }
    // Block ordinary editor tools for this exact runtime until save and close finish.
    const closed = await (deps.holdRuntime || holdEditorRuntime)(runtime.id, async () => {
      if ((await readRuntime())?.id !== runtime.id) return null;
      if (update && !update.valid()) return null;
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
        return report('failed', 'UEFN rejected the save. A second confirmed failure may close it and lose unsaved changes.');
      }
      update?.record(undefined);
      return report('failed', 'The exact UEFN project could not be saved and closed safely.');
    }
    update?.record(undefined);
    writeJson(reopenFile(env), { id: deps.id, projectFile, at: Date.now(), version: null });
    report('closed');
    return true;
  } catch {
    report('failed', 'UEFN could not be closed.');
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

const ps = (run, script) => new Promise(done => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
  { timeout: 20_000, windowsHide: true }, (error, stdout) => done(error ? null : String(stdout))));

/**
 * The app replaces the PowerShell install's background client. Owner rule, 11 Dec 2026: it just
 * works. When the one-client lock is held by that older client (node ...\uefn-mcp\scripts\presence.mjs
 * of this user) and that client is not in the middle of a sync or command, stop that exact process
 * so this client can take the lock, and point an existing
 * sign-in entry at the app so the older client does not come back. An absent entry (the owner
 * turned sign-in start off) stays absent. Any other holder is left alone.
 */
export async function takeOverInstalledClient({ env = process.env, run = execFile, platform = process.platform,
  isAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } } } = {}) {
  if (platform !== 'win32') return 'none';
  let held = 0;
  try { held = Number(readFileSync(join(dataDir(env), 'presence.lock'), 'utf8').trim()); } catch { return 'none'; }
  if (!Number.isSafeInteger(held) || held <= 0 || held === process.pid || !isAlive(held)) return 'none';
  // A client that can hand off by itself (v1.0.22 and later) is asked, never stopped.
  try {
    if (JSON.parse(readFileSync(join(dataDir(env), 'desktop-presence-capability.json'), 'utf8'))?.pid === held) return 'cooperative';
  } catch { /* an older client: no capability file */ }
  const line = await ps(run, `(Get-CimInstance Win32_Process -Filter "ProcessId=${held}").CommandLine`);
  if (!line || !/node(\.exe)?["']?\s.*[\\/]uefn-mcp[\\/]scripts[\\/]presence\.mjs/i.test(line)) return 'other';
  // Never in the middle of work: a sync or a machine command runs as a child process of the old
  // client (p4, lore, PowerShell). Its tray icon and console hosts do not count. While anything else
  // runs, leave it; the app starts this client again shortly and asks again.
  const busy = await ps(run, `$all = Get-CimInstance Win32_Process; $ids = @(${held}); $work = @(); ` +
    'do { $kids = @($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId }); $ids += $kids.ProcessId; ' +
    '$work += $kids | Where-Object { $_.Name -ne "conhost.exe" -and $_.CommandLine -notlike "*tray.ps1*" } } while ($kids.Count); ' +
    'if ($work.Count -or ($all | Where-Object { $_.Name -match "^(p4|lore)\\.exe$" })) { "busy" } else { "idle" }');
  if (!busy || !/idle/.test(busy)) return 'busy';
  await new Promise(done => run('taskkill.exe', ['/PID', String(held), '/T', '/F'], { timeout: 15_000, windowsHide: true }, () => done()));
  for (let i = 0; i < 50 && isAlive(held); i++) await new Promise(done => setTimeout(done, 100));
  return isAlive(held) ? 'other' : 'taken';
}

/** After this client holds the lock: an existing sign-in entry starts the app; an absent one stays absent. */
export async function pointSignInEntryAtApp({ env = process.env, run = execFile, platform = process.platform } = {}) {
  const app = String(env.UEFN_DESKTOP_APP_EXE || '').replace(/["']/g, '');
  if (platform !== 'win32' || !app) return false;
  {
    await ps(run, '$k = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"; $v = (Get-ItemProperty $k -ErrorAction SilentlyContinue)."UEFN-MCP-Presence"; ' +
      `if ($v -and $v -notlike '*${app}*') { Set-ItemProperty $k "UEFN-MCP-Presence" ('"${app}" --hidden') }`);
  }
  return true;
}


async function run() {
  const { startMachinePresence } = await import(pathToFileURL(resolve('src/machine-presence.js')));
  const { requestDesktopPresenceHandoff, migrateDesktopPresenceAutostart } =
    await import(pathToFileURL(resolve('src/presence-desktop-handoff.js')));
  const previous = await requestDesktopPresenceHandoff().catch(() => null);
  // Owner decision, 11 Dec 2026 (card): an older client that cannot hand off by itself is replaced
  // at once unless it is in the middle of a sync or command.
  const took = previous ? 'none' : await takeOverInstalledClient().catch(() => 'none');
  const stop = await startMachinePresence({ tray: true });
  if (!stop) return;
  if (previous) void migrateDesktopPresenceAutostart(previous);
  else if (took === 'taken') void pointSignInEntryAtApp().catch(() => false);
  const keepAlive = setInterval(() => {}, 1 << 30);
  const control = createInterface({ input: process.stdin });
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
      const ok = await handleControl(stop, operation).catch(() => false);
      stopping = ok && operation === 'stop';
      process.stdout.write(id + (ok ? ' ok\n' : ' busy\n'), () => {
        if (stopping) process.exit(0);
      });
    });
  });
  control.on('close', () => {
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

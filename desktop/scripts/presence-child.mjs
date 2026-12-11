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

/** One editor lifetime whose save failed while it still responded: the next attempt forces. */
export const retryFile = env => join(dataDir(env), 'desktop-update-save-retry.json');
const readRetry = env => { try { return JSON.parse(readFileSync(retryFile(env), 'utf8')); } catch { return null; } };

/** False only when Windows says this process's window stopped responding (frozen). */
export function editorResponding(pid, { run = execFile, platform = process.platform } = {}) {
  if (platform !== 'win32' || !Number.isInteger(pid)) return Promise.resolve(true);
  return new Promise(done => {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).Responding`],
      { timeout: 15_000, windowsHide: true }, (error, stdout) => done(error ? true : !/false/i.test(String(stdout))));
  });
}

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
    // Block ordinary editor tools for this exact runtime until save and close finish.
    const closed = await (deps.holdRuntime || holdEditorRuntime)(runtime.id, async () => {
      if ((await readRuntime())?.id !== runtime.id) return null;
      const pinned = { projectPath: projectFile, action: 'close', expectedEditorPid: runtime.pid,
        expectedStartFileTime: runtime.fileTime, useScheduledTask: false };
      const saved = await launch({ ...pinned, saveBeforeClose: true, allowSavedHungClose: true }).catch(() => null);
      if (saved?.ok && saved.closed === true) return saved;
      // Owner rules, 11 Dec 2026: an update never waits on the editor, and the save comes first.
      // A frozen editor is closed by force at once. An editor that still responds but could not
      // be saved gets one more try on the app's next attempt (15 minutes), then force too.
      // Always this exact process only.
      if ((await readRuntime())?.id !== runtime.id) return saved;
      const retried = readRetry(env)?.runtime === runtime.id;
      if (!retried && await (deps.editorResponding || editorResponding)(runtime.pid)) {
        writeJson(retryFile(env), { runtime: runtime.id, at: Date.now() });
        return saved;
      }
      try { rmSync(retryFile(env), { force: true }); } catch { /* none */ }
      return launch({ ...pinned, force: true });
    });
    if (!closed?.ok || closed.closed !== true) {
      return report('failed', 'The exact UEFN project could not be saved and closed safely.');
    }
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
  const validVersion = version => /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version || '');
  return async (operation, id, argument) => {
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
      if (closing || notice?.id !== id || monotonic() - armedAt < 60_000 || monotonic() - armedAt > 70_000 ||
          !stop.parkForDesktopMaintenance?.()) return false;
      closing = true;
      notice = undefined;
      rmSync(noticeFile(env), { force: true });
      void saveAndClose({ ...deps, id }).then(ok => { if (ok) closedId = id; }).catch(() => {}).finally(() => {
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
 * of this user), stop that exact process so this client can take the lock, and point an existing
 * sign-in entry at the app so the older client does not come back. An absent entry (the owner
 * turned sign-in start off) stays absent. Any other holder is left alone.
 */
export async function takeOverInstalledClient({ env = process.env, run = execFile, platform = process.platform,
  isAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } } } = {}) {
  if (platform !== 'win32') return 'none';
  const app = String(env.UEFN_DESKTOP_APP_EXE || '').replace(/["']/g, '');
  if (app) {
    await ps(run, '$k = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"; $v = (Get-ItemProperty $k -ErrorAction SilentlyContinue)."UEFN-MCP-Presence"; ' +
      `if ($v -and $v -notlike '*${app}*') { Set-ItemProperty $k "UEFN-MCP-Presence" ('"${app}" --hidden') }`);
  }
  let held = 0;
  try { held = Number(readFileSync(join(dataDir(env), 'presence.lock'), 'utf8').trim()); } catch { return 'none'; }
  if (!Number.isSafeInteger(held) || held <= 0 || held === process.pid || !isAlive(held)) return 'none';
  const line = await ps(run, `(Get-CimInstance Win32_Process -Filter "ProcessId=${held}").CommandLine`);
  if (!line || !/node(\.exe)?["']?\s.*[\\/]uefn-mcp[\\/]scripts[\\/]presence\.mjs/i.test(line)) return 'other';
  await new Promise(done => run('taskkill.exe', ['/PID', String(held), '/T', '/F'], { timeout: 15_000, windowsHide: true }, () => done()));
  for (let i = 0; i < 50 && isAlive(held); i++) await new Promise(done => setTimeout(done, 100));
  return isAlive(held) ? 'other' : 'taken';
}

async function run() {
  await takeOverInstalledClient().catch(() => 'none');
  const { startMachinePresence } = await import(pathToFileURL(resolve('src/machine-presence.js')));
  const stop = await startMachinePresence({ tray: true });
  if (!stop) return;
  const keepAlive = setInterval(() => {}, 1 << 30);
  const control = createInterface({ input: process.stdin });
  let chain = Promise.resolve();
  let stopping = false;
  const updateControl = createUpdateControl(stop);
  control.on('line', line => {
    const update = /^(\d{1,12}) (notice|clear|close|commit|reopen) ([a-f0-9-]{36}|read)(?: ([0-9A-Za-z.+-]{1,64}))?$/.exec(line);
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

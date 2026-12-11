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

function writeJson(path, value) {
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path + '.tmp', JSON.stringify(value));
  renameSync(path + '.tmp', path);
}

const SAVE_ALL = `import unreal
U = unreal.EditorLoadingAndSavingUtils
U.save_dirty_packages(True, True)
RESULT = {"remaining": len(list(U.get_dirty_map_packages() or [])) + len(list(U.get_dirty_content_packages() or []))}
`;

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

/** Enter on a UEFN dialog: Save is the default button of the unsaved-work prompt. */
export function pressEnter(hwnd, { run = execFile } = {}) {
  const handle = Number(hwnd);
  if (!Number.isSafeInteger(handle) || handle <= 0) return Promise.resolve(false);
  const script = `Add-Type -Namespace U -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'; $h=[IntPtr]${handle}; [void][U.W]::SetForegroundWindow($h); [void][U.W]::PostMessage($h,0x100,[IntPtr]13,[IntPtr]0); [void][U.W]::PostMessage($h,0x101,[IntPtr]13,[IntPtr]0)`;
  return new Promise(done => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 20_000, windowsHide: true }, error => done(!error)));
}

/** While UEFN closes, answer its unsaved-work prompt with Save (owner, 11 Dec 2026). Returns a stop function. */
export function answerSavePrompts(deps = {}) {
  let stopped = false;
  let answered = 0;
  const loop = async () => {
    const dialogs = deps.getEditorDialogs || (await import(pathToFileURL(resolve('src/editor-dialogs.js')))).getEditorDialogs;
    while (!stopped && answered < 5) {
      await new Promise(done => setTimeout(done, deps.promptPollMs ?? 2_000));
      if (stopped) break;
      const found = await dialogs({}).catch(() => null);
      const prompt = (found?.dialogs || []).find(dialog => dialog?.id === 'save-content'
        || /^(Save Content|Select Content to Save)$/i.test(String(dialog?.title || '')));
      if (prompt && await (deps.pressEnter || pressEnter)(prompt.hwnd)) answered++;
    }
  };
  const done = loop().catch(() => {});
  return async () => { stopped = true; await done; return answered; };
}

/**
 * Save everything that is unsaved, close UEFN the normal way (answering its save prompt with Save),
 * and force it closed if that does not work. The save always comes first.
 */
const abandoned = new Set();
export async function saveAndClose(deps = {}, attempt = 0) {
  const env = deps.env || process.env;
  const report = (state, note) => writeJson(closeFile(env), { attempt, state, note: note || '', at: Date.now() });
  report('running');
  try {
    const running = deps.uefnRunning || (await import(pathToFileURL(resolve('src/machine-presence.js')))).uefnRunning;
    if (!await running({ failClosed: true })) return report('closed');
    const projectFile = await (deps.openProjectFile || openProjectFile)();
    if (!projectFile) return report('failed', 'Could not tell which project UEFN has open.');
    const python = deps.runEditorPython || (await import(pathToFileURL(resolve('src/editor-python-client.js')))).runEditorPython;
    let saved = false;
    try {
      const result = await python(SAVE_ALL, { timeoutMs: 180_000 });
      saved = Number(result?.result?.remaining ?? result?.RESULT?.remaining ?? result?.remaining) === 0;
    } catch { /* No editor connector yet: the normal close below still refuses to drop unsaved work. */ }
    const launch = deps.launchEditor || (await import(pathToFileURL(resolve('src/launch-editor.js')))).launchEditor;
    const stopAnswering = answerSavePrompts(deps);
    let closed;
    try { closed = await launch({ projectPath: projectFile, action: 'close' }); } finally { await stopAnswering(); }
    if (!closed?.ok) {
      // Owner rule, 11 Dec 2026: an update never waits on the editor. Everything was saved first where
      // the editor answered; a frozen or stuck UEFN is closed by force.
      const forced = await launch({ projectPath: projectFile, action: 'close', force: true });
      if (!forced?.ok) return report('failed', 'UEFN could not be closed, even by force.');
    }
    writeJson(reopenFile(env), { attempt, projectFile, at: Date.now() });
    report('closed');
    // The app gave up on this attempt while UEFN was closing: no update follows, so open it again now.
    if (abandoned.has(attempt)) await reopenAfterUpdate(deps);
  } catch {
    report('failed', 'UEFN could not be closed.');
  }
}

/** After the updated app starts: open the project the update closed, once. */
export async function reopenAfterUpdate(deps = {}) {
  const env = deps.env || process.env;
  let wanted;
  try { wanted = JSON.parse(readFileSync(reopenFile(env), 'utf8')); } catch { return false; }
  rmSync(reopenFile(env), { force: true });
  // An hour-old note is from an update that never finished; the owner has moved on.
  if (typeof wanted?.projectFile !== 'string' || !(Date.now() - Number(wanted.at) < 60 * 60_000)) return false;
  const launch = deps.launchEditor || (await import(pathToFileURL(resolve('src/launch-editor.js')))).launchEditor;
  return (await launch({ projectPath: wanted.projectFile, action: 'launch' }))?.ok === true;
}

export async function handleUpdateControl(operation, argument, deps = {}) {
  const env = deps.env || process.env;
  if (operation === 'notice') {
    writeJson(noticeFile(env), { kind: 'desktop_update', deadline_ms: Date.now() + Number(argument) * 1000,
      note: 'UEFNMCP is updating this PC. UEFN saves and closes at the deadline and reopens after. Finish or pause editor work now.' });
    return true;
  }
  if (operation === 'clear') {
    rmSync(noticeFile(env), { force: true });
    return true;
  }
  if (operation === 'close') {
    void saveAndClose(deps, Number(argument));
    return true;
  }
  if (operation === 'abandon') {
    abandoned.add(Number(argument));
    rmSync(noticeFile(env), { force: true });
    return true;
  }
  if (operation === 'reopen') {
    void reopenAfterUpdate(deps).catch(() => {});
    return true;
  }
  return false;
}

async function run() {
  const { startMachinePresence } = await import(pathToFileURL(resolve('src/machine-presence.js')));
  const stop = await startMachinePresence({ tray: true });
  if (!stop) return;
  const keepAlive = setInterval(() => {}, 1 << 30);
  const control = createInterface({ input: process.stdin });
  let chain = Promise.resolve();
  let stopping = false;
  control.on('line', line => {
    const update = /^(\d{1,12}) (notice|clear|close|reopen|abandon)(?: (\d{1,14}))?$/.exec(line);
    if (update) {
      void handleUpdateControl(update[2], update[3] || '0').catch(() => false)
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

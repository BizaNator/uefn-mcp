// CLIENT get_editor_dialogs / dismiss_editor_dialog, and the dialog check that
// runEditorPython / compile_project attach to a relay timeout.
//
// A modal dialog in UEFN blocks the editor game thread, so every relay call
// queued behind it ends in "game-thread timeout". The dialog often opens on
// another monitor or behind another app, so a screenshot of the editor monitor
// misses it. Listing the editor process's top-level windows (EnumWindows by PID)
// does not need the game thread and finds them all.
//
// Win32 work runs in skills/uefn-editor-dialogs/scripts/editor_dialogs.ps1.
// Classification lives here so it can be tested without a desktop.

import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { resolveRepoRoot } from './client-update.js';
import { decodePowerShellOutput, powershellExe } from './epic-update-state.js';

export const SCRIPT_REL = 'skills/uefn-editor-dialogs/scripts/editor_dialogs.ps1';
export const EDITOR_PROCESS_NAME = 'UnrealEditorFortnite-Win64-Shipping';
export const MAIN_WINDOW_TITLE = 'Unreal Editor for Fortnite';
export const DEFAULT_TIMEOUT_MS = 15_000;
export const TIMEOUT_CHECK_MS = Number(process.env.UEFN_TIMEOUT_DIALOG_CHECK_MS) || 6_000;
export const CLOSE_VERIFY_DELAY_MS = 750;

// Editor windows that stay open and are not modal: docked/floating panels.
// Extend with UEFN_EDITOR_PANEL_TITLES (comma-separated) for other floating panels.
export const KNOWN_PANEL_TITLES = Object.freeze(['Spatial Profiler', 'View Changes']);

// Untitled editor windows seen live are of two kinds; any other untitled
// window may be a Slate dialog. Notification toasts (about 352 px wide, a
// monitor corner) are harmless. Slow-task progress bars (about 654x141:
// "Saving packages...", "Make Assets Private") mean the editor is busy, not
// blocked: relay calls time out while one is up, and the fix is to wait.
export const TOAST_MAX = Object.freeze({ width: 360, height: 130 });
export const PROGRESS_RANGE = Object.freeze({ minWidth: 600, maxWidth: 700, minHeight: 120, maxHeight: 200 });

/**
 * Known dialogs and what to do with each. `close: true` means the dialog is a
 * single-button notice where closing the window is the same as pressing OK,
 * so dismiss_editor_dialog may post WM_CLOSE. Everything else is reported,
 * never auto-answered.
 */
export const DIALOG_CATALOGUE = Object.freeze([
  {
    id: 'custom-material-detected',
    match: /^Custom Material Detected$/i,
    severity: 'safe',
    close: true,
    action: 'Tick "Don\'t show this again", then OK.',
    guidance:
      'Notice shown when a custom material is assigned to a creative prop. The call that assigned it is paused; ' +
      'OK resumes it, so do not re-run that call after its timeout (it may double the edit). ' +
      'dismiss_editor_dialog closes it (same as OK) but cannot tick "Don\'t show this again"; ' +
      'to stop it coming back, raise it, cu_screenshot, tick the box with cu_click, then OK. ' +
      'It can surface late from an earlier call that timed out.',
  },
  {
    id: 'verse-validation-errors',
    match: /Verse Validation Errors?/i,
    severity: 'blocking',
    close: false,
    action: 'Never Continue and never save. Fix the Verse or restart the editor without saving.',
    guidance:
      'A Verse device or Scene Graph entity no longer matches its class (for example a device package reloaded ' +
      'during a compile). Continue followed by a save writes the broken state into the level. ' +
      'Leave it open, report it, and fix the Verse or restart the editor (Don\'t Save). Never reload a Verse device package to fix it.',
  },
  {
    id: 'verse-build-errors',
    match: /Verse Build Errors?/i,
    severity: 'blocking',
    close: false,
    action: 'Never Continue and never save. Fix the Verse so the project compiles, then relaunch.',
    guidance:
      'The project Verse did not compile when the project opened. Continuing opens a level whose Verse devices have ' +
      'no classes, and saving it can strip their settings. Read get_verse_errors, fix or sync to a revision that ' +
      'compiles, then relaunch.',
  },
  {
    id: 'save-content',
    match: /^(Save Content|Select Content to Save)$/i,
    severity: 'decision',
    close: false,
    action: 'Click Save with cu_click unless the dialog says the package is out of date; then sync first. Do not ask the user.',
    guidance:
      'Shown by Launch Session, a toolbar Verse compile, or a close with dirty packages; the launch or compile waits on it. ' +
      'Cancel (or closing the window) aborts that launch or compile. If a package is out of date in revision control, ' +
      'saving over it loses the newer revision: sync first. Use cu_screenshot to read the list before choosing.',
  },
  {
    id: 'python-script-trust',
    match: /(?:enable|allow|untrusted|trust).{0,48}python|python.{0,48}(?:trust|allow|enable|untrusted)/i,
    severity: 'decision',
    close: false,
    action:
      'Click Allow with cu_click (:8766). The client clicks the affirmative button when the dialog rect is known, then retries the script once. ' +
      'The point follows Epic allow/enable wording and has not been captured live. Do not ask the user.',
    guidance:
      'Shown when a project that uses Python opens, or before a script runs. The game thread waits until Allow is clicked. ' +
      'Answer it with computer use and retry once. Do not ask the user and do not wait silently.',
  },
  {
    id: 'make-assets-private',
    match: /Make Assets Private/i,
    severity: 'progress',
    close: false,
    action: 'Wait for it. If it stops on "All assets must be saved before upload", check the files out and save.',
    guidance:
      'Launch Session progress pass that marks assets private. It may check out and resave many packages; ' +
      'on a shared depot sync first so the resave does not hit out-of-date conflicts.',
  },
]);

const UNKNOWN_DIALOG = Object.freeze({
  id: 'unknown',
  severity: 'unknown',
  close: false,
  action: 'Inspect with cu_screenshot and act. Click the control that only unblocks the editor, or report a confirmed hang with the shot. Do not ask the user.',
  guidance:
    'Not in the known catalogue. Read it with cu_screenshot window={hwnd} (the hwnd listed here; no raise needed) ' +
    'and click the affirmative control, or report a confirmed hang with the shot and continue other work.',
});

export function scriptPath(repoRoot) {
  return join(repoRoot, ...SCRIPT_REL.split('/'));
}

/**
 * Windows PowerShell 5.1 ConvertTo-Json unwraps a one-element array into a
 * scalar. A single editor process or window would otherwise make `.length`
 * and `.map` throw, or report that the editor is not running.
 */
export function asList(value) {
  if (value == null || value === '') return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'object' || typeof value === 'number' || typeof value === 'bigint') return [value];
  return [];
}

export function panelTitles(env = process.env) {
  const extra = String(env.UEFN_EDITOR_PANEL_TITLES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return [...KNOWN_PANEL_TITLES, ...extra];
}

export function isMainWindowTitle(title) {
  const t = String(title || '');
  return t === MAIN_WINDOW_TITLE || t.endsWith(` - ${MAIN_WINDOW_TITLE}`);
}

export function catalogueEntry(title) {
  const t = String(title || '').trim();
  return DIALOG_CATALOGUE.find((d) => d.match.test(t)) || UNKNOWN_DIALOG;
}

function describe(entry) {
  return {
    id: entry.id,
    severity: entry.severity,
    blocking: entry.severity === 'blocking',
    autoDismiss: entry.close === true,
    action: entry.action,
    guidance: entry.guidance,
  };
}

function windowSize(w) {
  const r = w?.rect || {};
  return { width: Number(r.right) - Number(r.left), height: Number(r.bottom) - Number(r.top) };
}

export function isToastWindow(w) {
  if (String(w?.title ?? '') !== '') return false;
  const { width, height } = windowSize(w);
  return width <= TOAST_MAX.width && height <= TOAST_MAX.height;
}

export function isProgressWindow(w) {
  if (String(w?.title ?? '') !== '') return false;
  const { width, height } = windowSize(w);
  return width >= PROGRESS_RANGE.minWidth && width <= PROGRESS_RANGE.maxWidth
    && height >= PROGRESS_RANGE.minHeight && height <= PROGRESS_RANGE.maxHeight;
}

/**
 * Split raw windows into main window(s), known panels and toasts, busy
 * progress bars, and dialogs. A dialog is any visible editor window that is
 * none of those, including an untitled window of another size.
 */
export function classifyEditorWindows(windows, { panels = panelTitles() } = {}) {
  const panelSet = new Set(panels);
  const main = [];
  const panelWins = [];
  const busy = [];
  const dialogs = [];
  for (const w of asList(windows)) {
    const title = String(w?.title ?? '');
    if (isMainWindowTitle(title)) main.push(w);
    else if ((title !== '' && panelSet.has(title)) || isToastWindow(w)) panelWins.push(w);
    else if (isProgressWindow(w)) busy.push(w);
    else dialogs.push({ ...w, ...describe(catalogueEntry(title)) });
  }
  return { main, panels: panelWins, busy, dialogs };
}

/** Default runner: spawn editor_dialogs.ps1 and parse its one JSON line. */
export function runDialogScript({
  raise = [],
  close = [],
  pid,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  spawnFn = spawn,
  env = process.env,
  platform = process.platform,
  repoRoot,
  exists = existsSync,
} = {}) {
  if (platform !== 'win32') {
    return Promise.resolve({ ok: false, unsupported: true, error: `editor window listing needs Windows (this process is ${platform})` });
  }
  const root = repoRoot || resolveRepoRoot(join(dirname(fileURLToPath(import.meta.url)), '..'));
  const file = scriptPath(root);
  if (!exists(file)) {
    return Promise.resolve({ ok: false, error: `dialog script not found: ${file}` });
  }
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file];
  if (Number.isInteger(pid) && pid > 0) args.push('-EditorPid', String(pid));
  if (raise.length) args.push('-Raise', raise.map(Number).join(','));
  if (close.length) args.push('-Close', close.map(Number).join(','));
  const exe = powershellExe(env, platform);
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(exe, args, { windowsHide: true });
    } catch (err) {
      resolve({ ok: false, error: `cannot run ${exe}: ${err.message}` });
      return;
    }
    const out = [];
    const errOut = [];
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish({ ok: false, error: `editor window listing timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    child.stdout?.on('data', (d) => out.push(Buffer.from(d)));
    child.stderr?.on('data', (d) => errOut.push(Buffer.from(d)));
    child.on('error', (e) => finish({ ok: false, error: `cannot run ${exe}: ${e.message}` }));
    child.on('close', (code) => {
      const text = decodePowerShellOutput(Buffer.concat(out)).trim();
      const line = text.split(/\r?\n/).filter(Boolean).pop() || '';
      try {
        finish(normalizeScriptResult(JSON.parse(line)));
      } catch {
        const stderr = decodePowerShellOutput(Buffer.concat(errOut)).trim();
        finish({ ok: false, error: `editor_dialogs.ps1 exited ${code}: ${(stderr || text || 'no output').slice(0, 500)}` });
      }
    });
  });
}

function normalizeScriptResult(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'dialog script returned no object' };
  }
  for (const key of ['processes', 'windows', 'raised', 'closed', 'refused']) {
    if (key in parsed) parsed[key] = asList(parsed[key]);
  }
  return parsed;
}

function summarize(raw, extra = {}) {
  const src = raw && typeof raw === 'object' ? raw : { ok: false, error: 'dialog check returned nothing' };
  const { main, panels, busy, dialogs } = classifyEditorWindows(src.windows);
  const processes = asList(src.processes);
  const blocking = dialogs.filter((d) => d.blocking);
  const out = {
    ok: src.ok !== false,
    editorRunning: processes.length > 0,
    processes,
    dialogCount: dialogs.length,
    dialogs,
    blocking: blocking.length > 0,
    busy: busy.length > 0,
    progressWindows: busy.map((w) => ({ hwnd: w.hwnd, rect: w.rect })),
    mainWindows: main.map((w) => ({ hwnd: w.hwnd, title: w.title, rect: w.rect, enabled: w.enabled })),
    panels: panels.map((w) => ({ hwnd: w.hwnd, title: w.title })),
    ...extra,
  };
  if (src.error) out.error = src.error;
  if (src.unsupported) out.unsupported = true;
  // A modal disables its owner window; a disabled main window with no listed
  // dialog means a modal we could not see (for example a non-visible owner).
  if (main.some((w) => w.enabled === false) && dialogs.length === 0) {
    out.mainWindowDisabled = true;
  }
  out.hint = hintFor(out);
  return out;
}

const BUSY_NOTE =
  'The editor is busy: a progress bar is up (for example "Saving packages..." or "Make Assets Private"). ' +
  'Relay timeouts are expected until it finishes; wait and check again, do not retry writes.';

function hintFor(r) {
  if (r.error && !r.editorRunning) return r.error;
  if (!r.editorRunning) return `No ${EDITOR_PROCESS_NAME} process is running.`;
  const busyNote = r.busy ? ` ${BUSY_NOTE}` : '';
  if (r.dialogCount === 0) {
    if (r.busy) return BUSY_NOTE;
    return r.mainWindowDisabled
      ? 'No dialog window is listed but the main editor window is disabled (a modal is open). cu_screenshot lists the other editor windows in dialogs; capture one with window={hwnd}.'
      : 'No editor dialog is open.';
  }
  const names = r.dialogs.map((d) => `"${d.title || '(untitled)'}"`).join(', ') + busyNote;
  if (r.blocking) {
    return `Blocking dialog open: ${names}. Do not Continue or save; follow each dialog's action.`;
  }
  return `Editor dialog open: ${names}. The game thread waits until it is answered; follow each dialog's action ` +
    '(dismiss_editor_dialog for autoDismiss ones, otherwise raise + cu_screenshot + cu_click).';
}

/** get_editor_dialogs. `raise` brings every dialog to the front for cu_screenshot. */
export async function getEditorDialogs({ raise = false, pid, run = runDialogScript, timeoutMs } = {}) {
  const first = await run({ pid, timeoutMs });
  if (!first || typeof first !== 'object' || !raise || first.ok === false) {
    return summarize(first || { ok: false, error: 'dialog check returned nothing' });
  }
  const { dialogs } = classifyEditorWindows(first.windows);
  if (dialogs.length === 0) return summarize(first, { raised: [] });
  const second = await run({ pid, timeoutMs, raise: dialogs.map((d) => d.hwnd) });
  const raisedFrom = second && typeof second === 'object' ? second : { ok: false, error: 'dialog check returned nothing' };
  return summarize(raisedFrom.ok === false ? first : raisedFrom, {
    raised: asList(raisedFrom.raised),
    ...(asList(raisedFrom.refused).length ? { refused: asList(raisedFrom.refused) } : {}),
    ...(raisedFrom.ok === false ? { raiseError: raisedFrom.error } : {}),
  });
}

function findDialog(dialogs, { title, hwnd }) {
  if (hwnd != null) return dialogs.find((d) => Number(d.hwnd) === Number(hwnd));
  const t = String(title || '').trim().toLowerCase();
  if (!t) return undefined;
  return dialogs.find((d) => String(d.title).toLowerCase() === t)
    || dialogs.find((d) => String(d.title).toLowerCase().includes(t));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * dismiss_editor_dialog. action 'ok' closes a known single-button notice
 * (WM_CLOSE, verified by listing again); action 'raise' only brings it to the
 * front. Blocking dialogs (Verse Build / Validation Errors) and dialogs that
 * need a decision are refused with their guidance.
 */
export async function dismissEditorDialog({
  title,
  hwnd,
  action = 'ok',
  pid,
  run = runDialogScript,
  wait = sleep,
  verifyDelayMs = CLOSE_VERIFY_DELAY_MS,
} = {}) {
  if (!title && hwnd == null) {
    return { ok: false, error: 'title or hwnd is required' };
  }
  const first = await run({ pid });
  if (!first || typeof first !== 'object' || first.ok === false) {
    return { ok: false, error: first?.error || 'dialog check returned nothing', unsupported: first?.unsupported };
  }
  const { dialogs } = classifyEditorWindows(first.windows);
  const target = findDialog(dialogs, { title, hwnd });
  if (!target) {
    return {
      ok: false,
      error: `no open editor dialog matches ${hwnd != null ? `hwnd ${hwnd}` : `"${title}"`}`,
      dialogs: dialogs.map((d) => ({ hwnd: d.hwnd, title: d.title, id: d.id })),
    };
  }
  const base = { hwnd: target.hwnd, title: target.title, id: target.id, severity: target.severity, action: target.action, guidance: target.guidance, rect: target.rect };

  if (action === 'raise') {
    const r = await run({ pid, raise: [target.hwnd] });
    const raised = asList(r?.raised).map(Number).includes(Number(target.hwnd));
    return { ok: raised, raised, ...base, ...(raised ? {} : { error: r?.error || 'raise failed', refused: asList(r?.refused) }) };
  }

  if (target.blocking) {
    return {
      ok: false,
      refused: true,
      blocking: true,
      ...base,
      error: `"${target.title}" is blocking and is never auto-answered. ${target.action}`,
    };
  }
  if (!target.autoDismiss) {
    const progress = target.severity === 'progress';
    return {
      ok: false,
      refused: true,
      ...base,
      error: progress
        ? `"${target.title}" is still running, so it is not auto-answered. ${target.action}`
        : `"${target.title}" needs a decision, so it is not auto-answered. ${target.action} ` +
          'Raise it (action="raise"), read it with cu_screenshot, then answer with cu_click.',
    };
  }

  const closedRun = await run({ pid, close: [target.hwnd] });
  if (!asList(closedRun?.closed).map(Number).includes(Number(target.hwnd))) {
    return {
      ok: false,
      ...base,
      error: closedRun?.error || 'WM_CLOSE was not posted',
      refused: asList(closedRun?.refused),
    };
  }
  await wait(verifyDelayMs);
  const after = await run({ pid });
  const stillOpen = asList(after?.windows).some((w) => Number(w.hwnd) === Number(target.hwnd));
  if (stillOpen) {
    return {
      ok: false,
      closed: false,
      ...base,
      error: `"${target.title}" is still open after WM_CLOSE. Raise it, cu_screenshot, and press its button with cu_click.`,
    };
  }
  const remaining = classifyEditorWindows(after?.windows).dialogs;
  return {
    ok: true,
    closed: true,
    ...base,
    suppressed: false,
    note: target.id === 'custom-material-detected'
      ? 'Closed (same as OK). "Don\'t show this again" was not ticked, so the notice can return on the next assignment.'
      : 'Closed (same as OK).',
    remainingDialogs: remaining.map((d) => ({ hwnd: d.hwnd, title: d.title, id: d.id, blocking: d.blocking })),
  };
}

function withHardTimeout(promise, ms, fallback) {
  let timer;
  const guard = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

/**
 * Bounded, never-throwing dialog check for timeout paths. Returns
 * { checked, dialogs: [{ hwnd, title, id, severity, blocking, autoDismiss, action, rect }], error? }.
 * Disable with UEFN_TIMEOUT_DIALOG_CHECK=0.
 */
export async function checkDialogsAfterTimeout({
  run = runDialogScript,
  timeoutMs = TIMEOUT_CHECK_MS,
  env = process.env,
} = {}) {
  if (/^(0|false|off|no)$/i.test(String(env.UEFN_TIMEOUT_DIALOG_CHECK || ''))) {
    return { checked: false, dialogs: [], error: 'disabled by UEFN_TIMEOUT_DIALOG_CHECK' };
  }
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 6_000;
  try {
    const raw = await withHardTimeout(
      Promise.resolve().then(() => run({ timeoutMs: ms })).catch((e) => ({ ok: false, error: e?.message || String(e) })),
      ms + 250,
      { ok: false, error: 'dialog check timed out' }
    );
    if (!raw || typeof raw !== 'object' || raw.ok === false) {
      return { checked: false, dialogs: [], error: raw?.error || 'dialog check failed' };
    }
    const { dialogs, busy } = classifyEditorWindows(raw.windows);
    return {
      checked: true,
      editorRunning: asList(raw.processes).length > 0,
      busy: busy.length > 0,
      dialogs: dialogs.map((d) => ({
        hwnd: d.hwnd,
        title: d.title,
        id: d.id,
        severity: d.severity,
        blocking: d.blocking,
        autoDismiss: d.autoDismiss,
        action: d.action,
        rect: d.rect,
      })),
    };
  } catch (e) {
    return { checked: false, dialogs: [], error: e?.message || 'dialog check failed' };
  }
}

/** One sentence for an error message, from checkDialogsAfterTimeout's result. Never throws. */
export function formatDialogNote(check) {
  try {
    if (!check || check.checked !== true) {
      return `Dialog check did not run (${check?.error || 'unknown'}); call get_editor_dialogs.`;
    }
    if (check.editorRunning === false) return 'Dialog check: no editor process is running.';
    const dialogs = asList(check.dialogs).filter((d) => d && typeof d === 'object');
    const busy = check.busy ? ` ${BUSY_NOTE}` : '';
    if (dialogs.length === 0) {
      return check.busy
        ? `Dialog check: no dialog is open. ${BUSY_NOTE}`
        : 'Dialog check: no editor dialog is open (not a modal stall; the call may still be running). Epic documents that MCP and Execute Python calls can hitch the editor. Do not re-run a mutating call; split the work.';
    }
    const parts = dialogs.map((d) => `"${d.title || '(untitled)'}" [${d.id || 'unknown'}${d.blocking ? ', BLOCKING' : ''}]: ${d.action || 'see get_editor_dialogs'}`);
    return `Open editor dialog(s) are blocking the game thread: ${parts.join(' | ')} ` +
      'Use get_editor_dialogs raise=true then cu_screenshot to see them; dismiss_editor_dialog answers only the safe ones.' + busy;
  } catch (e) {
    return `Dialog check did not run (${e?.message || 'unknown'}); call get_editor_dialogs.`;
  }
}

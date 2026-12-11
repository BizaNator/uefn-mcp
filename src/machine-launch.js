// Machine commands on this PC (VISL-550 Lane Q): open, close, p4 sync with the editor
// closed, and sync then reopen, asked by a person in the Portal or an agent of this account.
//
// studio_machine_checkin_all hands a command to this PC once, in one Studio's entry, as
// command { command_id, command, project_id }. The server only does that for the same
// account that checked this PC in. This module finds the project on disk, closes and opens
// the editor with the normal local launcher (launch_editor, no force: it refuses while a
// person is using this desktop, and a normal close never answers a save prompt), runs
// p4 sync in the island folder, and reports each step, then done or failed. One command
// at a time. A report carries no path or user name.
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { findProjectFile, normalizeGuid, parseProjectFile } from './project-identity.js';

const norm = value => String(value || '').trim().toLowerCase().replace(/[{}]/g, '');

/**
 * The native project GUID (32 hex digits, as normalizeGuid writes it) behind a project id:
 * a GUID in any spelling, or the hosted form p-<32 hex digits>. Other ids give null.
 */
export function nativeGuid(projectId) {
  const direct = normalizeGuid(projectId);
  if (direct) return direct;
  const hex = /^p-([0-9a-f]{32})$/i.exec(String(projectId || '').trim())?.[1];
  return hex ? normalizeGuid(hex) || null : null;
}

/** Folders that may hold an island: the ones UEFN logs say it opened, then Documents\Fortnite Projects\*. */
export async function localIslandFolders({ env = process.env, logs, list = readdirSync } = {}) {
  const out = [];
  if (env.UEFN_PROJECT_PATH) out.push(env.UEFN_PROJECT_PATH);
  try {
    const read = logs || (await import('./editor-execution-guard.js')).islandsFromEditorLogs;
    for (const row of await read()) if (row?.island) out.push(row.island);
  } catch { /* no logs */ }
  const root = join(env.USERPROFILE || homedir(), 'Documents', 'Fortnite Projects');
  try {
    for (const entry of list(root, { withFileTypes: true })) if (entry.isDirectory()) out.push(join(root, entry.name));
  } catch { /* no projects folder */ }
  return [...new Set(out)];
}

/** The .uefnproject on this PC whose GUID, island code or name is project_id, or null. */
export async function findLocalProject(projectId, { folders, find = findProjectFile, read = path => readFileSync(path, 'utf8'), ...opts } = {}) {
  const wanted = norm(projectId);
  if (!wanted) return null;
  for (const folder of folders || await localIslandFolders(opts)) {
    const file = find(folder);
    if (!file) continue;
    let claim;
    try { claim = parseProjectFile(read(file), file); } catch { continue; }
    const guid = nativeGuid(projectId);
    if (guid && claim.uefn_project_id === guid) return file;
    if ([claim.island_code, claim.name, basename(folder)].some(v => v && norm(v) === wanted)) return file;
  }
  return null;
}

const P4_SYNC_TIMEOUT_MS = 25 * 60 * 1000;
const PROGRESS_EVERY_MS = 5 * 60 * 1000;
export const MACHINE_COMMANDS = Object.freeze(['open', 'close', 'sync', 'sync_reopen']);

/** A launcher or p4 message, made short and free of paths and user names. */
export function shortReason(text, fallback) {
  const why = String(text || '').replace(/[A-Za-z]:\\[^\s"']*/g, '').replace(/\/(?:Users|home)\/[^\s"']*/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 160);
  return why || fallback;
}

/** The .uefnproject to act on: the one named, else the island this PC worked on last. */
export async function projectFileFor(projectId, deps = {}) {
  if (projectId) return (deps.find || findLocalProject)(projectId, deps);
  const find = deps.findFile || findProjectFile;
  for (const folder of deps.folders || await localIslandFolders(deps)) {
    const file = find(folder);
    if (file) return file;
  }
  return null;
}

/**
 * Close the editor, p4 sync with it closed, and reopen: the one sequence behind the
 * Portal's and an agent's machine commands and the local p4_sync_cycle tool.
 * command: open | close | sync | sync_reopen. deps: launch (launchEditor), p4 (runP4),
 * uefnRunning, progress(step) called as each step starts. The editor closes normally:
 * an unsaved-work prompt makes the close fail and is never answered here.
 */
export async function runMachineCommand({ command, projectFile }, deps) {
  if (!MACHINE_COMMANDS.includes(command)) return { ok: false, note: 'Unknown command.' };
  const progress = deps.progress || (() => {});
  const open = await deps.uefnRunning();
  if (command === 'open' && open) return { ok: false, note: 'UEFN is already open on this PC.' };
  if (command === 'close' && !open) return { ok: false, note: 'UEFN is not open on this PC.' };
  if (!projectFile && command !== 'sync') return { ok: false, note: 'That project is not on this PC.' };
  const steps = [];
  if (open && command !== 'open') {
    await progress('closing');
    const closed = await deps.launch({ projectPath: projectFile, action: 'close' });
    if (!closed?.ok) return { ok: false, steps, note: shortReason(closed?.error, 'UEFN did not close. It may be asking to save work.') };
    steps.push('closed');
    if (command === 'close') return { ok: true, steps };
  }
  if (command === 'sync' || command === 'sync_reopen') {
    if (!projectFile) return { ok: false, steps, note: 'No island folder on this PC to sync.' };
    // Sync only the island folder, and only once Perforce maps it and the editor is really closed.
    const scope = `${dirname(projectFile)}${projectFile.includes('\\') ? '\\' : '/'}...`;
    let mapped;
    try { mapped = await deps.p4('where', { cwd: dirname(projectFile), paths: [scope] }); } catch (error) { mapped = { ok: false, error: error?.message }; }
    if (!mapped?.ok || !String(mapped.stdout || '').trim() || /not in client view|not under client/i.test(`${mapped.stdout} ${mapped.stderr}`)) {
      return { ok: false, steps, note: 'This island folder is not in the Perforce workspace, so nothing was synced.' };
    }
    if (await deps.uefnRunning()) return { ok: false, steps, note: 'UEFN is still open, so nothing was synced.' };
    await progress('syncing');
    const beat = setInterval(() => { void progress('syncing'); }, PROGRESS_EVERY_MS);
    let synced;
    try {
      synced = await deps.p4('sync', { cwd: dirname(projectFile), paths: [scope], timeoutMs: P4_SYNC_TIMEOUT_MS });
    } catch (error) {
      synced = { ok: false, error: error?.message };
    } finally {
      clearInterval(beat);
    }
    if (!synced?.ok) return { ok: false, steps, note: shortReason(synced?.error || synced?.stderr, 'p4 sync did not finish.') };
    steps.push('synced');
    if (command === 'sync') return { ok: true, steps };
  }
  await progress('opening');
  const opened = await deps.launch({ projectPath: projectFile, action: 'launch' });
  if (!opened?.ok) return { ok: false, steps, note: shortReason(opened?.error, 'The editor did not start.') };
  steps.push('opened');
  return { ok: true, steps };
}

let running = false;

/**
 * Act on a command the check-in answer carries (from the Portal or an agent of this account).
 * Returns at once; the command runs in the background, reports each step, then done or failed.
 * deps: hosted, launch, p4, find, uefnRunning (tests). One command at a time.
 */
export function takeCommands(checkin, deps) {
  const studios = Array.isArray(checkin?.studios) ? checkin.studios : [];
  const all = studios.filter(s => s?.ok && s.command?.command_id && s.command?.command);
  const asked = all[0];
  if (!asked) return { state: 'none' };
  // One command at a time per PC: any other Studio's command in the same check-in is answered, never left as sent.
  for (const other of all.slice(1)) {
    void deps.hosted.call('studio_machine_command_report', { org_id: other.org_id, command_id: other.command.command_id, outcome: 'failed',
      note: 'This PC took a command from another Studio at the same time. Ask again.' }).catch(() => {});
  }
  const { command_id, command, project_id } = asked.command;
  const report = (outcome, extra = {}) => deps.hosted.call('studio_machine_command_report', {
    org_id: asked.org_id, command_id, outcome, ...extra, ...(extra.note ? { note: String(extra.note).slice(0, 200) } : {}),
  }).catch(() => {});
  if (running) {
    void report('failed', { note: 'This PC is already running a command.' });
    return { state: 'busy' };
  }
  running = true;
  const run = (async () => {
    try {
      const projectFile = await projectFileFor(project_id, deps);
      const p4 = deps.p4 || (async (cmd, opts) => (await import('./p4.js')).runP4(cmd, opts));
      const result = await runMachineCommand({ command, projectFile }, { ...deps, p4, progress: step => report('working', { step }) });
      return result.ok ? report('done') : report('failed', { note: result.note });
    } catch {
      return report('failed', { note: 'The command did not finish.' });
    } finally {
      running = false;
    }
  })();
  return { state: 'running', command, command_id, done: run };
}

/** Older name, kept for callers of the first version. */
export const takeLaunches = takeCommands;

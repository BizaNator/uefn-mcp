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
import { isLoreIsland, runLore } from './lore-cli.js';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createMachineCommandReceipts, machineCommandKey, machineCommandPayload, machineCommandScope } from './machine-command-receipts.js';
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
export const MACHINE_COMMANDS = Object.freeze(['open', 'close', 'sync', 'sync_reopen', 'restart']);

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
 * command: open | close | sync | sync_reopen | restart (close if open, then open; no sync). deps: launch (launchEditor), p4 (runP4),
 * uefnRunning, progress(step) called as each step starts. The editor closes normally:
 * an unsaved-work prompt makes the close fail and is never answered here.
 */
export async function runMachineCommand({ command, projectFile, projectId }, deps) {
  if (!MACHINE_COMMANDS.includes(command)) return { ok: false, note: 'Unknown command.' };
  const progress = deps.progress || (() => {});
  const open = await (command === 'open' ? deps.probeUefnRunning || deps.uefnRunning : deps.uefnRunning)();
  if (command === 'open' && open == null) return { ok: false, note: 'Could not verify whether UEFN is open on this PC.' };
  if (command === 'open' && open) return { ok: false, note: 'UEFN is already open on this PC.' };
  if (command === 'close' && !open) return { ok: false, note: 'UEFN is not open on this PC.' };
  if (!projectFile && command !== 'sync') return { ok: false, note: 'That project is not on this PC.' };
  const steps = [];
  let syncBackend;
  if (open && command !== 'open') {
    await progress('closing');
    const closed = await deps.launch({ projectPath: projectFile, action: 'close' });
    if (!closed?.ok) return { ok: false, steps, note: shortReason(closed?.error, 'UEFN did not close. It may be asking to save work.') };
    steps.push('closed');
    if (command === 'close') return { ok: true, steps };
  }
  if (command === 'sync' || command === 'sync_reopen') {
    if (!projectFile) return { ok: false, steps, note: 'No island folder on this PC to sync.' };
    const folder = dirname(projectFile);
    // Sync only the island folder, and only once its revision control knows it and the editor is really closed.
    // Perforce first (a Perforce workspace keeps working as before); a Lore island (.urc) syncs with lore.exe.
    const scope = `${folder}${projectFile.includes('\\') ? '\\' : '/'}...`;
    let mapped;
    try { mapped = await deps.p4('where', { cwd: folder, paths: [scope] }); } catch (error) { mapped = { ok: false, error: error?.message }; }
    const inP4 = mapped?.ok && String(mapped.stdout || '').trim() && !/not in client view|not under client/i.test(`${mapped.stdout} ${mapped.stderr}`);
    const mapResult = [mapped?.error, mapped?.stderr, mapped?.stdout].filter(Boolean).join(' ');
    const noPerforceMapping = /not in client view|not under client|no such file\(s\)|\bENOENT\b/i.test(mapResult)
      || (mapped?.ok && !String(mapped.stdout || '').trim());
    if (!inP4 && !noPerforceMapping) {
      return { ok: false, steps, note: 'Could not check the Perforce mapping, so nothing was synced.' };
    }
    const inLore = !inP4 && deps.perforceOnly !== true && (deps.isLoreIsland || isLoreIsland)(folder);
    if (inLore && !projectId) return { ok: false, steps, note: 'Select a registered project to sync with Lore.' };
    if (!inP4 && !inLore) {
      return { ok: false, steps, note: deps.perforceOnly === true
        ? 'This island folder is not in the Perforce workspace, so nothing was synced.'
        : 'This island folder is not in Perforce or Lore, so nothing was synced.' };
    }
    if (await deps.uefnRunning()) return { ok: false, steps, note: 'UEFN is still open, so nothing was synced.' };
    syncBackend = inP4 ? 'perforce' : 'lore';
    await progress('syncing', syncBackend);
    const beat = setInterval(() => { void progress('syncing', syncBackend); }, PROGRESS_EVERY_MS);
    let synced;
    try {
      synced = inP4
        ? await deps.p4('sync', { cwd: folder, paths: [scope], timeoutMs: P4_SYNC_TIMEOUT_MS })
        : await (deps.lore || runLore)(['sync'], { cwd: folder, timeoutMs: P4_SYNC_TIMEOUT_MS, beforeSync: async () => !await deps.uefnRunning() });
    } catch (error) {
      synced = { ok: false, error: error?.message };
    } finally {
      clearInterval(beat);
    }
    if (!synced?.ok) return { ok: false, steps, note: shortReason(synced?.error || synced?.stderr, inP4 ? 'p4 sync did not finish.' : 'Lore sync did not finish.') };
    steps.push('synced');
    if (command === 'sync') return { ok: true, steps, ...(syncBackend === 'lore' ? { syncBackend } : {}) };
  }
  await progress('opening', syncBackend);
  const opened = await deps.launch({ projectPath: projectFile, action: 'launch' });
  if (!opened?.ok) {
    // The helper verified its own editor process. Project readiness remains a separate outcome.
    if (opened?.launchStartedVerified === true) {
      steps.push('started');
      return { ok: false, startedOnly: true, steps, note: STARTED_WITHOUT_READINESS };
    }
    return { ok: false, steps, note: shortReason(opened?.error, 'The editor did not start.') };
  }
  steps.push('opened');
  return { ok: true, steps, ...(syncBackend === 'lore' ? { syncBackend } : {}) };
}

export const STARTED_WITHOUT_READINESS = 'UEFN started. Project readiness could not be verified.';

let running;
/** True while this process runs a machine command (open, close, sync, ...). */
export function machineCommandRunning() { return Boolean(running); }
const sessionReceipts = createMachineCommandReceipts();
const incomplete = { outcome: 'failed', note: 'The command did not finish.' };
const busyReceipt = { outcome: 'failed', note: 'This PC is already running a command.' };
const knownNotes = new Set([
  'Unknown command.',
  'UEFN is already open on this PC.',
  'Could not verify whether UEFN is open on this PC.',
  'UEFN is not open on this PC.',
  'That project is not on this PC.',
  'No island folder on this PC to sync.',
  'UEFN did not close. It may be asking to save work.',
  'This island folder is not in the Perforce workspace, so nothing was synced.',
  'This island folder is not in Perforce or Lore, so nothing was synced.',
  'Lore sync did not finish.',
  'Lore sync timed out.',
  'Select a registered project to sync with Lore.',
  'Could not verify Lore workspace status, so nothing was synced.',
  'Lore has local changes or diverged revisions. Nothing was synced.',
  'The installed Lore CLI was not found.',
  'Could not check the Perforce mapping, so nothing was synced.',
  'UEFN is still open, so nothing was synced.',
  'p4 sync did not finish.',
  'The editor did not start.',
]);

const receiptUnavailable = { outcome: 'failed', note: 'The local command receipt is unavailable. The PC skipped this delivery.' };

async function reportCommand(deps, org_id, command_id, fields) {
  const args = { org_id, command_id, ...fields };
  try {
    await (deps.report ? deps.report(args) : deps.hosted.call('studio_machine_command_report', args));
    return true;
  } catch { return false; }
}

async function reportTerminal(deps, receipts, key, delivery, fields) {
  receipts.attempted(key);
  const reported = await reportCommand(deps, delivery.org_id, delivery.command_id, fields);
  if (reported) receipts.acknowledge(key);
  return reported;
}

/** Act on authenticated commands, running at most one editor action at a time. */
export function takeCommands(checkin, deps) {
  const studios = Array.isArray(checkin?.studios) ? checkin.studios : [];
  const commands = studios.filter(s => s?.ok && s.command?.command_id && s.command?.command);
  if (!deps.accountUid) return { state: commands.length ? 'unverified' : 'none' };
  const endpoint = deps.endpoint || deps.hosted?.url || '';
  const scope = machineCommandScope(endpoint, deps.accountUid);
  const receipts = deps.receipts || sessionReceipts;
  const handled = new Set();
  const actions = commands.map(studio => {
    const key = machineCommandKey(endpoint, deps.accountUid, studio.org_id, studio.command.command_id);
    handled.add(key);
    return takeCommand(studio, deps, receipts, key, scope);
  });
  let pending = [];
  try { pending = receipts.pending(scope); } catch { /* No outcome can safely be replayed from a damaged journal. */ }
  const due = pending.filter(([key]) => !handled.has(key) && running?.key !== key).slice(0, 4);
  const retry = due.length && Promise.all(due.map(([key, prior]) => reportTerminal(deps, receipts, key, prior.delivery, prior.terminal)));
  return actions.find(action => action.state === 'running') || actions[0] || (retry ? { state: 'report_retry', done: retry } : { state: 'none' });
}

function takeCommand(asked, deps, receipts, key, scope) {
  if (!asked.org_id) return { state: 'unverified' };
  const { command_id, command, project_id } = asked.command;
  const fingerprint = machineCommandPayload(command, project_id);
  const delivery = { scope, org_id: asked.org_id, command_id };
  const report = terminal => reportTerminal(deps, receipts, key, delivery, terminal);

  if (running?.key === key) {
    if (running.fingerprint !== fingerprint) return { state: 'conflict' };
    return { state: 'duplicate', done: running.done };
  }
  try {
    const prior = receipts.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) return { state: 'conflict' };
      // An interrupted execution might already have changed the editor or workspace.
      // A restarted client cannot distinguish success from a partial action.
      const terminal = prior.terminal || incomplete;
      if (!prior.terminal) receipts.save(key, fingerprint, terminal, delivery);
      return { state: 'replayed', done: report(terminal) };
    }
    if (running) {
      receipts.save(key, fingerprint, busyReceipt, delivery);
      return { state: 'busy', done: report(busyReceipt) };
    }
    receipts.save(key, fingerprint);
  } catch {
    return { state: 'receipt_unavailable', done: reportCommand(deps, asked.org_id, command_id, receiptUnavailable) };
  }

  const current = { key, fingerprint, done: null };
  running = current;
  current.done = (async () => {
    let terminal = incomplete;
    try {
      const projectFile = await projectFileFor(project_id, deps);
      const p4 = deps.p4 || (async (cmd, opts) => (await import('./p4.js')).runP4(cmd, opts));
      const result = await runMachineCommand({ command, projectFile, projectId: project_id }, {
        ...deps, p4, progress: (step, backend) => reportCommand(deps, asked.org_id, command_id, {
          outcome: 'working', step, ...(backend === 'lore' ? { note: 'Syncing with Lore.' } : {}),
        }),
      });
      if (result.startedOnly) terminal = { outcome: 'done', note: STARTED_WITHOUT_READINESS };
      else if (result.ok) terminal = { outcome: 'done', ...(result.syncBackend === 'lore' ? { note: 'Synced with Lore.' } : {}) };
      else if (knownNotes.has(result.note)) terminal = { outcome: 'failed', note: result.note };
    } catch { /* Retain the ambiguous outcome without retrying the editor action. */ }
    try { receipts.save(key, fingerprint, terminal, delivery); } catch { /* The started marker still fences a restart. */ }
    try {
      return await report(terminal);
    } finally {
      running = undefined;
    }
  })();
  return { state: 'running', command, command_id, done: current.done };
}

/** Older name, kept for callers of the first version. */
export const takeLaunches = takeCommands;

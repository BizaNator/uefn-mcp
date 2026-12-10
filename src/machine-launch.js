// Open UEFN on this PC when a person asked for it in the Portal (VISL-550 Lane Q).
//
// studio_machine_checkin_all hands a request to this PC once, in one Studio's entry, as
// launch { launch_id, project_id }. The server only does that for the same account that
// checked this PC in, while UEFN is closed here. This module finds that project on disk,
// opens it with the normal local launcher (launch_editor, no force: it refuses while a
// person is using this desktop), and reports opened or failed. One launch at a time.
// The report carries no path or user name.
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { findProjectFile, normalizeGuid, parseProjectFile } from './project-identity.js';

const norm = value => String(value || '').trim().toLowerCase().replace(/[{}]/g, '');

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
    const guid = normalizeGuid(projectId);
    if (guid && claim.uefn_project_id === guid) return file;
    if ([claim.island_code, claim.name, basename(folder)].some(v => v && norm(v) === wanted)) return file;
  }
  return null;
}

let launching = false;

/**
 * Act on any launch the check-in answer carries. Returns at once; the launch runs in the
 * background and reports when done. deps: hosted, launch, find, uefnRunning (tests).
 */
export function takeLaunches(checkin, deps) {
  const studios = Array.isArray(checkin?.studios) ? checkin.studios : [];
  const asked = studios.find(s => s?.ok && s.launch?.launch_id && s.launch?.project_id);
  if (!asked) return { state: 'none' };
  const report = (outcome, note) => deps.hosted.call('studio_machine_launch_report', {
    org_id: asked.org_id, launch_id: asked.launch.launch_id, outcome, ...(note ? { note: String(note).slice(0, 200) } : {}),
  }).catch(() => {});
  if (launching) {
    void report('failed', 'This PC is already opening a project.');
    return { state: 'busy' };
  }
  launching = true;
  const run = (async () => {
    try {
      if (await deps.uefnRunning()) return report('failed', 'UEFN is already open on this PC.');
      const file = await (deps.find || findLocalProject)(asked.launch.project_id);
      if (!file) return report('failed', 'That project is not on this PC.');
      const result = await deps.launch({ projectPath: file, action: 'launch' });
      if (result?.ok) return report('opened');
      // The launcher's own words can hold a path; send only a short reason without one.
      const why = String(result?.error || 'The editor did not start.').replace(/[A-Za-z]:\\[^\s"']*/g, '').replace(/\/(?:Users|home)\/[^\s"']*/g, '').trim();
      return report('failed', why || 'The editor did not start.');
    } catch {
      return report('failed', 'The editor did not start.');
    } finally {
      launching = false;
    }
  })();
  return { state: 'launching', launch_id: asked.launch.launch_id, done: run };
}

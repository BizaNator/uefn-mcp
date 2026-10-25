// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Verse file-count budget (check_verse_file_budget, session toolset).
//
// Launch Session rejects a module that stages too many .verse files:
//   LogValkyrie: Error: FlowStep_ResolveSessionCandidates(): Candidate module
//   [<guid>] failed validation with error: [candidate_handler_too_many_staged_files][]
// Measured on 42.40: 958 and 968 staged .verse files passed, 1,005 and 1,016
// failed, so the cap sits between 969 and 987 (community-measured; no Epic
// ticket or doc). It is not the total file count and not assets. A2RV2O is the
// forum reporter's internal bug-database reference on an Epic Developer
// Community thread, not an Epic ticket; Epic has not ticketed this cap and
// Epic docs do not document it. FORT-1149996 on that thread is the separate
// memory issue. The default budget (950) keeps a margin under the lowest
// observed failure.
//
// Read-only: walks the project's Content folders and, when present, the staged
// upload copy under %LOCALAPPDATA%/UnrealEditorFortnite/Intermediate/
// ValkyrieUploadTemp/<module>/Content. Writes nothing, uploads nothing.

import { promises as fs } from 'fs';
import { basename, join, relative, resolve, sep } from 'path';

export const DEFAULT_VERSE_FILE_BUDGET = 950;
export const TOO_MANY_STAGED_FILES = 'candidate_handler_too_many_staged_files';
export const OBSERVED_CAP = Object.freeze({
  last_pass: 968,
  first_fail: 1005,
  cap_range: '969-987',
  report_ref: 'A2RV2O',
  source: 'community-measured; Epic forum report, no Epic ticket; Epic docs silent',
});
export const TOO_MANY_STAGED_EXPLANATION =
  'Launch Session rejected the module because it stages too many .verse files (candidate_handler_too_many_staged_files). ' +
  'It is a .verse file-count cap, not total files or assets: measured passes at 958 and 968 staged .verse files, failures at 1,005 and 1,016 ' +
  '(measured cap between 969 and 987 (community-measured; no Epic ticket or doc)). Merge or delete .verse files (digests do not count) until check_verse_file_budget is under budget, then launch again.';

// Directory names never walked: build output, OFPA actor/object packages (no
// .verse, tens of thousands of files), VCS and tool folders.
const SKIP_DIRS = new Set(['saved', 'intermediate', '__externalactors__', '__externalobjects__', 'node_modules']);

/** True for a file Epic stages as Verse source: *.verse, not *.digest.verse. */
export function isCountedVerseFile(name) {
  const n = name.toLowerCase();
  return n.endsWith('.verse') && !n.endsWith('.digest.verse');
}

/**
 * Count Verse source files under one folder. Skips *.digest.verse, *.v,
 * *.verse.old (not *.verse), Saved/Intermediate, OFPA folders, dot-folders and
 * symlinks. Returns { root, count, folders: Map<relFolder, n> }.
 */
export async function countVerseFiles(root) {
  const abs = resolve(root);
  const folders = new Map();
  let count = 0;
  const stack = [abs];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    let here = 0;
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        const lower = e.name.toLowerCase();
        if (lower.startsWith('.') || SKIP_DIRS.has(lower)) continue;
        stack.push(join(dir, e.name));
      } else if (e.isFile() && isCountedVerseFile(e.name)) {
        here++;
      }
    }
    if (here) {
      const rel = relative(abs, dir).split(sep).join('/') || '.';
      folders.set(rel, (folders.get(rel) || 0) + here);
      count += here;
    }
  }
  return { root: abs, count, folders };
}

function topFolders(folders, limit = 10) {
  return [...folders.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([folder, files]) => ({ folder, files }));
}

async function isDir(p) {
  const st = await fs.stat(p).catch(() => null);
  return Boolean(st?.isDirectory());
}

/** Island folder from UEFN_PROJECT_PATH / a .uefnproject path / a folder. */
export function islandFromPath(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  return s.toLowerCase().endsWith('.uefnproject') ? resolve(s, '..') : resolve(s);
}

/**
 * The project's Content roots: <island>/Content plus each <island>/Plugins/<name>/Content.
 * A path that is itself a Content folder (no Plugins/, no .uefnproject) is used as-is.
 */
export async function projectContentRoots(island) {
  const roots = [];
  if (await isDir(join(island, 'Content'))) roots.push(join(island, 'Content'));
  const plugins = join(island, 'Plugins');
  if (await isDir(plugins)) {
    const entries = await fs.readdir(plugins, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const c = join(plugins, e.name, 'Content');
      if (await isDir(c)) roots.push(c);
    }
  }
  if (!roots.length && await isDir(island)) roots.push(island);
  return roots;
}

export function valkyrieUploadTempDir(env = process.env) {
  const local = env.LOCALAPPDATA || (env.USERPROFILE ? join(env.USERPROFILE, 'AppData', 'Local') : '');
  return local ? join(local, 'UnrealEditorFortnite', 'Intermediate', 'ValkyrieUploadTemp') : '';
}

async function readJson(p) {
  try {
    // .uplugin files are JSON; tolerate a BOM.
    return JSON.parse((await fs.readFile(p, 'utf8')).replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

/** Staged upload modules: [{ module, dir, friendlyName, versePath, mtime }]. */
export async function listStagedModules(env = process.env) {
  const base = valkyrieUploadTempDir(env);
  if (!base || !(await isDir(base))) return [];
  const entries = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = join(base, e.name);
    const plugin = await readJson(join(dir, `${e.name}.uplugin`));
    const content = join(dir, 'Content');
    const st = await fs.stat(content).catch(() => null);
    out.push({
      module: e.name,
      dir,
      content: st?.isDirectory() ? content : null,
      friendlyName: plugin?.FriendlyName || null,
      versePath: plugin?.VersePath || null,
      stagedAt: st ? st.mtime.toISOString() : null,
    });
  }
  return out;
}

/** Pick the staged module: explicit id, else FriendlyName / VersePath leaf == project name. */
export function pickStagedModule(modules, { module, projectName } = {}) {
  if (module) return modules.find((m) => m.module.toLowerCase() === String(module).toLowerCase()) || null;
  const want = String(projectName || '').toLowerCase();
  if (!want) return null;
  return modules.find((m) => (m.friendlyName || '').toLowerCase() === want
    || (m.versePath || '').split('/').pop().toLowerCase() === want) || null;
}

export function budgetStatus(count, budget, warnRatio = 0.95) {
  if (count > budget) return 'over';
  if (count >= Math.floor(budget * warnRatio)) return 'warn';
  return 'ok';
}

/**
 * Count staged .verse files against the Launch Session cap.
 *
 * @param {{ projectPath?: string, budget?: number, module?: string, projectName?: string,
 *           includeStaged?: boolean, env?: object }} opts
 */
export async function checkVerseFileBudget({
  projectPath, budget, module, projectName, includeStaged = true, env = process.env,
} = {}) {
  const limit = Number.isFinite(Number(budget)) && Number(budget) > 0 ? Math.floor(Number(budget)) : DEFAULT_VERSE_FILE_BUDGET;
  const island = islandFromPath(projectPath || env.UEFN_PROJECT_PATH || '');
  const name = projectName || env.UEFN_PROJECT_NAME || (island ? basename(island) : '');

  const result = {
    ok: true,
    budget: limit,
    observed_cap: OBSERVED_CAP,
    counted: '*.verse under Content (excludes *.digest.verse, *.v, *.verse.old, Saved/, Intermediate/, __ExternalActors__/, __ExternalObjects__/)',
  };

  let project = null;
  if (island && await isDir(island)) {
    const roots = await projectContentRoots(island);
    const merged = new Map();
    const perRoot = [];
    let total = 0;
    for (const r of roots) {
      const c = await countVerseFiles(r);
      perRoot.push({ root: c.root, count: c.count });
      total += c.count;
      const prefix = relative(island, c.root).split(sep).join('/');
      for (const [f, n] of c.folders) merged.set(prefix && f !== '.' ? `${prefix}/${f}` : (prefix || f), n);
    }
    project = { island, project_name: name || null, count: total, roots: perRoot, top_folders: topFolders(merged) };
  } else {
    result.project_note = island ? `project folder not found: ${island}` : 'No project path. Pass projectPath or set UEFN_PROJECT_PATH.';
  }

  let staged = null;
  if (includeStaged) {
    const modules = await listStagedModules(env);
    const pick = pickStagedModule(modules, { module, projectName: name });
    if (pick?.content) {
      const c = await countVerseFiles(pick.content);
      staged = {
        module: pick.module, friendly_name: pick.friendlyName, content: pick.content,
        staged_at: pick.stagedAt, count: c.count, top_folders: topFolders(c.folders),
        note: 'Copy staged by the last Launch Session / upload. It can lag the source until the next launch.',
      };
    } else if (modules.length) {
      staged = {
        found: false,
        reason: module ? `module ${module} not under ${valkyrieUploadTempDir(env)}` : `no staged module named ${name || '(unknown project)'}`,
        modules: modules.map((m) => ({ module: m.module, friendly_name: m.friendlyName, staged_at: m.stagedAt })),
      };
    }
  }

  const counts = [project?.count, staged?.count].filter((n) => Number.isFinite(n));
  if (!counts.length) {
    return { ...result, ok: false, error: result.project_note || 'Nothing to count.', staged };
  }
  const count = Math.max(...counts);
  result.count = count;
  result.status = budgetStatus(count, limit);
  result.status_basis = staged?.count != null && project?.count != null
    ? (staged.count > project.count ? 'staged copy (higher than source)' : 'project source')
    : (project ? 'project source' : 'staged copy');
  result.headroom = limit - count;
  result.top_folders = (staged?.count === count && staged.top_folders) || project?.top_folders || [];
  if (project) result.project = project;
  if (staged) result.staged = staged;
  if (result.status !== 'ok') {
    result.advice = result.status === 'over'
      ? `Over budget by ${count - limit}. Launch Session is likely to fail with ${TOO_MANY_STAGED_FILES}. Merge small .verse files or delete unused ones (start with top_folders), then re-check.`
      : `Within ${limit - count} file(s) of the budget. Plan merges before adding .verse files.`;
  }
  return result;
}

/** Scan log lines for the too-many-staged-files rejection. Newest last. */
export function findTooManyStagedFiles(lines) {
  const hits = [];
  for (const line of lines || []) {
    if (!line || !line.includes(TOO_MANY_STAGED_FILES)) continue;
    const m = /Candidate module \[([^\]]*)\]/.exec(line);
    const ts = /^\[(\d{4}\.\d{2}\.\d{2}-\d{2}\.\d{2}\.\d{2}):\d+\]/.exec(line);
    hits.push({ module: m ? m[1] : null, at: ts ? ts[1] : null, line: line.trim() });
  }
  return hits;
}

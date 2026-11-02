// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// scan_duplicate_folder_names — read-only pre-publish check.
//
// Since 43.00, Verse modules that hold reflected assets no longer need an
// accessibility specifier, so more folder (module) names are visible across
// the whole project. Two folders with the same name in different places (for
// example A/Textures and B/Textures) can make a Verse reference to that name
// ambiguous: "Ambiguous identifier; could be (...A:)Textures or (...B:)Textures".
// The Creator Portal reports it as verse_validate_publish_error.
//
// The editor half lists folders under the project content root through the
// asset registry (read-only; no load, no save, no rename). The grouping half
// is pure JS so it can be tested without an editor.

import { withAssetPrelude } from './editor-prelude.js';

const DEFAULT_LIMIT = 100;
const MAX_FOLDERS = 20000;

function cleanRoot(root) {
  const s = String(root ?? '').trim();
  if (!s) return '';
  if (!s.startsWith('/') || s.includes('..') || /[\\'"\n\r]/.test(s)) {
    throw new Error(`root must be a content path like "/MyProject" (got ${JSON.stringify(s)})`);
  }
  return s.replace(/\/+$/, '') || '/';
}

/**
 * Python snippet that returns {root, folders:[...], truncated}.
 * Empty root = the open project's content root (first segment of the editor
 * world path), the same rule get_project_info uses.
 */
export function buildListContentFolders({ root = '', maxFolders = MAX_FOLDERS } = {}) {
  const r = JSON.stringify(cleanRoot(root));
  const cap = Number.isFinite(maxFolders) ? Math.max(1, Math.floor(maxFolders)) : MAX_FOLDERS;
  return withAssetPrelude(`
_root = ${r}
if not _root:
    try:
        _wp = unreal.EditorLevelLibrary.get_editor_world().get_path_name()
        _seg = _wp.split("/")
        _root = "/" + _seg[1] if len(_seg) > 1 and _seg[1] else ""
    except Exception:
        _root = ""
_folders = []
_err = None
_source = None
if _root:
    try:
        _sub = _AR.get_sub_paths(_root, True)
        if _sub is not None:
            _folders = [str(_p) for _p in _sub]
            _source = "asset_registry.get_sub_paths"
    except Exception as _e:
        _err = str(_e)
    if _source is None:
        try:
            for _p in unreal.EditorAssetLibrary.list_assets(_root, recursive=True, include_folder=True):
                _p = str(_p)
                if _p.endswith("/"):
                    _folders.append(_p.rstrip("/"))
            _source = "editor_asset_library.list_assets"
            _err = None
        except Exception as _e:
            _err = (_err + "; " if _err else "") + str(_e)
_truncated = len(_folders) > ${cap}
RESULT = {"root": _root or None, "folders": _folders[:${cap}], "truncated": _truncated,
          "source": _source, "error": _err}
`);
}

/**
 * Group folders by their last path segment and report names that appear in
 * more than one place. Verse identifiers are case-sensitive, so exact-name
 * groups are the ambiguity risk; names that differ only by case are listed
 * separately as low risk.
 */
export function findDuplicateFolderNames(folders, { root = '', ignore = [], limit = DEFAULT_LIMIT } = {}) {
  const base = String(root || '').replace(/\/+$/, '');
  const ignored = new Set((ignore || []).map((n) => String(n)));
  const seen = new Set();
  const exact = new Map();
  for (const raw of folders || []) {
    const path = String(raw || '').replace(/\/+$/, '');
    if (!path || seen.has(path)) continue;
    if (base && path !== base && !path.startsWith(`${base}/`)) continue;
    if (base && path === base) continue;
    seen.add(path);
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (!name || ignored.has(name) || name.startsWith('__')) continue;
    if (!exact.has(name)) exact.set(name, []);
    exact.get(name).push(path);
  }
  const lim = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : DEFAULT_LIMIT;
  const duplicates = [...exact.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([name, paths]) => ({ name, count: paths.length, paths: paths.sort() }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const folded = new Map();
  for (const name of exact.keys()) {
    const k = name.toLowerCase();
    if (!folded.has(k)) folded.set(k, []);
    folded.get(k).push(name);
  }
  const caseOnly = [...folded.values()]
    .filter((names) => names.length > 1)
    .map((names) => ({ names: names.sort(), paths: names.flatMap((n) => exact.get(n)).sort() }));
  return {
    ok: true,
    root: base || null,
    folders_scanned: seen.size,
    duplicate_count: duplicates.length,
    duplicates: duplicates.slice(0, lim),
    case_only: caseOnly.slice(0, lim),
    truncated: duplicates.length > lim || caseOnly.length > lim,
    risk: duplicates.length ? 'ambiguous_identifier_possible' : 'none_found',
    guidance: duplicates.length
      ? 'Since 43.00, folders with reflected assets are visible project-wide. A Verse reference to a name listed here can fail publish validation with "Ambiguous identifier" (verse_validate_publish_error). Rename one folder to a unique name, or qualify the Verse reference with its full module path. Not every duplicate breaks the build: only names your Verse code refers to. Details: get_skill(\'uefn-epic-update-troubleshooting\').'
      : 'No duplicate folder names under this root.',
    read_only: true,
  };
}

/** Run the editor half, then group. `run` is runEditorPython-shaped. */
export async function scanDuplicateFolderNames({ root = '', ignore = [], limit } = {}, { run, timeoutMs = 90_000 } = {}) {
  const out = await run(buildListContentFolders({ root }), { timeoutMs });
  if (!out?.ok) return { ok: false, error: out?.error || 'editor call failed', editor: out };
  const res = out.result || {};
  if (!res.root) return { ok: false, error: 'could not resolve the project content root; pass root (for example "/MyProject")', editor: res };
  if (res.error && !(res.folders || []).length) return { ok: false, error: res.error, root: res.root };
  const report = findDuplicateFolderNames(res.folders || [], { root: res.root, ignore, limit });
  return { ...report, source: res.source, folder_list_truncated: !!res.truncated };
}

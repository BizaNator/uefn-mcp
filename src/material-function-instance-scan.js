// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// scan_material_function_instances — read-only pre-publish check.
//
// FORT-954202 (Epic To Do; community follow-up 2 Nov 2026): a
// MaterialFunctionInstance asset references the editor-only data class
// /Script/Engine.MaterialFunctionInterfaceEditorOnlyData, which is missing
// from the 43.00 class allow-list, so every such asset fails UEFN validation
// and cannot ship. This lists those assets by class through the asset
// registry. It does not open, change, move or delete anything.
//
// This is one rule of the still-missing pre-publish asset scan; it does not
// walk asset references.

import { withAssetPrelude } from './editor-prelude.js';

export const MFI_CLASS = 'MaterialFunctionInstance';
export const MFI_EDITOR_ONLY_CLASS = '/Script/Engine.MaterialFunctionInterfaceEditorOnlyData';
const MAX_ASSETS = 5000;
const DEFAULT_LIMIT = 200;

function cleanRoot(root) {
  const s = String(root ?? '').trim();
  if (!s) return '';
  if (!s.startsWith('/') || s.includes('..') || /[\\'"\n\r]/.test(s)) {
    throw new Error(`root must be a content path like "/MyProject" (got ${JSON.stringify(s)})`);
  }
  return s.replace(/\/+$/, '') || '/';
}

/** Python snippet that returns {root, assets:[{path, class}], truncated, source, error}. */
export function buildListMaterialFunctionInstances({ root = '', maxAssets = MAX_ASSETS } = {}) {
  const r = JSON.stringify(cleanRoot(root));
  const cap = Number.isFinite(maxAssets) ? Math.max(1, Math.floor(maxAssets)) : MAX_ASSETS;
  return withAssetPrelude(`
_root = ${r}
if not _root:
    try:
        _wp = unreal.EditorLevelLibrary.get_editor_world().get_path_name()
        _seg = _wp.split("/")
        _root = "/" + _seg[1] if len(_seg) > 1 and _seg[1] else ""
    except Exception:
        _root = ""
_assets = []
_err = None
_source = None
if _root:
    try:
        _f = unreal.ARFilter(package_paths=[_root], recursive_paths=True, recursive_classes=False,
                             class_paths=[unreal.TopLevelAssetPath("/Script/Engine", "${MFI_CLASS}")])
        for _a in _AR.get_assets(_f) or []:
            _c = str(_a.asset_class_path.asset_name)
            if _c == "${MFI_CLASS}":
                _assets.append({"path": str(_a.package_name), "class": _c})
        _source = "asset_registry.get_assets(class_paths)"
    except Exception as _e:
        _err = str(_e)
    if _source is None:
        try:
            for _a in _AR.get_assets_by_path(_root, recursive=True) or []:
                _c = str(_a.asset_class_path.asset_name)
                if _c == "${MFI_CLASS}":
                    _assets.append({"path": str(_a.package_name), "class": _c})
            _source = "asset_registry.get_assets_by_path"
            _err = None
        except Exception as _e:
            _err = (_err + "; " if _err else "") + str(_e)
_truncated = len(_assets) > ${cap}
RESULT = {"root": _root or None, "assets": _assets[:${cap}], "truncated": _truncated,
          "source": _source, "error": _err}
`);
}

/** Pure report over the editor list. Only exact class MaterialFunctionInstance counts. */
export function reportMaterialFunctionInstances(assets, { root = '', limit = DEFAULT_LIMIT } = {}) {
  const base = String(root || '').replace(/\/+$/, '');
  const seen = new Set();
  const hits = [];
  for (const a of assets || []) {
    const path = String(a?.path || '');
    if (!path || seen.has(path)) continue;
    if (String(a?.class || '') !== MFI_CLASS) continue;
    if (base && path !== base && !path.startsWith(`${base}/`)) continue;
    seen.add(path);
    hits.push(path);
  }
  hits.sort();
  const lim = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : DEFAULT_LIMIT;
  return {
    ok: true,
    root: base || null,
    count: hits.length,
    assets: hits.slice(0, lim).map((path) => ({ path, class: MFI_CLASS, rule: 'mfi_editor_only_data_not_allowlisted' })),
    truncated: hits.length > lim,
    risk: hits.length ? 'validation_failure_expected' : 'none_found',
    ticket: 'FORT-954202',
    editorOnlyDataClass: MFI_EDITOR_ONLY_CLASS,
    forum: 'https://forums.unrealengine.com/t/2849008',
    guidance: hits.length
      ? `MaterialFunctionInstance assets fail UEFN validation: their editor-only data class ${MFI_EDITOR_ONLY_CLASS} is not on the class allow-list (Epic FORT-954202, still present in 43.00 per a community report). No setting fixes it and this tool changes nothing. Replace each instance in the editor (an untested option is a plain Material Function with the same values), then run check_validation. Details: get_skill('uefn-epic-update-troubleshooting').`
      : 'No MaterialFunctionInstance assets under this root.',
    read_only: true,
  };
}

function editorDown(error) {
  return { ok: false, read_only: true, editor: 'unreachable', error };
}

/** Run the editor half, then report. `run` is runEditorPython-shaped.
 * A missing relay, a thrown connect error, or a bad root returns ok:false.
 * Nothing is written in any of those cases. */
export async function scanMaterialFunctionInstances({ root = '', limit } = {}, { run, timeoutMs = 90_000 } = {}) {
  if (typeof run !== 'function') return editorDown('editor relay is not connected');
  let code;
  try {
    code = buildListMaterialFunctionInstances({ root });
  } catch (err) {
    return { ok: false, read_only: true, error: err?.message || 'bad root' };
  }
  let out;
  try {
    out = await run(code, { timeoutMs });
  } catch (err) {
    return editorDown(err?.message || 'editor call failed');
  }
  if (!out?.ok) return { ok: false, read_only: true, error: out?.error || 'editor call failed', editor: out };
  const res = out.result || {};
  if (!res.root) return { ok: false, read_only: true, error: 'could not resolve the project content root; pass root (for example "/MyProject")', editor: res };
  const assets = Array.isArray(res.assets) ? res.assets : [];
  if (!Array.isArray(res.assets) || (res.error && assets.length === 0)) {
    return { ok: false, read_only: true, error: res.error || 'editor returned no asset list', root: res.root };
  }
  const report = reportMaterialFunctionInstances(assets, { root: res.root, limit });
  return {
    ...report,
    source: res.source,
    asset_list_truncated: !!res.truncated,
    ...(res.error ? { warning: res.error } : {}),
  };
}

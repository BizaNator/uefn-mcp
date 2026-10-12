// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// search_assets — broader Content Browser search than list_assets
// (which defaults to BlueprintGeneratedClass under /Game/Creative/Sets).
// Default here is /Game, any class. Empty className = any class.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withAssetPrelude } from './editor-prelude.js';

export function buildSearchAssets({
  directory = '/Game',
  keyword = '',
  className = '',
  recursive = true,
  limit = 50,
} = {}) {
  const p = JSON.stringify(directory || '/Game');
  const kw = JSON.stringify(keyword || '');
  const cls = JSON.stringify(className || '');
  const rec = recursive ? 'True' : 'False';
  const lim = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 50;
  return withAssetPrelude(`
_path = ${p}
_kw = ${kw}.lower()
_cls = ${cls}
_filter = unreal.ARFilter(
    package_paths=[_path], recursive_paths=${rec},
    class_names=[_cls] if _cls else [],
)
_out = []
_total = 0
for _a in _AR.get_assets(_filter):
    _name = str(_a.asset_name)
    _pkg = str(_a.package_name)
    if _kw and _kw not in _name.lower() and _kw not in _pkg.lower():
        continue
    _total += 1
    if len(_out) < ${lim}:
        _out.append(_asset_brief(_a))
RESULT = {"matched": _total, "returned": len(_out), "assets": _out,
          "directory": _path, "class_name": _cls or None, "recursive": ${rec}}
`);
}

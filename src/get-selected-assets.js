// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// get_selected_assets — what is highlighted in the Content Browser right now?
// Read-only. Empty count means nothing is picked there.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withAssetPrelude } from './editor-prelude.js';

export function buildGetSelectedAssets() {
  return withAssetPrelude(`
try:
    _sel = list(unreal.EditorUtilityLibrary.get_selected_assets())
except Exception as _e:
    RESULT = {"error": "EditorUtilityLibrary.get_selected_assets failed: " + str(_e)}
else:
    _out = []
    for _obj in _sel:
        try:
            _data = unreal.EditorAssetLibrary.find_asset_data(_obj.get_path_name())
            if _data is not None:
                _out.append(_asset_brief(_data))
            else:
                _out.append({"name": _obj.get_name(), "path": _obj.get_path_name()})
        except Exception as _e:
            _out.append({"error": str(_e)})
    RESULT = {"count": len(_out), "assets": _out}
`);
}

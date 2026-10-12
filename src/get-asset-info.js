// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// get_asset_info — what is this asset? Read-only name, class, place-ready
// load_path. Use does_asset_exist for a cheap yes/no.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withAssetPrelude } from './editor-prelude.js';

export function buildGetAssetInfo({ assetPath }) {
  const ap = JSON.stringify(assetPath);
  return withAssetPrelude(`
_ap = ${ap}
_data = None
try:
    _data = unreal.EditorAssetLibrary.find_asset_data(_ap)
except Exception as _e:
    RESULT = {"error": "find_asset_data failed: " + str(_e), "asset_path": _ap}
    _data = False
if _data is None:
    RESULT = {"error": "Asset not found: " + _ap, "exists": False, "asset_path": _ap}
elif _data is not False:
    _info = _asset_brief(_data)
    _info["exists"] = True
    _info["asset_path"] = _ap
    RESULT = _info
`);
}

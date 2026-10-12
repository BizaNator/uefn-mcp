// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// save_asset — save this one dirty asset.
// To save the whole island silently (no blocking modal) use save_editor.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withAssetPrelude } from './editor-prelude.js';

export function buildSaveAsset({ assetPath }) {
  const ap = JSON.stringify(assetPath);
  return withAssetPrelude(`
_ap = ${ap}
try:
    _ok = bool(unreal.EditorAssetLibrary.save_asset(_ap))
    RESULT = {"success": _ok, "asset_path": _ap}
except Exception as _e:
    RESULT = {"error": "save_asset failed: " + str(_e), "asset_path": _ap}
`);
}

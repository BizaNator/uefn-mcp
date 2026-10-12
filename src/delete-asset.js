// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// delete_asset — permanently delete an asset you authored.
// Destructive. Do not point this at Fortnite library content.
// This is not delete_actor (placed level actors).
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withAssetPrelude } from './editor-prelude.js';

export function buildDeleteAsset({ assetPath }) {
  const ap = JSON.stringify(assetPath);
  return withAssetPrelude(`
_ap = ${ap}
try:
    _ok = bool(unreal.EditorAssetLibrary.delete_asset(_ap))
    RESULT = {"success": _ok, "asset_path": _ap}
except Exception as _e:
    RESULT = {"error": "delete_asset failed: " + str(_e), "asset_path": _ap}
`);
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// does_asset_exist — cheap yes/no against the live asset registry.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withAssetPrelude } from './editor-prelude.js';

export function buildDoesAssetExist({ assetPath }) {
  const ap = JSON.stringify(assetPath);
  return withAssetPrelude(`
_ap = ${ap}
try:
    _exists = bool(unreal.EditorAssetLibrary.does_asset_exist(_ap))
    RESULT = {"exists": _exists, "asset_path": _ap}
except Exception as _e:
    RESULT = {"error": "does_asset_exist failed: " + str(_e), "asset_path": _ap}
`);
}

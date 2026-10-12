// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// rename_asset — rename or move an asset you authored in this project.
// Cooked Fortnite content under /Game/Creative will typically refuse.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withAssetPrelude } from './editor-prelude.js';

export function buildRenameAsset({ oldPath, newPath }) {
  const oldP = JSON.stringify(oldPath);
  const newP = JSON.stringify(newPath);
  return withAssetPrelude(`
_old = ${oldP}; _new = ${newP}
try:
    _ok = bool(unreal.EditorAssetLibrary.rename_asset(_old, _new))
    RESULT = {"success": _ok, "old_path": _old, "new_path": _new}
except Exception as _e:
    RESULT = {"error": "rename_asset failed: " + str(_e), "old_path": _old, "new_path": _new}
`);
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// duplicate_asset — copy an asset you authored to a new path.
// Not duplicate_actor (that copies something already placed in the level).
// Cooked Fortnite content usually cannot be copied.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withAssetPrelude } from './editor-prelude.js';

export function buildDuplicateAsset({ sourcePath, destPath }) {
  const src = JSON.stringify(sourcePath);
  const dst = JSON.stringify(destPath);
  return withAssetPrelude(`
_src = ${src}; _dst = ${dst}
try:
    _obj = unreal.EditorAssetLibrary.duplicate_asset(_src, _dst)
    RESULT = {"success": _obj is not None, "source_path": _src, "dest_path": _dst,
              "duplicated": _obj.get_path_name() if _obj is not None else None}
except Exception as _e:
    RESULT = {"error": "duplicate_asset failed: " + str(_e), "source_path": _src, "dest_path": _dst}
`);
}

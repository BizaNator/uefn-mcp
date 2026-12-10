// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// get_level_info — how big is the open level?
// Read-only world name and live actor count. Use list_level_actors for inventory.
// actor_enumeration says how the count was taken (UEFN 44.00 uses per-class
// queries, FORT-1209377).
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withEditorPrelude } from './editor-prelude.js';

export function buildGetLevelInfo() {
  return withEditorPrelude(`
_w = None
try:
    _w = unreal.EditorLevelLibrary.get_editor_world()
except Exception:
    _w = None
_actors = _all_actors()
RESULT = {
    "world_name": _w.get_name() if _w else None,
    "world_path": _w.get_path_name() if _w else None,
    "actor_count": len(_actors),
    "actor_enumeration": dict(_uefn_actor_enum_info),
}
`);
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// get_project_info — which island/project is open in the live editor?
// Read-only name, folder, and current world. Proof UEFN is actually listening.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withScopedEditorPrelude } from './editor-prelude.js';

export function buildGetProjectInfo() {
  return withScopedEditorPrelude(`
import sys
_w = None
try:
    _w = unreal.EditorLevelLibrary.get_editor_world()
except Exception:
    _w = None
_name = ""
_root = ""
_wpath = _w.get_path_name() if _w else ""
if _wpath:
    _parts = _wpath.split("/")
    if len(_parts) >= 2 and _parts[1]:
        _name = _parts[1]
        _root = "/" + _name + "/"
_pdir = ""
try:
    _pdir = str(unreal.Paths.project_dir())
except Exception as _e:
    _pdir = str(_e)
RESULT = {
    "project_name": _name,
    "content_root": _root,
    "project_dir": _pdir,
    "world_name": _w.get_name() if _w else None,
    "world_path": _wpath or None,
    "python": sys.version.split()[0],
    "note": "Fortnite cooked content is also visible under /Game/; project-authored assets often live under content_root.",
}
`);
}

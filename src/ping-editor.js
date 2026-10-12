// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// ping_editor — is UEFN actually listening on the game thread?
// Richer than a TCP connect to the relay port. Requires the relay armed.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withEditorPrelude } from './editor-prelude.js';

export function buildPingEditor() {
  return withEditorPrelude(`
import sys
_w = None
try:
    _w = unreal.EditorLevelLibrary.get_editor_world()
except Exception:
    _w = None
RESULT = {
    "ok": True,
    "relay": "ok",
    "python": sys.version.split()[0],
    "world": _w.get_name() if _w else None,
    "world_path": _w.get_path_name() if _w else None,
}
`);
}

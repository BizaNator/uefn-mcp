// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// get_viewport_camera — where is the editor camera right now?
// Read-only location [x,y,z] and rotation [pitch,yaw,roll].
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withEditorPrelude } from './editor-prelude.js';

export function buildGetViewportCamera() {
  return withEditorPrelude(`
try:
    _loc, _rot = unreal.EditorLevelLibrary.get_level_viewport_camera_info()
    RESULT = {
        "location": _xyz(_loc),
        "rotation": [round(_rot.pitch, 4), round(_rot.yaw, 4), round(_rot.roll, 4)],
    }
except Exception as _e:
    RESULT = {"error": "get_level_viewport_camera_info failed: " + str(_e)}
`);
}

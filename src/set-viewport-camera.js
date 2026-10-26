// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// set_viewport_camera — park the editor camera for the next screenshot.
// Camera only; the island is unchanged. Omit location or rotation to keep it.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withEditorPrelude } from './editor-prelude.js';

export function buildSetViewportCamera({ location, rotation }) {
  const loc = location ? JSON.stringify(location) : 'None';
  const rot = rotation ? JSON.stringify(rotation) : 'None';
  return withEditorPrelude(`
try:
    _cur_loc, _cur_rot = unreal.EditorLevelLibrary.get_level_viewport_camera_info()
    _loc_in = ${loc}; _rot_in = ${rot}
    _loc = unreal.Vector(float(_loc_in[0]), float(_loc_in[1]), float(_loc_in[2])) if _loc_in is not None else _cur_loc
    _rot = unreal.Rotator(pitch=float(_rot_in[0]), yaw=float(_rot_in[1]), roll=float(_rot_in[2])) if _rot_in is not None else _cur_rot
    unreal.EditorLevelLibrary.set_level_viewport_camera_info(_loc, _rot)
    RESULT = {
        "location": _xyz(_loc),
        "rotation": [round(_rot.pitch, 4), round(_rot.yaw, 4), round(_rot.roll, 4)],
    }
except Exception as _e:
    RESULT = {"error": "set_level_viewport_camera_info failed: " + str(_e)}
`);
}

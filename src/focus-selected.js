// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// focus_selected — frame the editor camera on the current Outliner pick
// (the F-key shot). Camera only; the level is unchanged.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withEditorPrelude } from './editor-prelude.js';

/** Shared camera math. Expects `_sel` to be a non-empty actor list. */
export const FOCUS_SELECTED_BODY = `
    _xs, _ys, _zs = [], [], []
    for _a in _sel:
        _loc = _a.get_actor_location()
        _xs.append(_loc.x); _ys.append(_loc.y); _zs.append(_loc.z)
    _cx = sum(_xs) / len(_xs)
    _cy = sum(_ys) / len(_ys)
    _cz = sum(_zs) / len(_zs)
    _spread = max(max(_xs) - min(_xs), max(_ys) - min(_ys), max(_zs) - min(_zs), 200.0)
    _dist = _spread * 1.5
    _cam = unreal.Vector(_cx - _dist * 0.5, _cy - _dist * 0.5, _cz + _dist * 0.5)
    _rot = unreal.Rotator(pitch=-35.0, yaw=45.0, roll=0.0)
    try:
        unreal.EditorLevelLibrary.set_level_viewport_camera_info(_cam, _rot)
        RESULT = {
            "focused": True,
            "actors_count": len(_sel),
            "center": [round(_cx, 4), round(_cy, 4), round(_cz, 4)],
            "camera": {"location": _xyz(_cam), "rotation": [-35.0, 45.0, 0.0]},
        }
    except Exception as _e:
        RESULT = {"error": "set_level_viewport_camera_info failed: " + str(_e)}
`;

export function buildFocusSelected() {
  return withEditorPrelude(`
try:
    _sel = list(_EAS.get_selected_level_actors())
except Exception as _e:
    RESULT = {"error": "get_selected_level_actors failed: " + str(_e)}
    _sel = None
if _sel is not None and not _sel:
    RESULT = {"error": "No actors selected."}
elif _sel:
${FOCUS_SELECTED_BODY}
`);
}

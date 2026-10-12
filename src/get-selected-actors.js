// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// get_selected_actors — what is picked in the viewport / Outliner right now.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withEditorPrelude } from './editor-prelude.js';

export function buildGetSelectedActors() {
  return withEditorPrelude(`
_sel = []
try:
    _sel = list(_EAS.get_selected_level_actors())
except Exception as _e:
    RESULT = {"error": "get_selected_level_actors failed: " + str(_e)}
else:
    RESULT = {"count": len(_sel), "actors": [_actor_full(a) for a in _sel]}
`);
}

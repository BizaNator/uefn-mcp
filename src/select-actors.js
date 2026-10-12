// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// select_actors — pick actors by Outliner name without changing the level.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withEditorPrelude } from './editor-prelude.js';

export function buildSelectActors({ identifiers, addToSelection = false }) {
  const ids = JSON.stringify(Array.isArray(identifiers) ? identifiers : []);
  const add = addToSelection ? 'True' : 'False';
  return withEditorPrelude(`
_ids = ${ids}
_found = []
_missing = []
_to_select = []
for _id in _ids:
    _a = _find_actor(_id)
    if _a is None:
        _missing.append(_id)
    else:
        _found.append(_actor_brief(_a))
        _to_select.append(_a)
if ${add}:
    try:
        _cur = list(_EAS.get_selected_level_actors())
    except Exception:
        _cur = []
    _seen = {a.get_path_name() for a in _to_select}
    for _a in _cur:
        try:
            if _a.get_path_name() not in _seen:
                _to_select.append(_a)
        except Exception:
            pass
try:
    _EAS.set_selected_level_actors(_to_select)
    RESULT = {"selected": _found, "missing": _missing, "count": len(_found),
              "add_to_selection": ${add}}
except Exception as _e:
    RESULT = {"error": "set_selected_level_actors failed: " + str(_e),
              "found": _found, "missing": _missing}
`);
}

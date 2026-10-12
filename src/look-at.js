// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// look_at — pick named actors and swing the editor camera onto them.
// One shot for "show me these", then take_screenshot. Omit identifiers to
// frame whatever is already selected (same as focus_selected).
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withEditorPrelude } from './editor-prelude.js';
import { buildFocusSelected, FOCUS_SELECTED_BODY } from './focus-selected.js';

export function buildLookAt({ identifiers } = {}) {
  const ids = Array.isArray(identifiers) ? identifiers.filter(Boolean) : [];
  if (ids.length === 0) return buildFocusSelected();
  const idJson = JSON.stringify(ids);
  return withEditorPrelude(`
_ids = ${idJson}
_found = []
_missing = []
_sel = []
for _id in _ids:
    _a = _find_actor(_id)
    if _a is None:
        _missing.append(_id)
    else:
        _found.append(_actor_brief(_a))
        _sel.append(_a)
if not _sel:
    RESULT = {"error": "None of those actors are in the level.", "missing": _missing}
else:
    try:
        _EAS.set_selected_level_actors(_sel)
    except Exception as _e:
        RESULT = {"error": "set_selected_level_actors failed: " + str(_e),
                  "found": _found, "missing": _missing}
        _sel = None
if _sel:
${FOCUS_SELECTED_BODY}
    if isinstance(RESULT, dict) and RESULT.get("focused"):
        RESULT["selected"] = _found
        RESULT["missing"] = _missing
`);
}

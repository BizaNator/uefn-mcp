// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// delete_actors — remove several placed actors in one relay round-trip.
// Companion to delete_actor. MUTATING.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withEditorPrelude } from './editor-prelude.js';

export function buildDeleteActors({ identifiers }) {
  const ids = JSON.stringify(Array.isArray(identifiers) ? identifiers : []);
  return withEditorPrelude(`
_ids = ${ids}
_deleted = []
_missing = []
for _id in _ids:
    _a = _find_actor(_id)
    if _a is None:
        _missing.append(_id)
        continue
    _info = _actor_brief(_a)
    _ok = _EAS.destroy_actor(_a)
    _info["deleted"] = bool(_ok)
    _deleted.append(_info)
RESULT = {"deleted": _deleted, "missing": _missing, "count": len(_deleted)}
`);
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// set_actor_properties — tweak several Details-panel settings on one actor
// in a single relay round-trip. Same Vector/Rotator coercion as
// set_actor_property. Each property reports ok/error independently.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withAssetPrelude } from './editor-prelude.js';

export function buildSetActorProperties({ identifier, properties }) {
  const id = JSON.stringify(identifier);
  const props = JSON.stringify(properties && typeof properties === 'object' && !Array.isArray(properties) ? properties : {});
  return withAssetPrelude(`
_a = _find_actor(${id})
if _a is None:
    RESULT = {"error": "No actor matched " + ${id} + "."}
else:
    _props = json.loads(${JSON.stringify(props)})
    _results = {}
    for _prop, _val in _props.items():
        try:
            _before = _a.get_editor_property(_prop)
        except Exception:
            _before = None
        _new = _coerce(_before, _val)
        try:
            _a.set_editor_property(_prop, _new)
            _after = _a.get_editor_property(_prop)
            _results[_prop] = {"ok": True, "before": _jsonable(_before), "after": _jsonable(_after)}
        except Exception as _e:
            _results[_prop] = {"ok": False, "error": str(_e), "before": _jsonable(_before)}
    RESULT = {"actor": _actor_brief(_a), "properties": _results}
`);
}

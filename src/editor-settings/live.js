// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Python snippets for editor_settings_* that run inside the live editor
// through the existing relay (uefn_pyrelay.py). They read and set reflected
// properties on the settings class default object only:
//
//   unreal.get_default_object(unreal.load_class(None, '<class path>'))
//   .get_editor_property('<reflected name>') / .set_editor_property(...)
//
// They never save: no package, asset, level or config save is called, so a
// live apply cannot Save All as a side effect. Live changes are therefore not
// persisted; persistence is the closed-editor INI patch.
//
// Discovery returns names and types of reflected properties. Values are only
// returned for bool / int / float; everything else (strings, paths, structs)
// is withheld so discovery never dumps private config.

function pyJson(value) {
  // A JSON string literal is a valid Python string literal for this content.
  return `json.loads(${JSON.stringify(JSON.stringify(value))})`;
}

const HELPERS = `
import unreal, json

def _cdo(path):
    cls = unreal.load_class(None, path)
    if cls is None:
        raise Exception("class not found: " + path)
    obj = unreal.get_default_object(cls)
    if obj is None:
        raise Exception("no default object for " + path)
    return obj

def _plain(v):
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return v
    return None

def _editor_info():
    info = {}
    try:
        info["engine_version"] = str(unreal.SystemLibrary.get_engine_version())
    except Exception as e:
        info["engine_version_error"] = str(e)[:200]
    try:
        w = unreal.EditorLevelLibrary.get_editor_world()
        wp = w.get_path_name() if w else ""
        parts = wp.split("/")
        info["project_name"] = parts[1] if len(parts) >= 2 else ""
    except Exception as e:
        info["project_name_error"] = str(e)[:200]
    try:
        info["project_dir"] = str(unreal.Paths.project_dir())
    except Exception:
        pass
    return info
`;

/** Read registered properties (+ optional reflected discovery) from the live editor. */
export function buildLiveReadPython(specs, discoverClasses = []) {
  return `${HELPERS}
_SPECS = ${pyJson(specs.map((s) => ({ class_path: s.class_path, property: s.property })))}
_DISCOVER = ${pyJson(discoverClasses)}
_vals = []
for _s in _SPECS:
    _r = {"class_path": _s["class_path"], "property": _s["property"]}
    try:
        _v = _cdo(_s["class_path"]).get_editor_property(_s["property"])
        _r["ok"] = True
        _r["python_type"] = type(_v).__name__
        _r["value"] = _plain(_v)
    except Exception as _e:
        _r["ok"] = False
        _r["error"] = str(_e)[:300]
    _vals.append(_r)
_disc = []
for _path in _DISCOVER:
    _d = {"class_path": _path, "properties": []}
    try:
        _o = _cdo(_path)
        for _n in sorted(dir(_o)):
            if _n.startswith("_"):
                continue
            if len(_d["properties"]) >= 300:
                _d["truncated"] = True
                break
            try:
                _v = _o.get_editor_property(_n)
            except Exception:
                continue
            _d["properties"].append({"python_name": _n, "python_type": type(_v).__name__, "value": _plain(_v)})
    except Exception as _e:
        _d["error"] = str(_e)[:300]
    _disc.append(_d)
RESULT = {"values": _vals, "info": _editor_info(), "discovered": _disc}
`;
}

/**
 * Set registered properties on the live editor after checking each still holds
 * `expected` (preimage). All-or-nothing on the preimage check; every set is
 * followed by a readback. Never saves.
 */
export function buildLiveSetPython(items) {
  return `${HELPERS}
_ITEMS = ${pyJson(items.map((i) => ({ class_path: i.class_path, property: i.property, value: i.value, expected: i.expected })))}
RESULT = {"ok": False}
try:
    _info = _editor_info()
    _objs = []
    _stale = []
    for _s in _ITEMS:
        _o = _cdo(_s["class_path"])
        _cur = _o.get_editor_property(_s["property"])
        if _plain(_cur) != _s["expected"]:
            _stale.append({"property": _s["property"], "current": _plain(_cur), "expected": _s["expected"]})
        _objs.append((_s, _o, _plain(_cur)))
    if _stale:
        RESULT = {"ok": False, "code": "stale_preimage", "stale": _stale, "info": _info}
    else:
        _out = []
        for (_s, _o, _before) in _objs:
            _o.set_editor_property(_s["property"], _s["value"])
            _rb = _plain(_o.get_editor_property(_s["property"]))
            _out.append({"class_path": _s["class_path"], "property": _s["property"], "before": _before, "requested": _s["value"], "readback": _rb, "verified": _rb == _s["value"]})
        RESULT = {"ok": True, "results": _out, "info": _info}
except Exception as _e:
    RESULT = {"ok": False, "code": "live_error", "error": str(_e)[:300]}
`;
}

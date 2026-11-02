// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// list_verse_devices / place_verse_device — drop a compiled Verse
// creative_device into the open level.
//
// place_device uses spawn_actor_from_class on BP_Creative_*_C. A Verse
// class is NOT an Actor subclass; load_class + spawn_actor_from_class
// raises TypeError (Cannot nativize 'Class' as 'Class'). The working
// path (measured 2026-08-20, reconfirmed 2026-09-09 on a studio island's
// loot_spawner_controller) is:
//   EditorAssetLibrary.load_asset("/<Proj>/_Verse.<VerseClass>")
//   EditorActorSubsystem.spawn_actor_from_object(cls, loc, rot)
// which mints a VerseDevice_C wrapper. @editable fields live on the
// inner Verse instance, not the wrapper UPROPERTYs.

import { withAssetPrelude } from './editor-prelude.js';

function jsonLim(n, fallback, min = 1) {
  return Number.isFinite(n) ? Math.max(min, Math.floor(n)) : fallback;
}

/** AssetRegistry scan of compiled VerseClass assets under /<project>/_Verse. */
export function buildListVerseDevices({ filter = '', limit = 200, project = '' } = {}) {
  const f = JSON.stringify(filter || '');
  const p = JSON.stringify(project || '');
  const lim = jsonLim(limit, 200);
  return withAssetPrelude(`
_w = None
try:
    _w = unreal.EditorLevelLibrary.get_editor_world()
except Exception:
    _w = None
_wpath = _w.get_path_name() if _w else ""
_proj = ${p}
if not _proj and _wpath:
    _parts = _wpath.split("/")
    if len(_parts) >= 2 and _parts[1]:
        _proj = _parts[1]
_root = ("/" + _proj + "/_Verse") if _proj else "/_Verse"
_filter = ${f}.lower()
_flt = unreal.ARFilter(
    package_paths=[_root], recursive_paths=True,
    class_names=["VerseClass"],
)
_out = []
for _a in _AR.get_assets(_flt):
    _b = _asset_brief(_a)
    _name = _b["name"]
    if _name.startswith("task_"):
        continue
    if _filter and _filter not in _name.lower() and _filter not in _b["path"].lower() and _filter not in _b["load_path"].lower():
        continue
    _out.append(_b)
_out.sort(key=lambda e: e["name"])
RESULT = {
    "count": len(_out),
    "project": _proj or None,
    "root": _root,
    "devices": _out[:${lim}],
    "note": "Place with place_verse_device using load_path or the short class name (loot_spawner_controller). Do not use place_device — that is BP_Creative_*_C only.",
}
`);
}

/**
 * Resolve a short Verse class name or a /Proj/_Verse.Name object path,
 * load_asset, spawn_actor_from_object. Never spawn_actor_from_class.
 */
export function buildPlaceVerseDevice({
  verseClass,
  location = [0, 0, 0],
  rotation = [0, 0, 0],
  label,
} = {}) {
  const q = JSON.stringify(verseClass || '');
  const loc = JSON.stringify(location);
  const rot = JSON.stringify(rotation);
  const lbl = label ? JSON.stringify(label) : 'None';
  return withAssetPrelude(`
_q = (${q} or "").strip()
if not _q:
    RESULT = {"error": "verseClass is required (short name like loot_spawner_controller, or /Proj/_Verse.Verse-Scripts-...-class)."}
else:
    _low = _q.lower()
    if _q.endswith("_C") and ("/game/creative" in _low or "bp_creative" in _low):
        RESULT = {"error": _q + " looks like a Fortnite creative device. Use place_device, not place_verse_device."}
    else:
        _w = None
        try:
            _w = unreal.EditorLevelLibrary.get_editor_world()
        except Exception:
            _w = None
        _wpath = _w.get_path_name() if _w else ""
        _proj = ""
        if _wpath:
            _parts = _wpath.split("/")
            if len(_parts) >= 2 and _parts[1]:
                _proj = _parts[1]
        _root = ("/" + _proj + "/_Verse") if _proj else "/_Verse"

        def _is_task(_name):
            return _name.startswith("task_")

        def _score(_name):
            # Prefer the Verse/Scripts generated class over leftover Scripts/Modules stubs.
            s = 0
            if "Verse-Scripts-" in _name or "Verse-scripts-" in _name:
                s += 2
            if _name.startswith("Scripts-Modules-"):
                s -= 1
            return s

        def _matches(_name, query):
            if _is_task(_name):
                return False
            if _name == query:
                return True
            if _name.endswith("-" + query) or _name.endswith("_" + query):
                return True
            return False

        _path = None
        _candidates = []
        if "/" in _q or "." in _q:
            _path = _q
        else:
            _flt = unreal.ARFilter(
                package_paths=[_root], recursive_paths=True,
                class_names=["VerseClass"],
            )
            for _a in _AR.get_assets(_flt):
                _b = _asset_brief(_a)
                if _matches(_b["name"], _q):
                    _candidates.append(_b)
            if not _candidates:
                RESULT = {"error": "No VerseClass matching " + _q + " under " + _root + ". Compile the device first, or pass the full load_path from list_verse_devices."}
            else:
                _candidates.sort(key=lambda e: (-_score(e["name"]), e["name"]))
                _best = _score(_candidates[0]["name"])
                _tied = [c for c in _candidates if _score(c["name"]) == _best]
                if len(_tied) > 1:
                    RESULT = {
                        "error": "Multiple VerseClass assets match " + _q + ". Pass load_path from list_verse_devices.",
                        "candidates": _tied,
                    }
                else:
                    _path = _tied[0]["load_path"]

        if _path:
            _obj = None
            try:
                _obj = unreal.EditorAssetLibrary.load_asset(_path)
            except Exception as _e:
                _obj = None
            if _obj is None:
                RESULT = {"error": "Could not load VerseClass " + _path + ". Use list_verse_devices for a valid load_path."}
            else:
                _cn = _obj.get_class().get_name()
                if _cn != "VerseClass":
                    RESULT = {
                        "error": _path + " loaded as " + _cn + ", not VerseClass. place_verse_device is for compiled Verse creative_device classes.",
                        "loaded_class": _cn,
                    }
                else:
                    _l = ${loc}; _r = ${rot}
                    _loc = unreal.Vector(float(_l[0]), float(_l[1]), float(_l[2]))
                    _rot = unreal.Rotator(pitch=float(_r[0]), yaw=float(_r[1]), roll=float(_r[2]))
                    _actor = _EAS.spawn_actor_from_object(_obj, _loc, _rot)
                    if _actor is None:
                        RESULT = {"error": "spawn_actor_from_object returned None for " + _path}
                    else:
                        _lbl = ${lbl}
                        if not _lbl:
                            _nm = str(_obj.get_name())
                            _lbl = _nm.split("-")[-1] if "-" in _nm else _nm
                        if _lbl:
                            _actor.set_actor_label(_lbl)
                        RESULT = {
                            "spawned": _actor_full(_actor),
                            "verse_class": _path,
                            "note": "@editable fields live on the inner Verse instance, not VerseDevice_C UPROPERTYs. Wire them in Details or via savedActor / ObjectTools — not set_actor_property on the wrapper.",
                        }
`);
}

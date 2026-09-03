// Copyright BrainDead Guild.
//
// Editor automation toolset — Python snippets that drive the live UEFN editor's
// `unreal` API through the in-editor relay (see editor-python-client.js).
//
// Modeled on UE 5.8's official SceneTools / ActorTools / ObjectTools MCP
// toolsets: inspect the level, place/configure actors and creative devices,
// read transforms and the scene graph. Each exported builder returns a Python
// source string; index.js sends it via runEditorPython and relays the JSON
// `result`. Snippets always set `RESULT = <value>` and degrade gracefully.
//
// Validated against the live HYDRA editor (UEFN / Unreal 5.8, project
// "PipelineBuild") on 2026-06-22. Key facts confirmed there:
//   - unreal.get_editor_subsystem(unreal.EditorActorSubsystem) is the entry
//     point: get_all_level_actors / spawn_actor_from_class / destroy_actor.
//   - UEFN creative devices are BlueprintGeneratedClasses under
//     /Game/Creative/Devices/...; load with unreal.load_class(None, <obj path>+"_C")
//     and place with spawn_actor_from_class — verified by placing + reading back
//     a Device_MapMarker, then destroying it.
//   - BlueprintGeneratedClass has no get_super_class in this build, so device
//     enumeration is done by asset-registry path/class scan, not by hierarchy.

// A small Python prelude shared by every snippet: helpers for actor lookup and
// safe transform serialization. Inlined (not import) because the relay compiles
// each snippet in a fresh namespace.
const PRELUDE = `
import unreal, json

_EAS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)

def _all_actors():
    # EditorActorSubsystem.get_all_level_actors() is BLIND TO SCENE GRAPH
    # ENTITIES: UEFN prefabs/entities spawn as EntityProxyActor and simply do
    # not appear in that list. Relying on it alone makes a placed prefab look
    # like it was deleted (cost a long debugging detour on the CCA project,
    # 2026-07-22 — it caused a phantom "your entity is gone" diagnosis and a
    # duplicate spawn). GameplayStatics.get_all_actors_of_class(Actor) DOES
    # return them, so union both and de-dupe by path.
    _seen = {}
    for _a in _EAS.get_all_level_actors():
        try:
            _seen[_a.get_path_name()] = _a
        except Exception:
            pass
    try:
        _w = unreal.EditorLevelLibrary.get_editor_world()
        for _a in unreal.GameplayStatics.get_all_actors_of_class(_w, unreal.Actor):
            try:
                _seen.setdefault(_a.get_path_name(), _a)
            except Exception:
                pass
    except Exception:
        pass
    # Destroyed-but-not-yet-collected objects get renamed with a TRASH_ prefix
    # and keep stale Verse class pointers; they are not live level content.
    return [_a for _p, _a in _seen.items() if "TRASH_" not in _p]

def _find_actor(ident):
    # Match on user-facing label first, then full path, then internal name.
    for a in _all_actors():
        if a.get_actor_label() == ident:
            return a
    for a in _all_actors():
        if a.get_path_name() == ident or a.get_name() == ident:
            return a
    return None

def _xyz(v):
    return [round(v.x, 4), round(v.y, 4), round(v.z, 4)]

def _actor_brief(a):
    return {
        "label": a.get_actor_label(),
        "class": a.get_class().get_name(),
        "path": a.get_path_name(),
    }

def _actor_full(a):
    t = a.get_actor_transform()
    r = t.rotation.rotator()
    comps = []
    try:
        for c in a.get_components_by_class(unreal.ActorComponent):
            comps.append({"name": c.get_name(), "class": c.get_class().get_name()})
    except Exception as e:
        comps = [{"error": str(e)}]
    return {
        "label": a.get_actor_label(),
        "class": a.get_class().get_name(),
        "path": a.get_path_name(),
        "location": _xyz(t.translation),
        "rotation": [round(r.pitch, 4), round(r.yaw, 4), round(r.roll, 4)],
        "scale": _xyz(t.scale3d),
        "components": comps,
    }
`;

/** Wrap a snippet body with the shared prelude. */
function withPrelude(body) {
  return `${PRELUDE}\n${body}\n`;
}

// ---------------------------------------------------------------------------
// 1. list_level_actors — read-only inventory of the level.
// ---------------------------------------------------------------------------
export function buildListLevelActors({ filter = '', limit = 500 } = {}) {
  const f = JSON.stringify(filter || '');
  const lim = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 500;
  return withPrelude(`
_filter = ${f}.lower()
_out = []
for a in _all_actors():
    b = _actor_brief(a)
    if _filter and _filter not in b["label"].lower() and _filter not in b["class"].lower():
        continue
    _out.append(b)
RESULT = {"count": len(_out), "actors": _out[:${lim}]}
`);
}

// ---------------------------------------------------------------------------
// 2. get_actor_details — transform/class/components for one actor.
// ---------------------------------------------------------------------------
export function buildGetActorDetails({ identifier }) {
  const id = JSON.stringify(identifier);
  return withPrelude(`
_a = _find_actor(${id})
if _a is None:
    RESULT = {"error": "No actor matched " + ${id} + " (by label, path, or name)."}
else:
    RESULT = _actor_full(_a)
`);
}

// ---------------------------------------------------------------------------
// 3. list_device_classes — placeable UEFN creative device blueprint classes.
//    Enumerated from the asset registry under /Game/Creative/Devices by scanning
//    for BlueprintGeneratedClass assets. Returns the load path each can be
//    placed with (obj path + "_C"), filtered to the prop/device blueprints.
// ---------------------------------------------------------------------------
export function buildListDeviceClasses({ filter = '', limit = 300 } = {}) {
  const f = JSON.stringify(filter || '');
  const lim = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 300;
  return withPrelude(`
_filter = ${f}.lower()
_ar = unreal.AssetRegistryHelpers.get_asset_registry()
_assets = _ar.get_assets_by_path("/Game/Creative/Devices", recursive=True, include_only_on_disk_assets=False)
_out = []
for _as in _assets:
    if str(_as.asset_class_path.asset_name) != "BlueprintGeneratedClass":
        continue
    _name = str(_as.asset_name)             # e.g. Device_MapMarker_C
    _low = _name.lower()
    # Allowlist the prefixes UEFN uses for placeable device blueprints; this drops
    # the bulk of the noise (GE_ effects, GA_/GAT_ abilities, CP_/MI_ assets, etc.)
    # found under the Devices tree. Confirmed against the live editor.
    if not (_low.startswith("bp_") or _low.startswith("device_")
            or _low.startswith("creative_device_")):
        continue
    # Then drop the remaining non-placeable helpers that share those prefixes.
    if any(k in _low for k in ("knob", "filter", "component", "functionlibrary",
                               "interface", "parent", "gameplayeffect", "_ge_",
                               "persistencedata", "config", "pickup", "_parent_",
                               "editonly", "preview")):
        continue
    _pkg = str(_as.package_name)            # /Game/Creative/Devices/MapMarker/Device_MapMarker
    _objname = _name[:-2] if _name.endswith("_C") else _name
    _loadpath = _pkg + "." + _objname + "_C"
    _entry = {"name": _name, "load_path": _loadpath, "package": _pkg}
    if _filter and _filter not in _name.lower() and _filter not in _pkg.lower():
        continue
    _out.append(_entry)
_out.sort(key=lambda e: e["name"])
RESULT = {"count": len(_out), "devices": _out[:${lim}],
          "note": "Place with place_device using a device's load_path."}
`);
}

// ---------------------------------------------------------------------------
// 4. place_device — spawn a device/actor by class path at a location.
//    class_path may be an object class path ("/Game/.../Foo.Foo_C") or a plain
//    package path ("/Game/.../Foo"), in which case "_C" is appended.
// ---------------------------------------------------------------------------
export function buildPlaceDevice({ classPath, location = [0, 0, 0], rotation = [0, 0, 0], label }) {
  const cp = JSON.stringify(classPath);
  const loc = JSON.stringify(location);
  const rot = JSON.stringify(rotation);
  const lbl = label ? JSON.stringify(label) : 'None';
  return withPrelude(`
_cp = ${cp}
# Normalize to a loadable class object path.
if "." not in _cp.rsplit("/", 1)[-1]:
    _obj = _cp.rsplit("/", 1)[-1]
    _cp = _cp + "." + _obj + "_C"
_cls = None
try:
    _cls = unreal.load_class(None, _cp)
except Exception as _e:
    _cls = None
if _cls is None:
    RESULT = {"error": "Could not load class " + _cp + " — check the path (use list_device_classes for valid load_path values)."}
else:
    _l = ${loc}; _r = ${rot}
    _loc = unreal.Vector(float(_l[0]), float(_l[1]), float(_l[2]))
    _rot = unreal.Rotator(float(_r[0]), float(_r[1]), float(_r[2]))
    _actor = _EAS.spawn_actor_from_class(_cls, _loc, _rot)
    if _actor is None:
        RESULT = {"error": "spawn_actor_from_class returned None for " + _cp}
    else:
        _lbl = ${lbl}
        if _lbl:
            _actor.set_actor_label(_lbl)
        RESULT = {"spawned": _actor_full(_actor)}
`);
}

// ---------------------------------------------------------------------------
// 5. set_actor_transform — move/rotate/scale an actor (any axis optional).
// ---------------------------------------------------------------------------
export function buildSetActorTransform({ identifier, location, rotation, scale }) {
  const id = JSON.stringify(identifier);
  const loc = location ? JSON.stringify(location) : 'None';
  const rot = rotation ? JSON.stringify(rotation) : 'None';
  const scl = scale ? JSON.stringify(scale) : 'None';
  return withPrelude(`
_a = _find_actor(${id})
if _a is None:
    RESULT = {"error": "No actor matched " + ${id} + "."}
else:
    _t = _a.get_actor_transform()
    _loc = ${loc}; _rot = ${rot}; _scl = ${scl}
    if _loc is not None:
        _a.set_actor_location(unreal.Vector(float(_loc[0]), float(_loc[1]), float(_loc[2])), False, False)
    if _rot is not None:
        _a.set_actor_rotation(unreal.Rotator(float(_rot[0]), float(_rot[1]), float(_rot[2])), False)
    if _scl is not None:
        _a.set_actor_scale3d(unreal.Vector(float(_scl[0]), float(_scl[1]), float(_scl[2])))
    RESULT = {"updated": _actor_full(_a)}
`);
}

// ---------------------------------------------------------------------------
// 6. get_scene_graph — UE 5.8 entity/component/prefab summary of the level.
//    Reports actors carrying scene-graph Entity components, prefab/level-instance
//    actors, and an aggregate component-class histogram. Empty sections mean the
//    level isn't using the new entity/prefab authoring (common for plain levels).
// ---------------------------------------------------------------------------
export function buildGetSceneGraph({ limit = 200 } = {}) {
  const lim = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 200;
  return withPrelude(`
_entities = []
_prefabs = []
_comp_hist = {}
for a in _all_actors():
    _cn = a.get_class().get_name()
    if any(k in _cn for k in ("Prefab", "LevelInstance", "PackedLevel")):
        _prefabs.append(_actor_brief(a))
    try:
        _comps = a.get_components_by_class(unreal.ActorComponent)
    except Exception:
        _comps = []
    _ent_comps = []
    for c in _comps:
        _ccn = c.get_class().get_name()
        _comp_hist[_ccn] = _comp_hist.get(_ccn, 0) + 1
        if "Entity" in _ccn:
            _ent_comps.append(_ccn)
    if _ent_comps:
        _e = _actor_brief(a)
        _e["entity_components"] = _ent_comps
        _entities.append(_e)
_top_comps = sorted(_comp_hist.items(), key=lambda kv: kv[1], reverse=True)[:25]
RESULT = {
    "actor_count": len(_all_actors()),
    "entity_actor_count": len(_entities),
    "entities": _entities[:${lim}],
    "prefab_actors": _prefabs[:${lim}],
    "component_histogram": [{"class": k, "count": v} for k, v in _top_comps],
}
`);
}

// ---------------------------------------------------------------------------
// 8. check_validation — run UEFN data validation over the level's actors and
//    report pass/fail + per-actor messages, WITHOUT the GUI build/Play step.
//    Uses FortEditorValidatorSubsystem.is_object_valid(actor, SCRIPT), which runs
//    the registered validators on each actor (incl. FortValidator_FortExposedAssets
//    + AssetValidator_AssetReferenceRestrictions) and returns
//    Valid/Invalid/NotValidated + error/warning Text arrays, with NO message-log
//    side effects. This is the programmatic self-check for the build loop: a clean
//    project has invalid_count == 0. The most common failure is a FortStaticMeshActor
//    (raw-mesh prop) illegally referencing a disallowed mesh — fix by re-placing the
//    prop as a CP_*_C blueprint via place_prop. (UEFN-257)
// ---------------------------------------------------------------------------
export function buildCheckValidation({ filter = '', includeValid = false, limit = 200 } = {}) {
  const f = JSON.stringify(filter || '');
  const inc = includeValid ? 'True' : 'False';
  const lim = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 200;
  return withPrelude(`
_evs = unreal.get_editor_subsystem(unreal.EditorValidatorSubsystem)
if _evs is None:
    RESULT = {"error": "EditorValidatorSubsystem unavailable in this editor build."}
else:
    _uc = unreal.DataValidationUsecase.SCRIPT
    _filter = ${f}.lower()
    _invalid = []
    _valid = []
    _n_valid = 0; _n_invalid = 0; _n_not = 0
    for _a in _all_actors():
        _b = _actor_brief(_a)
        if _filter and _filter not in _b["label"].lower() and _filter not in _b["class"].lower():
            continue
        try:
            _r, _errs, _warns = _evs.is_object_valid(_a, _uc)
        except Exception as _e:
            continue
        _rs = str(_r)
        if "INVALID" in _rs:
            _n_invalid += 1
            if len(_invalid) < ${lim}:
                _e = dict(_b)
                _e["errors"] = [str(_x) for _x in _errs]
                _e["warnings"] = [str(_x) for _x in _warns]
                _invalid.append(_e)
        elif "VALID" in _rs:
            _n_valid += 1
            if ${inc} and len(_valid) < ${lim}:
                _valid.append(_b)
        else:
            _n_not += 1
    RESULT = {
        "passed": _n_invalid == 0,
        "valid_count": _n_valid,
        "invalid_count": _n_invalid,
        "not_validated_count": _n_not,
        "invalid": _invalid,
        "valid": _valid if ${inc} else "<omitted; set include_valid=true to list>",
    }
`);
}

// ---------------------------------------------------------------------------
// 7. delete_actor — remove an actor (companion to place_device for cleanup).
// ---------------------------------------------------------------------------
export function buildDeleteActor({ identifier }) {
  const id = JSON.stringify(identifier);
  return withPrelude(`
_a = _find_actor(${id})
if _a is None:
    RESULT = {"error": "No actor matched " + ${id} + "."}
else:
    _info = _actor_brief(_a)
    _ok = _EAS.destroy_actor(_a)
    RESULT = {"deleted": bool(_ok), "actor": _info}
`);
}

// ---------------------------------------------------------------------------
// VISL-427 — selection / engine-class spawn / batch delete / viewport / health
// Inspired by / compared with KirChuvakov/uefn-mcp-server (MIT). Implemented
// as relay snippets, not their HTTP listener.
// ---------------------------------------------------------------------------

const ACTOR_CLASS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Currently selected viewport/outliner actors. */
export function buildGetSelectedActors() {
  return withPrelude(`
_sel = []
try:
    _sel = list(_EAS.get_selected_level_actors())
except Exception as _e:
    RESULT = {"error": "get_selected_level_actors failed: " + str(_e)}
else:
    RESULT = {"count": len(_sel), "actors": [_actor_full(a) for a in _sel]}
`);
}

/** Select actors by label/path/name. addToSelection keeps the current set. */
export function buildSelectActors({ identifiers, addToSelection = false }) {
  const ids = JSON.stringify(Array.isArray(identifiers) ? identifiers : []);
  const add = addToSelection ? 'True' : 'False';
  return withPrelude(`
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

/** Shared "press F" camera math. Expects `_sel` to be a non-empty actor list. */
const FOCUS_SELECTED_BODY = `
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
    _rot = unreal.Rotator(-35.0, 45.0, 0.0)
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

/** Frame the viewport on the current selection (community "press F" equivalent). */
export function buildFocusSelected() {
  return withPrelude(`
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

/**
 * Maker one-shot: optionally pick actors by name, then frame the viewport on them.
 * No identifiers → same as focus_selected (whatever is already picked).
 */
export function buildLookAt({ identifiers } = {}) {
  const ids = Array.isArray(identifiers) ? identifiers.filter(Boolean) : [];
  if (ids.length === 0) return buildFocusSelected();
  const idJson = JSON.stringify(ids);
  return withPrelude(`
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

/** Batch delete by label/path/name. Companion to delete_actor. */
export function buildDeleteActors({ identifiers }) {
  const ids = JSON.stringify(Array.isArray(identifiers) ? identifiers : []);
  return withPrelude(`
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

/**
 * Spawn an engine/UEFN actor by class *name* (PointLight, CameraActor,
 * DirectionalLight, SceneCapture2D, …) — not a content asset path.
 * place_device / place_prop remain the path for creative devices and CP_* props.
 * actorClass must be a Python identifier; getattr(unreal, name) resolves it.
 */
export function buildSpawnActorClass({ actorClass, location = [0, 0, 0], rotation = [0, 0, 0], label }) {
  const cls = String(actorClass || '');
  if (!ACTOR_CLASS_RE.test(cls)) {
    return withPrelude(`RESULT = {"error": "Invalid actor_class (expected an Unreal class name like PointLight or CameraActor)."}`);
  }
  const loc = JSON.stringify(location);
  const rot = JSON.stringify(rotation);
  const lbl = label ? JSON.stringify(label) : 'None';
  return withPrelude(`
_cls = getattr(unreal, ${JSON.stringify(cls)}, None)
if _cls is None:
    RESULT = {"error": "unreal.${cls} is not available in this editor."}
else:
    _l = ${loc}; _r = ${rot}
    _loc = unreal.Vector(float(_l[0]), float(_l[1]), float(_l[2]))
    _rot = unreal.Rotator(float(_r[0]), float(_r[1]), float(_r[2]))
    _actor = _EAS.spawn_actor_from_class(_cls, _loc, _rot)
    if _actor is None:
        RESULT = {"error": "spawn_actor_from_class returned None for ${cls}"}
    else:
        _lbl = ${lbl}
        if _lbl:
            _actor.set_actor_label(_lbl)
        RESULT = {"spawned": _actor_full(_actor), "actor_class": ${JSON.stringify(cls)}}
`);
}

/** Read the level-editor viewport camera. */
export function buildGetViewportCamera() {
  return withPrelude(`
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

/** Move the level-editor viewport camera. Omitted axes keep the current value. */
export function buildSetViewportCamera({ location, rotation }) {
  const loc = location ? JSON.stringify(location) : 'None';
  const rot = rotation ? JSON.stringify(rotation) : 'None';
  return withPrelude(`
try:
    _cur_loc, _cur_rot = unreal.EditorLevelLibrary.get_level_viewport_camera_info()
    _loc_in = ${loc}; _rot_in = ${rot}
    _loc = unreal.Vector(float(_loc_in[0]), float(_loc_in[1]), float(_loc_in[2])) if _loc_in is not None else _cur_loc
    _rot = unreal.Rotator(float(_rot_in[0]), float(_rot_in[1]), float(_rot_in[2])) if _rot_in is not None else _cur_rot
    unreal.EditorLevelLibrary.set_level_viewport_camera_info(_loc, _rot)
    RESULT = {
        "location": _xyz(_loc),
        "rotation": [round(_rot.pitch, 4), round(_rot.yaw, 4), round(_rot.roll, 4)],
    }
except Exception as _e:
    RESULT = {"error": "set_level_viewport_camera_info failed: " + str(_e)}
`);
}

/** Open-project identity: name, content root, on-disk project dir, world. */
export function buildGetProjectInfo() {
  return withPrelude(`
import sys
_w = None
try:
    _w = unreal.EditorLevelLibrary.get_editor_world()
except Exception:
    _w = None
_name = ""
_root = ""
_wpath = _w.get_path_name() if _w else ""
if _wpath:
    _parts = _wpath.split("/")
    if len(_parts) >= 2 and _parts[1]:
        _name = _parts[1]
        _root = "/" + _name + "/"
_pdir = ""
try:
    _pdir = str(unreal.Paths.project_dir())
except Exception as _e:
    _pdir = str(_e)
RESULT = {
    "project_name": _name,
    "content_root": _root,
    "project_dir": _pdir,
    "world_name": _w.get_name() if _w else None,
    "world_path": _wpath or None,
    "python": sys.version.split()[0],
    "note": "Fortnite cooked content is also visible under /Game/; project-authored assets often live under content_root.",
}
`);
}

/** Lightweight open-level summary (name + live actor count). */
export function buildGetLevelInfo() {
  return withPrelude(`
_w = None
try:
    _w = unreal.EditorLevelLibrary.get_editor_world()
except Exception:
    _w = None
_actors = _all_actors()
RESULT = {
    "world_name": _w.get_name() if _w else None,
    "world_path": _w.get_path_name() if _w else None,
    "actor_count": len(_actors),
}
`);
}

/** Game-thread health ping (richer than a TCP connect to the relay port). */
export function buildPingEditor() {
  return withPrelude(`
import sys
_w = None
try:
    _w = unreal.EditorLevelLibrary.get_editor_world()
except Exception:
    _w = None
RESULT = {
    "ok": True,
    "relay": "ok",
    "python": sys.version.split()[0],
    "world": _w.get_name() if _w else None,
    "world_path": _w.get_path_name() if _w else None,
}
`);
}

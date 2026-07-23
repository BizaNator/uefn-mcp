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

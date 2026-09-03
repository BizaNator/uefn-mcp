// Copyright BrainDead Guild.
//
// Asset / prop / property automation toolset (UEFN-246). Companion to
// editor-tools.js: those tools place *devices* (BlueprintGeneratedClasses under
// /Game/Creative/Devices); these place *static-mesh content* (Fortnite galleries,
// prop sets, environment meshes) and read/write arbitrary actor properties via
// the UE reflection system. Each exported builder returns a Python source string
// run inside the live UEFN editor via the relay (see editor-python-client.js).
//
// Validated against the live HYDRA editor (UEFN / Unreal 5.8, project
// "PipelineBuild") on 2026-06-22. Key facts confirmed there:
//   - The asset registry exposes Fortnite content via ARFilter with
//     class_names=["StaticMesh"]; e.g. /Game/Environments (13.7k meshes),
//     /Game/Creative/Sets (galleries / prop sets), /Game/Athena (props).
//   - Gallery / prop-set content lives under /Game/Creative/Sets/<Set>/Meshes
//     (GrayBox floors+walls+stairs, PropSets/Primitives basic shapes, etc.).
//   - Actor properties are read/written with get_editor_property /
//     set_editor_property; the readable set is discovered by iterating dir(actor)
//     and probing get_editor_property (31 scalar props on a FortStaticMeshActor).
//
// VALID-CONTENT FINDING (UEFN-257, verified on HYDRA 2026-06-22 via the
// FortEditorValidatorSubsystem):
//   - Spawning a raw StaticMesh with spawn_actor_from_object yields a
//     FortStaticMeshActor that holds a DIRECT reference to the mesh asset. UEFN
//     validation (FortValidator_FortExposedAssets + AssetValidator_AssetReference-
//     Restrictions) marks every such actor INVALID: "references disallowed object
//     .../S_*.S_* / illegally references ...". All 45 INVALID actors in the corpus
//     level were exactly these; all 86 VALID actors were creative-prop blueprints
//     or devices. So spawn_actor_from_object is the WRONG placement for content.
//   - The CORRECT placeable prop is the creative-prop BlueprintGeneratedClass that
//     WRAPS the mesh — e.g. /Game/Creative/Sets/Glass/BuildingPieces/CP_Glass_Floor
//     .CP_Glass_Floor_C, /Game/Creative/Sets/PropSets/Primitives/.../CP_L_Primitive_
//     *_C. These are placed exactly like devices: unreal.load_class(None, <obj>+"_C")
//     then spawn_actor_from_class. The spawned actor is the CP_*_C class (components
//     BaseBuildingStaticMeshComponent + BoundingBoxComponent + ToyOptionsComponent),
//     and validates VALID — because the level only references the allowed blueprint,
//     not a disallowed raw mesh. ~1,249 such prop BPs live under /Game/Creative/Sets
//     (PrincessCastle, ArtDeco_Bank, PropSets, MilitaryBase, Glass, GrayBox, ...).
//   So: place_prop now spawns the prop BLUEPRINT CLASS, not a raw StaticMesh.

// Shared Python prelude: actor lookup + safe serialization helpers. Inlined (not
// imported) because the relay compiles each snippet in a fresh namespace.
const PRELUDE = `
import unreal, json

_EAS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
_AR = unreal.AssetRegistryHelpers.get_asset_registry()

def _all_actors():
    # See editor-tools.js for the full note: get_all_level_actors() does NOT
    # return Scene Graph EntityProxyActors (UEFN prefabs/entities). Union it
    # with GameplayStatics and drop TRASH_ (destroyed, stale-class) objects.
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
    return [_a for _p, _a in _seen.items() if "TRASH_" not in _p]

def _find_actor(ident):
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
    return {
        "label": a.get_actor_label(),
        "class": a.get_class().get_name(),
        "path": a.get_path_name(),
        "location": _xyz(t.translation),
        "rotation": [round(r.pitch, 4), round(r.yaw, 4), round(r.roll, 4)],
        "scale": _xyz(t.scale3d),
    }

def _jsonable(v):
    # Best-effort conversion of an arbitrary unreal value to a JSON-safe value.
    if isinstance(v, (int, float, str, bool)) or v is None:
        return v
    if isinstance(v, unreal.Vector):
        return {"x": round(v.x, 4), "y": round(v.y, 4), "z": round(v.z, 4)}
    if isinstance(v, unreal.Rotator):
        return {"pitch": round(v.pitch, 4), "yaw": round(v.yaw, 4), "roll": round(v.roll, 4)}
    if isinstance(v, (unreal.Name, unreal.Text)):
        return str(v)
    if isinstance(v, unreal.Array):
        try:
            return [_jsonable(x) for x in v][:50]
        except Exception:
            return "<Array>"
    if isinstance(v, unreal.Object):
        try:
            return {"_object": v.get_name(), "_class": v.get_class().get_name()}
        except Exception:
            return "<Object>"
    return type(v).__name__
`;

/** Wrap a snippet body with the shared prelude. */
function withPrelude(body) {
  return `${PRELUDE}\n${body}\n`;
}

// ---------------------------------------------------------------------------
// 1. list_assets — search the asset registry by path / keyword / class.
//    Returns name + package path + (for blueprints) a place-ready class load_path.
//    The default class is BlueprintGeneratedClass: these are the VALID, placeable
//    creative props (CP_*_C, themed-set BPs) — placing a raw StaticMesh instead
//    fails UEFN validation (see place_prop). Default path is /Game/Creative/Sets,
//    where the ~1,249 prop blueprints live. Pass assetClass="StaticMesh" to inspect
//    raw meshes, or another class ("Material", "SkeletalMesh") to widen.
// ---------------------------------------------------------------------------
export function buildListAssets({ path = '/Game/Creative/Sets', keyword = '', assetClass = 'BlueprintGeneratedClass', limit = 50 } = {}) {
  const p = JSON.stringify(path || '/Game/Creative/Sets');
  const kw = JSON.stringify(keyword || '');
  const cls = JSON.stringify(assetClass || 'BlueprintGeneratedClass');
  const lim = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 50;
  return withPrelude(`
_path = ${p}
_kw = ${kw}.lower()
_cls = ${cls}
_filter = unreal.ARFilter(
    package_paths=[_path], recursive_paths=True,
    class_names=[_cls] if _cls else [],
)
_is_bp = (_cls == "BlueprintGeneratedClass")
_out = []
_total = 0
for _a in _AR.get_assets(_filter):
    _name = str(_a.asset_name)          # for a BP this is "Foo_C"
    _pkg = str(_a.package_name)
    if _kw and _kw not in _name.lower() and _kw not in _pkg.lower():
        continue
    # For prop blueprints, place_prop wants the CLASS path: <pkg>.<obj>_C. The
    # registry already gives "Foo_C"; the object name is "Foo".
    if _is_bp:
        _obj = _name[:-2] if _name.endswith("_C") else _name
        _load = _pkg + "." + _obj + "_C"
    else:
        _load = _pkg + "." + _name
    _total += 1
    if len(_out) < ${lim}:
        _out.append({
            "name": _name,
            "path": _pkg,
            "class": str(_a.asset_class_path.asset_name),
            "load_path": _load,
        })
RESULT = {
    "matched": _total,
    "returned": len(_out),
    "assets": _out,
    "note": ("Place a creative prop with place_prop using its 'load_path' (a CP_*_C "
             "blueprint class). Useful prop roots: /Game/Creative/Sets/PropSets/"
             "Primitives (basic shapes), /Game/Creative/Sets/Glass|GrayBox|ArtDeco_"
             "Bank|PrincessCastle (themed sets)."),
}
`);
}

// ---------------------------------------------------------------------------
// 2. place_prop — spawn a VALID creative prop (a CP_*_C blueprint class) at a
//    transform. asset_path is a creative-prop blueprint, given as a class object
//    path ("/Game/.../CP_Foo.CP_Foo_C") or a plain package path ("/Game/.../CP_Foo",
//    in which case ".<obj>_C" is appended). Spawned via load_class +
//    spawn_actor_from_class, exactly like a device — this is what UEFN validation
//    accepts. (UEFN-257: spawning a raw StaticMesh instead yields a
//    FortStaticMeshActor that holds a disallowed direct mesh reference and FAILS
//    validation. place_prop now REFUSES raw StaticMesh paths and tells you so.)
//    Remove placements with delete_actor.
// ---------------------------------------------------------------------------
export function buildPlaceProp({ assetPath, location = [0, 0, 0], rotation = [0, 0, 0], scale, label }) {
  const ap = JSON.stringify(assetPath);
  const loc = JSON.stringify(location);
  const rot = JSON.stringify(rotation);
  const scl = scale ? JSON.stringify(scale) : 'None';
  const lbl = label ? JSON.stringify(label) : 'None';
  return withPrelude(`
_ap = ${ap}
# If the path has no "." in its leaf, treat it as a package path and append the
# blueprint class suffix: /Game/.../CP_Foo -> /Game/.../CP_Foo.CP_Foo_C
if "." not in _ap.rsplit("/", 1)[-1]:
    _obj = _ap.rsplit("/", 1)[-1]
    _ap = _ap + "." + _obj + "_C"

# Guard against the old (invalid) usage: a raw StaticMesh path. Detect it and
# refuse with guidance rather than spawning a validation-failing FortStaticMeshActor.
_probe = None
try:
    _probe = unreal.load_object(None, _ap)
except Exception:
    _probe = None
if isinstance(_probe, unreal.StaticMesh):
    RESULT = {"error": (_ap + " is a raw StaticMesh. Placing it would create a "
                        "FortStaticMeshActor that FAILS UEFN validation (disallowed "
                        "direct mesh reference). Use a creative-prop blueprint class "
                        "instead (a CP_*_C under /Game/Creative/Sets) — find one with "
                        "list_assets.")}
else:
    _cls = None
    try:
        _cls = unreal.load_class(None, _ap)
    except Exception:
        _cls = None
    if _cls is None:
        RESULT = {"error": ("Could not load prop class " + _ap + " — check the path "
                            "(use list_assets to find valid CP_*_C blueprint props).")}
    else:
        _l = ${loc}; _r = ${rot}
        _loc = unreal.Vector(float(_l[0]), float(_l[1]), float(_l[2]))
        _rot = unreal.Rotator(float(_r[0]), float(_r[1]), float(_r[2]))
        _actor = _EAS.spawn_actor_from_class(_cls, _loc, _rot)
        if _actor is None:
            RESULT = {"error": "spawn_actor_from_class returned None for " + _ap}
        else:
            _scl = ${scl}
            if _scl is not None:
                _actor.set_actor_scale3d(unreal.Vector(float(_scl[0]), float(_scl[1]), float(_scl[2])))
            _lbl = ${lbl}
            if _lbl:
                _actor.set_actor_label(_lbl)
            RESULT = {"spawned": _actor_full(_actor)}
`);
}

// ---------------------------------------------------------------------------
// 3. get_actor_properties — reflection-based dump of an actor's editor
//    properties. Iterates dir(actor) and probes get_editor_property, returning
//    every property whose value serializes cleanly (scalars, vectors, names,
//    object refs). Use to discover settable property names for set_actor_property.
// ---------------------------------------------------------------------------
export function buildGetActorProperties({ identifier, filter = '' }) {
  const id = JSON.stringify(identifier);
  const f = JSON.stringify(filter || '');
  return withPrelude(`
_a = _find_actor(${id})
if _a is None:
    RESULT = {"error": "No actor matched " + ${id} + " (by label, path, or name)."}
else:
    _flt = ${f}.lower()
    _props = {}
    for _n in dir(_a):
        if _n.startswith("_"):
            continue
        if _flt and _flt not in _n.lower():
            continue
        try:
            _v = _a.get_editor_property(_n)
        except Exception:
            continue
        _props[_n] = _jsonable(_v)
    RESULT = {
        "actor": _actor_brief(_a),
        "transform": {k: _actor_full(_a)[k] for k in ("location", "rotation", "scale")},
        "property_count": len(_props),
        "properties": _props,
    }
`);
}

// ---------------------------------------------------------------------------
// 4. set_actor_property — reflection-based set of one editor property.
//    Generalizes set_actor_transform to any property exposed via
//    get/set_editor_property. The value is coerced from the JSON value: arrays of
//    length 3 become Vector/Rotator per the property's current type. Returns the
//    before/after value. Use get_actor_properties to discover property names.
// ---------------------------------------------------------------------------
export function buildSetActorProperty({ identifier, property, value }) {
  const id = JSON.stringify(identifier);
  const prop = JSON.stringify(property);
  const val = JSON.stringify(value === undefined ? null : value);
  return withPrelude(`
_a = _find_actor(${id})
if _a is None:
    RESULT = {"error": "No actor matched " + ${id} + "."}
else:
    _prop = ${prop}
    _val = json.loads(${JSON.stringify(val)})
    try:
        _before = _a.get_editor_property(_prop)
    except Exception as _e:
        _before = None
    # Coerce JSON value to the property's current unreal type where sensible.
    _new = _val
    if isinstance(_before, unreal.Vector) and isinstance(_val, (list, tuple)) and len(_val) == 3:
        _new = unreal.Vector(float(_val[0]), float(_val[1]), float(_val[2]))
    elif isinstance(_before, unreal.Rotator) and isinstance(_val, (list, tuple)) and len(_val) == 3:
        _new = unreal.Rotator(float(_val[0]), float(_val[1]), float(_val[2]))
    elif isinstance(_before, unreal.Name) and isinstance(_val, str):
        _new = unreal.Name(_val)
    try:
        _a.set_editor_property(_prop, _new)
        _after = _a.get_editor_property(_prop)
        RESULT = {"actor": _actor_brief(_a), "property": _prop,
                  "before": _jsonable(_before), "after": _jsonable(_after)}
    except Exception as _e:
        RESULT = {"error": "Could not set '" + _prop + "': " + str(_e),
                  "actor": _actor_brief(_a), "before": _jsonable(_before)}
`);
}

// ---------------------------------------------------------------------------
// 5. duplicate_actor — copy an existing actor, optionally offset + relabeled.
//    Useful for laying out repeated scene elements (rows of props, etc.).
// ---------------------------------------------------------------------------
export function buildDuplicateActor({ identifier, offset = [0, 0, 0], label }) {
  const id = JSON.stringify(identifier);
  const off = JSON.stringify(offset);
  const lbl = label ? JSON.stringify(label) : 'None';
  return withPrelude(`
_a = _find_actor(${id})
if _a is None:
    RESULT = {"error": "No actor matched " + ${id} + "."}
else:
    _dup = _EAS.duplicate_actor(_a)
    if _dup is None:
        RESULT = {"error": "duplicate_actor returned None for " + ${id}}
    else:
        _o = ${off}
        _t = _dup.get_actor_transform()
        _newloc = unreal.Vector(_t.translation.x + float(_o[0]),
                                _t.translation.y + float(_o[1]),
                                _t.translation.z + float(_o[2]))
        _dup.set_actor_location(_newloc, False, False)
        _lbl = ${lbl}
        if _lbl:
            _dup.set_actor_label(_lbl)
        RESULT = {"duplicated": _actor_full(_dup)}
`);
}

// ---------------------------------------------------------------------------
// 7. save_editor — persist dirty map + content packages programmatically.
//    Placing/editing actors dirties packages; if the editor is left dirty and
//    something triggers a save, UEFN can pop a blocking "Select Content to Save"
//    MODAL that freezes the game thread (and thus the relay). This wraps
//    EditorLoadingAndSavingUtils.save_dirty_packages, which saves silently with
//    no dialog. OPT-IN ONLY — saving persists the open LEVEL, so do not call this
//    during a shared/corpus session where the level must stay untouched.
// ---------------------------------------------------------------------------
export function buildSaveEditor({ saveMapPackages = true, saveContentPackages = true } = {}) {
  const sm = saveMapPackages ? 'True' : 'False';
  const sc = saveContentPackages ? 'True' : 'False';
  return withPrelude(`
try:
    _ok = unreal.EditorLoadingAndSavingUtils.save_dirty_packages(${sm}, ${sc})
    RESULT = {"saved": bool(_ok), "save_map_packages": ${sm}, "save_content_packages": ${sc}}
except Exception as _e:
    RESULT = {"error": "save_dirty_packages failed: " + str(_e)}
`);
}

// ---------------------------------------------------------------------------
// 6. set_actor_folder — place an actor under an outliner folder for grouping.
//    Folder paths use "/" separators (e.g. "ButtonRoom/Props").
// ---------------------------------------------------------------------------
export function buildSetActorFolder({ identifier, folder }) {
  const id = JSON.stringify(identifier);
  const fld = JSON.stringify(folder);
  return withPrelude(`
_a = _find_actor(${id})
if _a is None:
    RESULT = {"error": "No actor matched " + ${id} + "."}
else:
    try:
        _a.set_folder_path(unreal.Name(${fld}))
        RESULT = {"actor": _actor_brief(_a), "folder": ${fld}}
    except Exception as _e:
        RESULT = {"error": "Could not set folder: " + str(_e), "actor": _actor_brief(_a)}
`);
}

// ---------------------------------------------------------------------------
// VISL-427 — batch properties + Content Browser asset ops
// Inspired by / compared with KirChuvakov/uefn-mcp-server (MIT). Implemented
// as relay snippets (EditorAssetLibrary / EditorUtilityLibrary), not their listener.
// ---------------------------------------------------------------------------

function _coerceSnippet() {
  return `
def _coerce(_before, _val):
    if isinstance(_before, unreal.Vector) and isinstance(_val, (list, tuple)) and len(_val) == 3:
        return unreal.Vector(float(_val[0]), float(_val[1]), float(_val[2]))
    if isinstance(_before, unreal.Rotator) and isinstance(_val, (list, tuple)) and len(_val) == 3:
        return unreal.Rotator(float(_val[0]), float(_val[1]), float(_val[2]))
    if isinstance(_before, unreal.Name) and isinstance(_val, str):
        return unreal.Name(_val)
    return _val
`;
}

/** Set several editor properties on one actor in a single relay round-trip. */
export function buildSetActorProperties({ identifier, properties }) {
  const id = JSON.stringify(identifier);
  const props = JSON.stringify(properties && typeof properties === 'object' && !Array.isArray(properties) ? properties : {});
  return withPrelude(`
${_coerceSnippet()}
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

function _assetBriefSnippet() {
  return `
def _asset_brief(_data):
    _name = str(_data.asset_name)
    _pkg = str(_data.package_name)
    _cls = str(_data.asset_class_path.asset_name) if hasattr(_data, "asset_class_path") else str(getattr(_data, "asset_class", ""))
    _obj = _name[:-2] if _name.endswith("_C") else _name
    _load = _pkg + "." + _obj + "_C" if _cls == "BlueprintGeneratedClass" else _pkg + "." + _name
    return {"name": _name, "path": _pkg, "class": _cls, "load_path": _load}
`;
}

/** Content Browser selection. */
export function buildGetSelectedAssets() {
  return withPrelude(`
${_assetBriefSnippet()}
try:
    _sel = list(unreal.EditorUtilityLibrary.get_selected_assets())
except Exception as _e:
    RESULT = {"error": "EditorUtilityLibrary.get_selected_assets failed: " + str(_e)}
else:
    _out = []
    for _obj in _sel:
        try:
            _data = unreal.EditorAssetLibrary.find_asset_data(_obj.get_path_name())
            if _data is not None:
                _out.append(_asset_brief(_data))
            else:
                _out.append({"name": _obj.get_name(), "path": _obj.get_path_name()})
        except Exception as _e:
            _out.append({"error": str(_e)})
    RESULT = {"count": len(_out), "assets": _out}
`);
}

/** One asset's registry data by package or object path. */
export function buildGetAssetInfo({ assetPath }) {
  const ap = JSON.stringify(assetPath);
  return withPrelude(`
${_assetBriefSnippet()}
_ap = ${ap}
_data = None
try:
    _data = unreal.EditorAssetLibrary.find_asset_data(_ap)
except Exception as _e:
    RESULT = {"error": "find_asset_data failed: " + str(_e), "asset_path": _ap}
    _data = False
if _data is None:
    RESULT = {"error": "Asset not found: " + _ap, "exists": False, "asset_path": _ap}
elif _data is not False:
    _info = _asset_brief(_data)
    _info["exists"] = True
    _info["asset_path"] = _ap
    RESULT = _info
`);
}

export function buildDoesAssetExist({ assetPath }) {
  const ap = JSON.stringify(assetPath);
  return withPrelude(`
_ap = ${ap}
try:
    _exists = bool(unreal.EditorAssetLibrary.does_asset_exist(_ap))
    RESULT = {"exists": _exists, "asset_path": _ap}
except Exception as _e:
    RESULT = {"error": "does_asset_exist failed: " + str(_e), "asset_path": _ap}
`);
}

export function buildRenameAsset({ oldPath, newPath }) {
  const oldP = JSON.stringify(oldPath);
  const newP = JSON.stringify(newPath);
  return withPrelude(`
_old = ${oldP}; _new = ${newP}
try:
    _ok = bool(unreal.EditorAssetLibrary.rename_asset(_old, _new))
    RESULT = {"success": _ok, "old_path": _old, "new_path": _new}
except Exception as _e:
    RESULT = {"error": "rename_asset failed: " + str(_e), "old_path": _old, "new_path": _new}
`);
}

export function buildDuplicateAsset({ sourcePath, destPath }) {
  const src = JSON.stringify(sourcePath);
  const dst = JSON.stringify(destPath);
  return withPrelude(`
_src = ${src}; _dst = ${dst}
try:
    _obj = unreal.EditorAssetLibrary.duplicate_asset(_src, _dst)
    RESULT = {"success": _obj is not None, "source_path": _src, "dest_path": _dst,
              "duplicated": _obj.get_path_name() if _obj is not None else None}
except Exception as _e:
    RESULT = {"error": "duplicate_asset failed: " + str(_e), "source_path": _src, "dest_path": _dst}
`);
}

export function buildDeleteAsset({ assetPath }) {
  const ap = JSON.stringify(assetPath);
  return withPrelude(`
_ap = ${ap}
try:
    _ok = bool(unreal.EditorAssetLibrary.delete_asset(_ap))
    RESULT = {"success": _ok, "asset_path": _ap}
except Exception as _e:
    RESULT = {"error": "delete_asset failed: " + str(_e), "asset_path": _ap}
`);
}

export function buildSaveAsset({ assetPath }) {
  const ap = JSON.stringify(assetPath);
  return withPrelude(`
_ap = ${ap}
try:
    _ok = bool(unreal.EditorAssetLibrary.save_asset(_ap))
    RESULT = {"success": _ok, "asset_path": _ap}
except Exception as _e:
    RESULT = {"error": "save_asset failed: " + str(_e), "asset_path": _ap}
`);
}

/**
 * Broader Content Browser search than list_assets (which defaults to
 * BlueprintGeneratedClass under /Game/Creative/Sets). Empty className = any class.
 */
export function buildSearchAssets({
  directory = '/Game',
  keyword = '',
  className = '',
  recursive = true,
  limit = 50,
} = {}) {
  const p = JSON.stringify(directory || '/Game');
  const kw = JSON.stringify(keyword || '');
  const cls = JSON.stringify(className || '');
  const rec = recursive ? 'True' : 'False';
  const lim = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 50;
  return withPrelude(`
${_assetBriefSnippet()}
_path = ${p}
_kw = ${kw}.lower()
_cls = ${cls}
_filter = unreal.ARFilter(
    package_paths=[_path], recursive_paths=${rec},
    class_names=[_cls] if _cls else [],
)
_out = []
_total = 0
for _a in _AR.get_assets(_filter):
    _name = str(_a.asset_name)
    _pkg = str(_a.package_name)
    if _kw and _kw not in _name.lower() and _kw not in _pkg.lower():
        continue
    _total += 1
    if len(_out) < ${lim}:
        _out.append(_asset_brief(_a))
RESULT = {"matched": _total, "returned": len(_out), "assets": _out,
          "directory": _path, "class_name": _cls or None, "recursive": ${rec}}
`);
}

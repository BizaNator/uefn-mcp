# Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
#
# Safe "every actor in the level" helper for editor Python (relay snippets).
#
# Why: in UEFN 44.00 (FORT-1209377, Ready for QA) editor Python that enumerates
# ALL actors of a large World Partition level crashes the editor with
# EXCEPTION_ACCESS_VIOLATION reading 0x28:
#   EditorActorSubsystem.get_all_level_actors()
#   GameplayStatics.get_all_actors_of_class(world, unreal.Actor)
# A native access violation cannot be caught with try/except, so the only fix is
# to never make those calls on an affected build. Queries on a concrete class
# (a device class, EntityProxyActor, StaticMeshActor) were reported to work.
#
# What this does: on 44.x or newer (or when the build cannot be read) it
# collects the actor classes that are actually in the level, then calls
# get_all_actors_of_class once per concrete class and merges the results.
# On older builds it keeps the original calls, so nothing changes there.
#
# Nothing here refuses to run. Override with UEFN_MCP_ACTOR_ENUM=legacy
# (always the old calls) or classwise (always per-class) in the client's
# environment; the default is auto.
#
# Class discovery is the part Epic has not documented, so it is layered and every
# layer is best effort: a fixed list of common concrete classes, plus the classes of
# the level's external-actor assets (Asset Registry, /<mount>/__ExternalActors__),
# plus the current selection. Unloaded World Partition cells are never returned by
# either call. The last enumeration is described in `_uefn_actor_enum_info`.
#
# UNCONFIRMED on a live 44.00 editor: the per-class queries are the reporter's
# workaround; the class discovery below was written against the documented
# unreal Python API and tested only with a mock editor.

import re
import unreal

_UEFN_ACTOR_ENUM_MODE = "auto"   # auto | classwise | legacy (client rewrites this line)
_UEFN_ACTOR_CLASS_CAP = 600

_UEFN_SEED_CLASS_NAMES = (
    "EntityProxyActor",          # Scene Graph entities / prefabs
    "StaticMeshActor", "SkeletalMeshActor", "InstancedStaticMeshActor",
    "DirectionalLight", "PointLight", "SpotLight", "RectLight", "SkyLight",
    "SkyAtmosphere", "VolumetricCloud", "ExponentialHeightFog",
    "PlayerStart", "CameraActor", "Landscape", "LandscapeProxy",
    "TriggerVolume", "TextRenderActor", "DecalActor", "NiagaraActor",
    "AudioVolume", "BlockingVolume", "PostProcessVolume",
)

_uefn_actor_enum_info = {"mode": None, "build": None, "classes": 0, "note": None}


def _uefn_engine_build():
    """(major, minor) from the engine version string, or None when unreadable."""
    try:
        text = str(unreal.SystemLibrary.get_engine_version())
    except Exception:
        return None
    m = re.search(r"Release-(\d+)\.(\d+)", text) or re.search(r"\b(\d{2})\.(\d{2})\b", text)
    if not m:
        return None
    return int(m.group(1)), int(m.group(2))


def _uefn_enum_mode():
    mode = str(_UEFN_ACTOR_ENUM_MODE or "auto").lower()
    if mode in ("legacy", "classwise"):
        return mode
    build = _uefn_engine_build()
    _uefn_actor_enum_info["build"] = "%d.%02d" % build if build else None
    if build is not None and build < (44, 0):
        return "legacy"
    return "classwise"


def _uefn_editor_world():
    try:
        return unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
    except Exception:
        pass
    try:
        return unreal.EditorLevelLibrary.get_editor_world()
    except Exception:
        return None


def _uefn_is_bare_actor(cls):
    try:
        return cls == unreal.Actor or cls.get_name() == "Actor"
    except Exception:
        return False


def _uefn_external_actor_classes(world):
    """Concrete actor classes of the level's external actors, from the Asset Registry."""
    found = {}
    try:
        pkg = str(world.get_outermost().get_name())
        mount = [p for p in pkg.split("/") if p][0]
        registry = unreal.AssetRegistryHelpers.get_asset_registry()
        assets = registry.get_assets_by_path(
            "/%s/__ExternalActors__" % mount, recursive=True, include_only_on_disk_assets=False)
    except Exception:
        return found
    for asset in assets or []:
        try:
            cp = asset.asset_class_path
            path = "%s.%s" % (cp.package_name, cp.asset_name)
        except Exception:
            continue
        if path in found or len(found) >= _UEFN_ACTOR_CLASS_CAP:
            continue
        try:
            cls = unreal.load_class(None, path)
        except Exception:
            cls = None
        if cls is not None and not _uefn_is_bare_actor(cls):
            found[path] = cls
    return found


def _uefn_path_of(actor):
    try:
        return actor.get_path_name()
    except Exception:
        return None


def _uefn_key(actor):
    """Dedupe key: the object path, or the Python identity when the path is unreadable."""
    return _uefn_path_of(actor) or ("id:%d" % id(actor))


def _uefn_level_actors():
    """Every loaded actor in the level, without the 44.00 enumerate-everything crash."""
    mode = _uefn_enum_mode()
    _uefn_actor_enum_info.update({"mode": mode, "classes": 0, "note": None})
    seen = {}
    if mode == "legacy":
        # Original behavior (UEFN 43.x and older): get_all_level_actors() is blind to
        # Scene Graph entity proxies, so union it with the whole-world class query.
        try:
            eas = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
            for a in eas.get_all_level_actors() or []:
                seen[_uefn_key(a)] = a
        except Exception:
            pass
        try:
            w = _uefn_editor_world()
            for a in unreal.GameplayStatics.get_all_actors_of_class(w, unreal.Actor):
                seen.setdefault(_uefn_key(a), a)
        except Exception:
            pass
        return [a for p, a in seen.items() if "TRASH_" not in p]

    world = _uefn_editor_world()
    classes = {}
    for name in _UEFN_SEED_CLASS_NAMES:
        cls = vars(unreal).get(name)
        if cls is not None and not _uefn_is_bare_actor(cls):
            classes["seed:" + name] = cls
    classes.update(_uefn_external_actor_classes(world))
    queried = 0
    for key, cls in classes.items():
        try:
            for a in unreal.GameplayStatics.get_all_actors_of_class(world, cls):
                seen.setdefault(_uefn_key(a), a)
            queried += 1
        except Exception:
            continue
    try:
        eas = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
        for a in eas.get_selected_level_actors() or []:
            p = _uefn_path_of(a)
            if p:
                seen.setdefault(p, a)
    except Exception:
        pass
    _uefn_actor_enum_info["classes"] = queried
    _uefn_actor_enum_info["note"] = (
        "per-class queries (UEFN 44.00 crashes on whole-level enumeration, FORT-1209377); "
        "actors whose class is not in the level's external-actor assets or the seed list "
        "can be missed. Look one up by path with find_object, or set "
        "UEFN_MCP_ACTOR_ENUM=legacy on a build without the crash.")
    return [a for p, a in seen.items() if "TRASH_" not in p]


def _uefn_find_actor_by_path(path):
    """Resolve one actor by object path with no enumeration (safe on every build)."""
    if not path:
        return None
    try:
        obj = unreal.find_object(None, path)
    except Exception:
        obj = None
    return obj if isinstance(obj, unreal.Actor) else None


def _uefn_in_level(actor):
    """True when `actor` is a loaded actor of the editor level.

    On an affected build this asks only for the actor's own concrete class (the
    reporter's working query) instead of enumerating the whole level.
    """
    if actor is None:
        return False
    if _uefn_enum_mode() == "classwise":
        try:
            cls = actor.get_class()
            if not _uefn_is_bare_actor(cls):
                world = _uefn_editor_world()
                for a in unreal.GameplayStatics.get_all_actors_of_class(world, cls):
                    if a == actor:
                        return True
                return False
        except Exception:
            pass
    return actor in _uefn_level_actors()

"""Which placed actors charge the project's Verse `Assets` and `_Verse` packages in the memory calculation.

Runs INSIDE the UEFN editor (python relay / run_editor_python). Read-only: loads nothing, saves nothing, deletes nothing.

UNVERIFIED: this file has not had a live editor relay run. It is the first step, before any sg_bake convert.

The memory calculation charges `/<Mount>/_Verse/Assets` whole as soon as one loaded actor's saved data references an
object in it (a placed Scene Graph kit piece, a device @editable holding a project asset, or an @editable whose
default is constructed in Verse and instanced onto the device). This script asks the asset registry which map
packages (the map and its one-file-per-actor packages under `/<Mount>/__ExternalActors__/<map>/`) reference each
target package, resolves them to the loaded actors (label, class), and for every actor that references Assets lists
the saved asset-instance subobjects (class name `Assets_*`, `VerseMaterialInstance*`, or a class inside the Assets
package) with their property paths. It also records whether `_Verse` itself depends on `Assets` (it should not).

Relay usage (keep it in a namespace; nothing runs on exec):
    ns = {}
    exec(open(r'<skill>/scripts/memcalc_charge_audit.py').read(), ns)
    report = ns['run']('/ExampleProject', '/ExampleProject/ExampleProject', out_path=r'C:/temp/charge_audit.json')
    print(json.dumps(report['summary'], indent=1))

The pure helpers (path filtering, grouping, report assembly) import without `unreal`; see test_memcalc_charge_audit.py.
"""
from __future__ import annotations

import json
import os

try:  # inside the editor
    import unreal  # type: ignore
except ImportError:  # unit tests / plain python
    unreal = None

ASSET_INSTANCE_CLASS_PREFIXES = ("Assets_", "VerseMaterialInstance")


# --------------------------------------------------------------------------------------------------------------------
# Pure helpers (no unreal)
# --------------------------------------------------------------------------------------------------------------------
def normalize_mount(mount: str) -> str:
    """'ExampleProject', '/ExampleProject/' -> '/ExampleProject'."""
    m = (mount or "").strip().strip("/")
    if not m or "/" in m:
        raise ValueError("mount must be one path segment such as /ExampleProject, got %r" % mount)
    return "/" + m


def package_of(path: str) -> str:
    """Package name of an object or package path: '/A/B.B:PersistentLevel.X' -> '/A/B'."""
    p = (path or "").strip()
    for sep in (":", "."):
        p = p.split(sep, 1)[0]
    return p.rstrip("/")


def target_packages(mount: str) -> dict:
    m = normalize_mount(mount)
    return {"assets": m + "/_Verse/Assets", "verse": m + "/_Verse"}


def map_scope(mount: str, map_package: str) -> dict:
    """The map package and the folders that hold its external actors / objects (World Partition, one file per actor)."""
    m = normalize_mount(mount)
    pkg = package_of(map_package)
    if not pkg.startswith(m + "/"):
        raise ValueError("map %s is not under mount %s" % (pkg, m))
    rel = pkg[len(m) + 1:]
    return {
        "map": pkg,
        "prefixes": [m + "/__ExternalActors__/" + rel + "/", m + "/__ExternalObjects__/" + rel + "/"],
    }


def in_map_scope(package: str, scope: dict) -> bool:
    p = package_of(package)
    return p == scope["map"] or any(p.startswith(prefix) for prefix in scope["prefixes"])


def filter_map_referencers(referencers, scope: dict) -> list:
    """Unique, sorted package names that belong to the map (drops other maps, assets, Verse packages)."""
    return sorted({package_of(str(r)) for r in referencers if in_map_scope(str(r), scope)})


def group_referencers(by_target: dict) -> dict:
    """{'assets': [...], 'verse': [...]} -> overlap sets used by the summary."""
    assets, verse = set(by_target.get("assets", [])), set(by_target.get("verse", []))
    return {
        "assets_and_verse": sorted(assets & verse),
        "assets_only": sorted(assets - verse),
        "verse_only": sorted(verse - assets),
    }


def is_asset_instance(class_name: str, class_path: str = "", assets_package: str = "") -> bool:
    """A saved asset instance on a placed actor: a Verse asset wrapper / material instance, or any class defined in
    the project's Verse Assets package."""
    if class_name.startswith(ASSET_INSTANCE_CLASS_PREFIXES):
        return True
    return bool(assets_package) and package_of(class_path) == assets_package


def relative_property_path(owner_path: str, sub_path: str) -> str | None:
    """'/M/Map.Map:PersistentLevel.Dev.Verse_0.__verse_0x1_UI' under '/M/Map.Map:PersistentLevel.Dev'
    -> 'Verse_0.__verse_0x1_UI'. None when sub_path is not under owner_path."""
    if sub_path.startswith(owner_path + "."):
        return sub_path[len(owner_path) + 1:]
    return None


def clean_verse_name(segment: str) -> str:
    """'__verse_0x34874C7C_Volume' -> 'Volume' (generated Verse field names carry a hash prefix)."""
    if segment.startswith("__verse_0x"):
        parts = segment.split("_", 4)
        return parts[4] if len(parts) == 5 else segment
    return segment


def readable_property_path(rel: str) -> str:
    return ".".join(clean_verse_name(s) for s in rel.split("."))


def build_report(mount: str, map_package: str, referencers: dict, actors: dict, subobjects: dict,
                 verse_depends_on_assets: bool | None) -> dict:
    """Assemble the JSON report.
    referencers: {'assets': [all referencer packages], 'verse': [...]} straight from the asset registry.
    actors: {package: {'label', 'class', 'path'}} for loaded actors (missing = not loaded / not an actor package).
    subobjects: {package: [{'property', 'class', 'asset'}]} asset instances found on Assets-referencing actors."""
    scope = map_scope(mount, map_package)
    targets = target_packages(mount)
    in_map = {k: filter_map_referencers(v, scope) for k, v in referencers.items()}
    out = {"mount": normalize_mount(mount), "map": scope["map"], "targets": {}, "groups": group_referencers(in_map)}
    for key, pkgs in in_map.items():
        rows = []
        for pkg in pkgs:
            row = {"package": pkg}
            row.update(actors.get(pkg, {"label": None, "class": None, "path": None}))
            if key == "assets":
                row["asset_instances"] = subobjects.get(pkg, [])
            rows.append(row)
        out["targets"][key] = {
            "package": targets[key],
            "referencers_total": len(set(package_of(str(r)) for r in referencers.get(key, []))),
            "map_referencers": len(pkgs),
            "rows": rows,
        }
    out["summary"] = {
        "assets_map_referencers": out["targets"].get("assets", {}).get("map_referencers"),
        "verse_map_referencers": out["targets"].get("verse", {}).get("map_referencers"),
        "verse_depends_on_assets": verse_depends_on_assets,
        "assets_actors": [r["label"] or r["package"] for r in out["targets"].get("assets", {}).get("rows", [])],
        "next": ("Assets is charged by the actors listed under targets.assets: clear or lazify those @editables, "
                 "convert placed SG kit pieces (HISM bake or zone spawner), then re-run the memory calculation."
                 if out["targets"].get("assets", {}).get("map_referencers") else
                 "No map package references the Verse Assets package."),
    }
    return out


# --------------------------------------------------------------------------------------------------------------------
# Editor side
# --------------------------------------------------------------------------------------------------------------------
def _registry():
    return unreal.AssetRegistryHelpers.get_asset_registry()


def _options():
    return unreal.AssetRegistryDependencyOptions(
        include_soft_package_references=True, include_hard_package_references=True,
        include_searchable_names=False, include_soft_management_references=False,
        include_hard_management_references=False)


def get_referencers(package: str) -> list:
    return [str(r) for r in (_registry().get_referencers(package, _options()) or [])]


def get_dependencies(package: str) -> list:
    return [str(d) for d in (_registry().get_dependencies(package, _options()) or [])]


def _package_name(obj) -> str | None:
    for getter in ("get_package", "get_outermost"):
        try:
            pkg = getattr(obj, getter)()
            if pkg:
                return pkg.get_name()
        except Exception:
            continue
    return None


def loaded_actors_by_package() -> dict:
    """External actor package -> label/class/path for every loaded level actor."""
    out = {}
    eas = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    for a in eas.get_all_level_actors():
        pkg = _package_name(a)
        if not pkg:
            continue
        out[pkg] = {"label": a.get_actor_label(), "class": a.get_class().get_name(),
                    "path": unreal.SystemLibrary.get_path_name(a)}
    return out


def asset_instances(owner_paths: dict, assets_package: str) -> dict:
    """{package: actor_path} -> {package: [{'property', 'readable', 'class', 'class_path', 'asset'}]} in one pass over
    loaded objects."""
    found = {pkg: [] for pkg in owner_paths}
    if not owner_paths:
        return found
    by_path = {path: pkg for pkg, path in owner_paths.items() if path}
    for o in unreal.ObjectIterator(unreal.Object):
        try:
            p = unreal.SystemLibrary.get_path_name(o)
        except Exception:
            continue
        hit = None
        for path in by_path:  # few Assets owners; a linear check is fine
            if p.startswith(path + "."):
                hit = path
                break
        if not hit:
            continue
        try:
            cls = o.get_class()
            cname, cpath = cls.get_name(), unreal.SystemLibrary.get_path_name(cls)
        except Exception:
            continue
        if not is_asset_instance(cname, cpath, assets_package):
            continue
        rel = relative_property_path(hit, p)
        asset = None
        for prop in ("AssetForEditor", "assetForEditor"):
            try:
                v = o.get_editor_property(prop)
                asset = unreal.SystemLibrary.get_path_name(v) if v else None
                break
            except Exception:
                continue
        found[by_path[hit]].append({"property": rel, "readable": readable_property_path(rel), "class": cname,
                                    "class_path": cpath, "asset": asset})
    return found


def run(mount: str, map_package: str, out_path: str | None = None, list_subobjects: bool = True) -> dict:
    """Audit the open map. Returns the report; writes JSON to out_path when given."""
    if unreal is None:
        raise RuntimeError("run() needs the UEFN editor (import unreal failed)")
    targets = target_packages(mount)
    refs = {key: get_referencers(pkg) for key, pkg in targets.items()}
    actors = loaded_actors_by_package()
    scope = map_scope(mount, map_package)
    assets_pkgs = filter_map_referencers(refs["assets"], scope)
    subs = {}
    if list_subobjects:
        subs = asset_instances({p: actors.get(p, {}).get("path") for p in assets_pkgs}, targets["assets"])
    deps = get_dependencies(targets["verse"])
    report = build_report(mount, map_package, refs, actors, subs,
                          verse_depends_on_assets=targets["assets"] in {package_of(d) for d in deps})
    if out_path:
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        with open(out_path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(report, f, indent=1)
    return report


if __name__ == "__main__" and unreal is not None:
    import sys
    if len(sys.argv) < 3:
        print("usage: memcalc_charge_audit.py MOUNT MAP_PACKAGE [OUT.json]")
    else:
        r = run(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
        print(json.dumps(r["summary"], indent=1))

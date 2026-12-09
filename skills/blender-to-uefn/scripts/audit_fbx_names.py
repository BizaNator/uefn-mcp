"""Read binary FBX files and check every mesh's Geometry name against its Model name.

Run:
  blender -b --factory-startup --python audit_fbx_names.py -- --json out.json a.fbx [b.fbx ...]

Reads the FBX bytes with Blender's bundled FBX parser. Nothing is imported into a
scene, so the answer does not depend on how Blender would rebuild the file. UEFN's
Interchange import names a static mesh from these nodes: a Geometry whose name
differs from its Model, or a Model parented to something other than the scene
root, is the usual cause of an asset that imports under the wrong name or as
several meshes. Exit code 1 when any file fails.
"""
import argparse
import json
import sys
from pathlib import Path

from io_scene_fbx import parse_fbx


def _name(element):
    return element.props[1].split(b"\x00")[0].decode("utf-8", "replace")


def audit(path):
    root, version = parse_fbx.parse(str(path))
    objects = next(e for e in root.elems if e.id == b"Objects")
    connections = next(e for e in root.elems if e.id == b"Connections")
    geometries = {e.props[0]: _name(e) for e in objects.elems if e.id == b"Geometry"}
    models = {e.props[0]: e for e in objects.elems if e.id == b"Model"}
    links = [e.props for e in connections.elems if e.id == b"C" and e.props[0] == b"OO"]
    rows = []
    for geometry_id, geometry_name in geometries.items():
        owners = [link[2] for link in links if link[1] == geometry_id and link[2] in models]
        if len(owners) != 1:
            rows.append({"geometry": geometry_name, "model": None, "names_match": False, "unparented": False,
                         "problem": "geometry used by %d models" % len(owners)})
            continue
        model_id = owners[0]
        parents = [link[2] for link in links if link[1] == model_id]
        model_name = _name(models[model_id])
        rows.append({"geometry": geometry_name, "model": model_name, "names_match": geometry_name == model_name,
                     "unparented": parents == [0]})
    return {"file": Path(path).name, "fbx_version": version, "meshes": rows,
            "pass": bool(rows) and all(r["names_match"] and r["unparented"] for r in rows)}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--json", required=True)
    parser.add_argument("files", nargs="+")
    args = parser.parse_args(argv)
    results = [audit(f) for f in args.files]
    Path(args.json).write_text(json.dumps({"files": results, "pass": all(r["pass"] for r in results)}, indent=2), encoding="utf-8")
    print("UEFNMCP_FBX_NAMES files=%d pass=%d fail=%d" % (len(results), sum(r["pass"] for r in results), sum(not r["pass"] for r in results)))
    sys.exit(0 if all(r["pass"] for r in results) else 1)


if __name__ == "__main__":
    main()

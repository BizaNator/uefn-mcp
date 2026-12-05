"""Read back an FBX in a fresh Blender scene: bounds (cm), tris, UCX hulls, LODs,
materials, UV and vertex-colour layers. Use it on every export before import.

Run:
  blender -b --factory-startup --python inspect_fbx.py -- file.fbx [more.fbx] [--json out.json]
"""
import argparse
import json
import sys

import bpy
from mathutils import Vector


def inspect(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=path)
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    res = {"file": path, "objects": []}
    for o in meshes:
        me = o.data
        pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
        mn = [min(p[i] for p in pts) for i in range(3)]
        mx = [max(p[i] for p in pts) for i in range(3)]
        res["objects"].append({
            "name": o.name,
            "kind": "ucx" if o.name.startswith("UCX_") else ("lod" if "_LOD" in o.name else "mesh"),
            "tris": sum(len(p.vertices) - 2 for p in me.polygons),
            # Blender imports FBX cm back to metres; report UE units (cm).
            "bounds_cm": [[round(v * 100, 2) for v in mn], [round(v * 100, 2) for v in mx]],
            "materials": [s.material.name for s in o.material_slots if s.material],
            "uv_layers": [u.name for u in me.uv_layers],
            "color_layers": [c.name for c in me.color_attributes],
        })
    return res


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("files", nargs="+")
    parser.add_argument("--json")
    args = parser.parse_args(argv)
    results = [inspect(p) for p in args.files]
    if args.json:
        with open(args.json, "w", encoding="utf-8") as stream:
            json.dump(results, stream, indent=2)
    text = json.dumps(results)
    print("INSPECT_RESULT " + text)


if __name__ == "__main__":
    main()

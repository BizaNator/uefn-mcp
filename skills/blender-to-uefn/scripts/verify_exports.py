"""Re-import every FBX named in an EXPORTS.json in a clean Blender and compare it with the record.

Run:
  blender -b --factory-startup --python verify_exports.py -- --exports EXPORTS.json --json FBX_ROUNDTRIP.json
          [--tolerance 0.001] [--uv-channels N] [--onehot-mask]

Checked for every row: the file's sha256, bounds within the tolerance (in the .blend's units),
the triangle count, the slot names and order, the triangles per slot, and the collision hull names.
Optional, for kits that need them: --uv-channels N (exact UV channel count) and --onehot-mask
(the active colour attribute holds exactly one RGB channel at 1 per corner with alpha 0).
This is a Blender round trip: it catches a broken export, not how UEFN imports the file.
Exit code 1 when any row fails.
"""
import argparse
import collections
import hashlib
import json
import sys
from pathlib import Path

import bpy


def clear_scene():
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for collection in (bpy.data.meshes, bpy.data.materials):
        for item in list(collection):
            collection.remove(item)


def check_row(base, row, scale, args):
    problems = []
    path = base / row["fbx"]
    if not path.is_file():
        return {"name": row["name"], "pass": False, "problems": ["file missing"]}
    if hashlib.sha256(path.read_bytes()).hexdigest() != row["sha256"]:
        problems.append("sha256 differs from the record")
    clear_scene()
    bpy.context.scene.unit_settings.system = "METRIC"
    bpy.context.scene.unit_settings.scale_length = scale
    bpy.ops.import_scene.fbx(filepath=str(path), use_custom_normals=True)
    render = [o for o in bpy.data.objects if o.type == "MESH" and not o.name.startswith("UCX_")]
    if len(render) != 1:
        return {"name": row["name"], "pass": False, "problems": ["expected one render mesh, found %s" % [o.name for o in render]]}
    ob = render[0]
    mesh = ob.data
    mesh.calc_loop_triangles()
    points = [ob.matrix_world @ v.co for v in mesh.vertices]
    box = [min(p[k] for p in points) for k in range(3)] + [max(p[k] for p in points) for k in range(3)]
    error = max(abs(a - b) for a, b in zip(box, row["bounds"]))
    if error > args.tolerance:
        problems.append("bounds differ by %.6f" % error)
    if len(mesh.loop_triangles) != row["triangles"]:
        problems.append("triangles %d, record %d" % (len(mesh.loop_triangles), row["triangles"]))
    slots = [m.name if m else None for m in mesh.materials]
    if slots != row["slots"]:
        problems.append("slots %s, record %s" % (slots, row["slots"]))
    counts = {str(k): v for k, v in sorted(collections.Counter(t.material_index for t in mesh.loop_triangles).items())}
    if counts != row["face_material_triangle_counts"]:
        problems.append("triangles per slot %s, record %s" % (counts, row["face_material_triangle_counts"]))
    hulls = sorted(o.name for o in bpy.data.objects if o.name.startswith("UCX_"))
    if hulls != sorted(row["ucx_names"]):
        problems.append("collision %s, record %s" % (hulls, row["ucx_names"]))
    if args.uv_channels is not None and len(mesh.uv_layers) != args.uv_channels:
        problems.append("uv channels %d, need %d" % (len(mesh.uv_layers), args.uv_channels))
    if args.onehot_mask:
        if not mesh.color_attributes:
            problems.append("no colour attribute for the mask")
        else:
            attr = mesh.color_attributes.active_color or mesh.color_attributes[0]
            bad = sum(1 for c in attr.data if abs(c.color[3]) > 0.0041 or sum(x > 0.99 for x in c.color[:3]) != 1)
            if bad:
                problems.append("mask: %d corners are not one-hot RGB with alpha 0" % bad)
    return {"name": row["name"], "pass": not problems, "problems": problems, "bounds_max_error": error,
            "triangles": len(mesh.loop_triangles), "slots": slots, "uv_channels": len(mesh.uv_layers), "ucx": len(hulls)}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--exports", required=True)
    parser.add_argument("--json", required=True)
    parser.add_argument("--tolerance", type=float, default=0.001)
    parser.add_argument("--uv-channels", type=int)
    parser.add_argument("--onehot-mask", action="store_true")
    args = parser.parse_args(argv)
    path = Path(args.exports).resolve()
    record = json.loads(path.read_text(encoding="utf-8"))
    rows = [r for r in record["rows"] if r.get("sha256")]
    results = [check_row(path.parent, r, record.get("unit_scale_length", 1.0), args) for r in rows]
    skipped = [r.get("name") for r in record["rows"] if not r.get("sha256")]
    ok = bool(results) and all(r["pass"] for r in results) and not skipped
    Path(args.json).write_text(json.dumps({"results": results, "not_exported": skipped, "pass": ok,
                                           "native": "NOT RUN. A Blender round trip is source evidence only."}, indent=2), encoding="utf-8")
    print("UEFNMCP_VERIFY_EXPORTS rows=%d pass=%d fail=%d" % (len(results), sum(r["pass"] for r in results), sum(not r["pass"] for r in results)))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()

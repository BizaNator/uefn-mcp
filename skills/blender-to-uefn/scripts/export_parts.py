"""Export named mesh parts from one .blend as one FBX each, with a record of what was exported.

Run:
  blender -b --factory-startup --python export_parts.py -- --blend in.blend --parts PARTS.json --out out_dir

PARTS.json: {"parts": [{"name": "SM_Crate", "slots": ["Wood", "Metal"], "ucx_objects": ["UCX_SM_Crate_00"]}]}
  name         the mesh object to export; the FBX, its Model and its Geometry all get this name
  slots        the material slot names, in order; face material indices are kept
  ucx_objects  optional collision hulls; default: every object named UCX_<name>_*

Each part is exported from a fresh load of the .blend, as a triangulated copy at the
origin with an identity transform. The source object must already have an identity
transform: a moved or rotated source is an error, not something this script fixes,
because a silent fix here would differ from what the artist sees. Every FBX is then
read back as bytes (audit_fbx_names) and must pass.

Writes out_dir/fbx/<name>.fbx, out_dir/EXPORTS.json and out_dir/MANIFEST.sha256.
EXPORTS.json is the source record that verify_exports.py and the UEFN readback compare against.
It is source evidence only: nothing here proves how UEFN imports the file.
Exit code 1 when any part fails.
"""
import argparse
import collections
import hashlib
import json
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))
from audit_fbx_names import audit  # noqa: E402


def bounds(mesh):
    return [min(v.co[k] for v in mesh.vertices) for k in range(3)] + [max(v.co[k] for v in mesh.vertices) for k in range(3)]


def is_identity(matrix):
    identity = Matrix.Identity(4)
    return max(abs(matrix[i][j] - identity[i][j]) for i in range(4) for j in range(4)) < 1e-5


def free_name(name):
    for ob in list(bpy.data.objects):
        if ob.name == name:
            ob.name = "SOURCE_ONLY_" + name
    for me in list(bpy.data.meshes):
        if me.name == name:
            me.name = "SOURCE_ONLY_" + name


def export_copy(source, name):
    if not is_identity(source.matrix_world):
        raise ValueError("%s: source transform is not identity; apply it in the .blend first" % source.name)
    mesh = source.data.copy()
    free_name(name)
    mesh.name = name
    copy = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(copy)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    copy.matrix_world = Matrix.Identity(4)
    copy.hide_render = False
    copy.hide_set(False)
    copy.select_set(True)
    if copy.name != name or mesh.name != name:
        raise ValueError("%s: name taken in the .blend" % name)
    return copy


def export_part(blend, part, out):
    bpy.ops.wm.open_mainfile(filepath=str(blend))
    name = part["name"]
    if name not in bpy.data.objects or bpy.data.objects[name].type != "MESH":
        raise ValueError("%s: no mesh object with this name" % name)
    source = bpy.data.objects[name]
    hull_names = part.get("ucx_objects")
    if hull_names is None:
        hull_names = sorted(o.name for o in bpy.data.objects if o.name.startswith("UCX_" + name + "_"))
    missing = [h for h in hull_names if h not in bpy.data.objects]
    if missing:
        raise ValueError("%s: collision objects not found: %s" % (name, ", ".join(missing)))
    hulls_src = [bpy.data.objects[h] for h in hull_names]
    source_bounds = bounds(source.data)
    bpy.ops.object.select_all(action="DESELECT")
    copy = export_copy(source, name)
    indices = [poly.material_index for poly in copy.data.polygons]
    slots = list(part["slots"])
    if not slots:
        raise ValueError("%s: slots is empty" % name)
    copy.data.materials.clear()
    for slot in slots:
        copy.data.materials.append(bpy.data.materials.get(slot) or bpy.data.materials.new(slot))
    for poly, index in zip(copy.data.polygons, indices):
        if index >= len(slots):
            raise ValueError("%s: a face uses material index %d but only %d slots are named" % (name, index, len(slots)))
        poly.material_index = index
    hulls = [export_copy(src, "UCX_%s_%02d" % (name, i)) for i, src in enumerate(hulls_src)]
    bpy.context.view_layer.objects.active = copy
    dest = out / "fbx" / (name + ".fbx")
    bpy.ops.export_scene.fbx(filepath=str(dest), use_selection=True, object_types={"MESH"}, axis_forward="-Y", axis_up="Z",
                             apply_unit_scale=True, bake_space_transform=False, use_mesh_modifiers=False,
                             mesh_smooth_type="FACE", add_leaf_bones=False, use_triangles=False)
    names = audit(dest)
    expected_models = {name} | {h.name for h in hulls}
    found_models = {row["model"] for row in names["meshes"]}
    copy.data.calc_loop_triangles()
    tri_counts = collections.Counter(t.material_index for t in copy.data.loop_triangles)
    data = dest.read_bytes()
    problems = []
    if not names["pass"]:
        problems.append("binary FBX names or parents wrong")
    if found_models != expected_models:
        problems.append("FBX models %s, expected %s" % (sorted(found_models), sorted(expected_models)))
    if not copy.data.loop_triangles:
        problems.append("no triangles")
    return {
        "name": name, "fbx": "fbx/%s.fbx" % name, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
        "bounds": bounds(copy.data), "source_bounds": source_bounds, "triangles": len(copy.data.loop_triangles),
        "slots": slots, "face_material_triangle_counts": {str(k): v for k, v in sorted(tri_counts.items())},
        "uv_channels": len(copy.data.uv_layers), "color_attributes": len(copy.data.color_attributes),
        "ucx_names": [h.name for h in hulls], "fbx_names": names, "problems": problems, "pass": not problems,
    }


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--blend", required=True)
    parser.add_argument("--parts", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    blend, out = Path(args.blend).resolve(), Path(args.out).resolve()
    (out / "fbx").mkdir(parents=True, exist_ok=True)
    spec = json.loads(Path(args.parts).read_text(encoding="utf-8"))
    parts = spec.get("parts", [spec]) if isinstance(spec, dict) else spec
    rows = []
    for part in parts:
        try:
            rows.append(export_part(blend, part, out))
        except Exception as error:  # one bad part is reported; the others still export
            rows.append({"name": part.get("name"), "pass": False, "problems": [str(error)]})
    bpy.ops.wm.open_mainfile(filepath=str(blend))
    scale = bpy.context.scene.unit_settings.scale_length
    record = {"blender": bpy.app.version_string, "source": blend.name, "unit_scale_length": scale,
              "fbx_settings": {"axis_forward": "-Y", "axis_up": "Z", "apply_unit_scale": True, "triangulated": True},
              "rows": rows, "pass": all(r["pass"] for r in rows),
              "native": "NOT RUN. This is source evidence; read the import back in UEFN."}
    (out / "EXPORTS.json").write_text(json.dumps(record, indent=2), encoding="utf-8")
    manifest = "".join("%s  %s\n" % (r["sha256"], r["fbx"]) for r in rows if r.get("sha256"))
    (out / "MANIFEST.sha256").write_text(manifest, encoding="utf-8")
    passed = sum(r["pass"] for r in rows)
    print("UEFNMCP_EXPORT_PARTS parts=%d pass=%d fail=%d" % (len(rows), passed, len(rows) - passed))
    sys.exit(0 if record["pass"] else 1)


if __name__ == "__main__":
    main()

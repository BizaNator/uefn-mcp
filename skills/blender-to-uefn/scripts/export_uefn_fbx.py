"""Headless Blender -> UEFN static-mesh FBX export with pre-flight checks.

Run:
  blender -b --factory-startup --python export_uefn_fbx.py -- \
      --blend in.blend --out out_dir [--collection NAME] [--mirror-y] \
      [--auto-ucx] [--report report.json] [--strict]

Exports one FBX per top-level asset (mesh named SM_*), bundling its
UCX_<name>_NN collision hulls and <name>_LOD<n> meshes. Writes a JSON
report with every check result. Exit code 1 on any ERROR when --strict.

Nothing here is project-specific. Units: Blender metres with unit scale 1.0
-> FBX cm (1 Blender unit = 100 UE units). Tested on Blender 5.1.2.
"""
import argparse
import json
import re
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--blend", help="source .blend (default: the open file)")
    p.add_argument("--out", required=True, help="output directory")
    p.add_argument("--collection", help="only export assets in this collection")
    p.add_argument("--mirror-y", action="store_true",
                   help="reflect evaluated geometry about the asset pivot along Y")
    p.add_argument("--auto-ucx", action="store_true",
                   help="add a box UCX hull to assets that have none")
    p.add_argument("--max-tris", type=int, default=50000)
    p.add_argument("--report", help="JSON report path (default: <out>/export_report.json)")
    p.add_argument("--strict", action="store_true", help="exit 1 if any ERROR")
    return p.parse_args(argv)


def tri_count(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def evaluated(obj):
    return obj.evaluated_get(bpy.context.evaluated_depsgraph_get())


def world_bounds(objs):
    pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    if not pts:
        return None
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return [list(mn), list(mx)]


def is_convex(obj, tol=1e-4):
    """True when every vertex lies behind every face plane (UCX must be convex)."""
    me = obj.data
    bm = bmesh.new()
    bm.from_mesh(me)
    closed = bool(bm.faces) and all(edge.is_manifold for edge in bm.edges) and bm.calc_volume() > 1e-12
    bm.free()
    if not closed:
        return False
    verts = [v.co for v in me.vertices]
    for poly in me.polygons:
        c, n = poly.center, poly.normal
        for v in verts:
            if (v - c).dot(n) > tol:
                return False
    return True


def add_box_ucx(asset):
    """Create UCX_<asset>_00 as the asset's local bounding box, parented in place."""
    bb = [Vector(c) for c in evaluated(asset).bound_box]
    mn = Vector((min(v.x for v in bb), min(v.y for v in bb), min(v.z for v in bb)))
    mx = Vector((max(v.x for v in bb), max(v.y for v in bb), max(v.z for v in bb)))
    me = bpy.data.meshes.new(f"UCX_{asset.name}_00")
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector(((v.co.x + 0.5) * (mx.x - mn.x) + mn.x,
                       (v.co.y + 0.5) * (mx.y - mn.y) + mn.y,
                       (v.co.z + 0.5) * (mx.z - mn.z) + mn.z))
    bm.to_mesh(me)
    bm.free()
    ucx = bpy.data.objects.new(me.name, me)
    for col in asset.users_collection:
        col.objects.link(ucx)
    ucx.matrix_world = asset.matrix_world.copy()
    return ucx


def check_asset(asset, parts, args):
    out = []

    def add(level, msg):
        out.append({"level": level, "msg": msg})

    if not asset.name.startswith("SM_"):
        add("WARN", "name should start with SM_ (UEFN convention for static meshes)")
    if not re.fullmatch(r"SM_[A-Za-z0-9_]+", asset.name):
        add("ERROR", "expected asset name SM_ followed by letters, digits or underscores")
    for o in [asset] + parts["ucx"] + parts["lod"]:
        s = o.scale
        if abs(s.x - 1) > 1e-4 or abs(s.y - 1) > 1e-4 or abs(s.z - 1) > 1e-4:
            add("WARN", f"{o.name}: unapplied scale {tuple(round(x, 4) for x in s)} (Ctrl+A > Scale)")
        if o.matrix_world.determinant() < 0:
            add("ERROR", f"{o.name}: negative scale (mirrored transform) flips normals in UE")
    asset_mesh = evaluated(asset)
    me = asset_mesh.data
    if not me.uv_layers:
        add("ERROR", "no UV map; UE materials and lightmaps need UV0")
    elif len(me.uv_layers) < 2:
        add("INFO", "one UV map; enable Generate Lightmap UVs in UE or add UV1")
    ngons = sum(1 for p in me.polygons if len(p.vertices) > 4)
    if ngons:
        add("WARN", f"{ngons} n-gons; triangulate before export for stable shading")
    tris = tri_count(asset_mesh)
    if tris > args.max_tris:
        add("WARN", f"{tris} tris > {args.max_tris}; add LODs or decimate")
    if not any(s.material for s in asset_mesh.material_slots):
        add("WARN", "no assigned material; check the receiving mesh slots")
    if me.color_attributes:
        add("INFO", f"vertex colour layers: {[c.name for c in me.color_attributes]} (verify the intended channel in the receiving mesh)")
    if not parts["ucx"]:
        add("WARN", "no UCX_ collision; choose collision settings in the receiving editor")
    for u in parts["ucx"]:
        if not is_convex(evaluated(u)):
            add("ERROR", f"{u.name} is not convex; UE wraps it in a convex hull, so dents and openings disappear (split it into convex pieces)")
    lod_ids = sorted(int(o.name.rsplit("_LOD", 1)[1]) for o in parts["lod"])
    if lod_ids != list(range(1, len(lod_ids) + 1)):
        add("ERROR", f"LOD numbering has gaps: {lod_ids}")
    return out, tris


def collect_assets(args):
    if args.collection and args.collection not in bpy.data.collections:
        sys.exit(f"collection '{args.collection}' not found; have: {[c.name for c in bpy.data.collections]}")
    pool = bpy.data.collections[args.collection].all_objects if args.collection else bpy.context.scene.objects
    meshes = [o for o in pool if o.type == "MESH"]
    base = [o for o in meshes if not o.name.startswith(("UCX_", "UBX_", "USP_", "UCP_")) and o.name.startswith("SM_") and not re.search(r"_LOD\d+$", o.name)]
    # Match the longest complete mesh name, even if its owner is outside the
    # selected collection. Legacy hulls may use descriptive suffixes.
    hulls = {a.name: [] for a in base}
    owners = hulls.keys() | {o.name for o in bpy.context.scene.objects
                             if o.type == "MESH" and o.name.startswith("SM_")
                             and not re.search(r"_LOD\d+$", o.name)}
    for hull in meshes:
        if hull.name.startswith("UCX_"):
            owner = hull.name[4:]
            while owner and owner not in owners:
                owner = owner.rpartition("_")[0]
            if owner in hulls:
                hulls[owner].append(hull)
    assets = {}
    for a in base:
        ucx = hulls[a.name]
        lod = [o for o in meshes if re.fullmatch(re.escape(a.name) + r"_LOD\d+", o.name)]
        assets[a.name] = {"asset": a, "ucx": ucx, "lod": lod}
    return assets


def export_one(name, parts, out_dir, mirror):
    originals = [parts["asset"], *parts["ucx"], *parts["lod"]]
    deps = bpy.context.evaluated_depsgraph_get()
    offset = Matrix.Translation(-originals[0].matrix_world.translation)
    reflection = Matrix.Diagonal((1, -1, 1, 1)) if mirror else Matrix.Identity(4)
    temporary = []
    renamed = []
    path = out_dir / f"{name}.fbx"
    try:
        # Bake evaluated objects in a common pivot frame, including parent transforms.
        # A separate mesh datablock keeps the source scene and its modifiers intact.
        for original in originals:
            evaluated = original.evaluated_get(deps)
            mesh = bpy.data.meshes.new_from_object(
                evaluated, preserve_all_data_layers=True, depsgraph=deps)
            # new_from_object copies mesh data; OBJECT-linked slots live on the
            # evaluated object. Resolve those overrides on the private export mesh.
            for index, slot in enumerate(evaluated.material_slots):
                if slot.link == "OBJECT":
                    mesh.materials[index] = slot.material
            transform = reflection @ offset @ evaluated.matrix_world
            mesh.transform(transform)
            if transform.to_3x3().determinant() < 0:
                # BMesh reverses loops together with their UV and colour data.
                bm = bmesh.new()
                bm.from_mesh(mesh)
                bmesh.ops.reverse_faces(bm, faces=list(bm.faces))
                bm.to_mesh(mesh)
                bm.free()
            original_name = original.name
            original.name = "__export_source"
            renamed.append((original, original_name))
            copy = bpy.data.objects.new(original_name, mesh)
            temporary.append(copy)
            bpy.context.scene.collection.objects.link(copy)
        bpy.ops.object.select_all(action="DESELECT")
        for copy in temporary:
            copy.select_set(True)
        bpy.context.view_layer.objects.active = temporary[0]
        bpy.ops.export_scene.fbx(
            filepath=str(path),
            use_selection=True,
            object_types={"MESH"},
            apply_unit_scale=True,
            apply_scale_options="FBX_SCALE_ALL",
            global_scale=1.0,
            axis_forward="-Y",
            axis_up="Z",
            bake_space_transform=False,
            use_mesh_modifiers=False,
            mesh_smooth_type="FACE",
            use_tspace=True,
            colors_type="LINEAR",
            prioritize_active_color=True,
            use_custom_props=False,
            add_leaf_bones=False,
            bake_anim=False,
            path_mode="AUTO",
            embed_textures=False,
        )
    finally:
        for copy in temporary:
            mesh = copy.data
            bpy.data.objects.remove(copy, do_unlink=True)
            bpy.data.meshes.remove(mesh)
        for original, original_name in renamed:
            original.name = original_name
    return path


def main():
    args = parse_args()
    if args.blend:
        bpy.ops.wm.open_mainfile(filepath=args.blend)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    assets = collect_assets(args)
    report = {"blender": bpy.app.version_string, "mirror_y": args.mirror_y, "assets": []}
    if not assets:
        raise ValueError("No SM_ assets found in the selected scope")
    if abs(bpy.context.scene.unit_settings.scale_length - 1.0) > 1e-6:
        raise ValueError("Static export expects one Blender unit per metre (scale_length=1)")
    errors = 0
    for name, parts in sorted(assets.items()):
        if args.auto_ucx and not parts["ucx"]:
            parts["ucx"] = [add_box_ucx(parts["asset"])]
        checks, tris = check_asset(parts["asset"], parts, args)
        errors += sum(1 for c in checks if c["level"] == "ERROR")
        entry = {
            "name": name,
            "tris": tris,
            "ucx": [o.name for o in parts["ucx"]],
            "lods": sorted(o.name for o in parts["lod"]),
            "bounds_m": world_bounds([evaluated(parts["asset"])]),
            "checks": checks,
        }
        if not any(c["level"] == "ERROR" for c in checks) or not args.strict:
            entry["fbx"] = str(export_one(name, parts, out_dir, args.mirror_y))
        report["assets"].append(entry)
    report["errors"] = errors
    rp = Path(args.report) if args.report else out_dir / "export_report.json"
    rp.write_text(json.dumps(report, indent=2))
    print(f"EXPORT_REPORT {rp} assets={len(report['assets'])} errors={errors}")
    if args.strict and errors:
        sys.exit(1)


if __name__ == "__main__":
    main()

"""Build a tiny test .blend to try the pipeline end to end.

  blender -b --factory-startup --python make_test_scene.py -- out.blend

Creates SM_TestCrate (1 m cube at x=3, UVs, one material, a vertex colour
layer, front face tagged +Y), its convex UCX_SM_TestCrate_00, an SM_TestCrate_LOD1,
and SM_BadName.01 (no UV) so the checks have something to flag.
"""
import sys

import bmesh
import bpy


def cube(name, size, loc, uv=True):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=size)
    if uv:
        bm.loops.layers.uv.new("UVMap")
    bm.to_mesh(me)
    bm.free()
    if uv:
        # Simple per-face 0..1 UVs.
        for poly in me.polygons:
            for i, li in enumerate(poly.loop_indices):
                me.uv_layers[0].data[li].uv = [(0, 0), (1, 0), (1, 1), (0, 1)][i % 4]
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = loc
    return ob


def main():
    out = sys.argv[sys.argv.index("--") + 1]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    crate = cube("SM_TestCrate", 1.0, (3, 0, 0.5))
    mat = bpy.data.materials.new("M_TestCrate")
    crate.data.materials.append(mat)
    col = crate.data.color_attributes.new("Col", "BYTE_COLOR", "CORNER")
    for d in col.data:
        d.color = (1, 1, 1, 1)
    # Paint the +Y face red so a Y mirror is visible after import.
    for poly in crate.data.polygons:
        if poly.normal.y > 0.9:
            for li in poly.loop_indices:
                col.data[li].color = (1, 0, 0, 1)
    ucx = cube("UCX_SM_TestCrate_00", 1.02, (3, 0, 0.5), uv=False)
    lod = cube("SM_TestCrate_LOD1", 1.0, (3, 0, 0.5))
    lod.data.materials.append(mat)
    cube("SM_BadName.01", 0.5, (-2, 0, 0.25), uv=False)
    bpy.ops.wm.save_as_mainfile(filepath=out)
    print("SAVED", out)


if __name__ == "__main__":
    main()

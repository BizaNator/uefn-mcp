"""Measure corner attribute discontinuities on a tetrahedron in a disposable Blender run.

blender -b --factory-startup --python-exit-code 1 --python examples/measure_facet_corners.py
Writes only temporary FBXs. Does not accept or open production files.
"""

import json
from pathlib import Path
from tempfile import TemporaryDirectory

import bpy


# Each orientation faces out. The UV basis is assigned in this exact corner order.
POINTS = [(1, 1, 1), (1, -1, -1), (-1, 1, -1), (-1, -1, 1)]
TRIANGLES = [(0, 1, 2), (0, 3, 1), (0, 2, 3), (1, 3, 2)]
BASIS = [(1, 0), (0, 1), (0, 0)]


def triangle_fixture(smooth, barycentric):
    mesh = bpy.data.meshes.new("Tetrahedron")
    mesh.from_pydata(POINTS, [], TRIANGLES)
    mesh.update()
    for poly in mesh.polygons:
        poly.use_smooth = smooth
    if barycentric:
        uv_layer = mesh.uv_layers.new(name="BaryBasis")
        for polygon in mesh.polygons:
            for index, uv in zip(polygon.loop_indices, BASIS, strict=True):
                uv_layer.uv[index].vector = uv
    obj = bpy.data.objects.new("Tetrahedron", mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def measure(mesh, barycentric):
    keys = set()
    normals = mesh.corner_normals
    uv_layer = mesh.uv_layers.get("BaryBasis")
    if barycentric and uv_layer is None:
        raise ValueError("Missing barycentric UV layer")
    for poly in mesh.polygons:
        if len(poly.loop_indices) != 3:
            raise ValueError("Expected a triangulated fixture")
        triangle_uvs = []
        for index in poly.loop_indices:
            vertex = mesh.loops[index].vertex_index
            normal = tuple(round(x, 5) for x in normals[index].vector)
            uv = tuple(uv_layer.uv[index].vector) if barycentric else ()
            keys.add((vertex, normal, uv))
            triangle_uvs.append(uv)
        if barycentric and sorted(triangle_uvs) != sorted(BASIS):
            raise ValueError("The triangle lost its barycentric basis")
    return dict(positions=len(mesh.vertices), triangles=len(mesh.polygons),
                corners=len(mesh.loops), distinct_corner_keys=len(keys))


def round_trip(folder, name, smooth, barycentric):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    obj = triangle_fixture(smooth, barycentric)
    source = measure(obj.data, barycentric)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    path = str(folder / f"{name}.fbx")
    bpy.ops.export_scene.fbx(filepath=path, use_selection=True, object_types={'MESH'},
                             mesh_smooth_type='FACE', bake_anim=False)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=path, use_custom_normals=True)
    meshes = [obj.data for obj in bpy.context.scene.objects if obj.type == 'MESH']
    if len(meshes) != 1:
        raise ValueError(f"Expected one mesh; imported {len(meshes)}")
    result = measure(meshes[0], barycentric)
    if result != source:
        raise ValueError(f"{name}: source {source}, FBX read-back {result}")
    return result


def main():
    if not bpy.app.background or bpy.data.filepath:
        raise RuntimeError("Run in a fresh background process with --factory-startup")
    runs = {}
    with TemporaryDirectory() as output:
        for name, smooth, barycentric in [
            ("smooth", True, False), ("flat", False, False), ("smooth_bary", True, True)
        ]:
            runs[name] = round_trip(Path(output), name, smooth, barycentric)
    print("FACET_FIXTURE " + json.dumps({"blender": bpy.app.version_string, "fbx_readback": runs}))


if __name__ == "__main__":
    main()

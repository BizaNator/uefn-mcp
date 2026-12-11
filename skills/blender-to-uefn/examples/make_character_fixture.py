"""Make a small stand-in with two skinned meshes, one face shape and a head action."""
import argparse
from pathlib import Path
import sys

import bpy


def build(output):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.object.armature_add()
    rig = bpy.context.object
    rig.name = "root"
    rig.data.bones[0].name = "pelvis"
    bpy.ops.object.mode_set(mode="EDIT")
    head = rig.data.edit_bones.new("head")
    head.head = (0, 0, 1)
    head.tail = (0, 0, 2)
    head.parent = rig.data.edit_bones["pelvis"]
    bpy.ops.object.mode_set(mode="OBJECT")

    for name, x in [("Body", 0), ("Shirt", 1)]:
        bpy.ops.mesh.primitive_cube_add(size=1, location=(x, 0, 1))
        mesh = bpy.context.object
        mesh.name = name
        mesh.parent = rig
        modifier = mesh.modifiers.new("Skin", "ARMATURE")
        modifier.object = rig
        group = mesh.vertex_groups.new(name="pelvis")
        group.add(list(range(len(mesh.data.vertices))), 1, "REPLACE")
        mesh.data.materials.append(bpy.data.materials.new("Surface" + name))
        mesh.shape_key_add(name="Basis")
        jaw = mesh.shape_key_add(name="jawOpen")
        jaw.data[0].co.z -= 0.1

    head = rig.pose.bones["head"]
    head.rotation_mode = "XYZ"
    for frame, angle in [(1, 0), (5, 0.25)]:
        head.rotation_euler.x = angle
        head.keyframe_insert(data_path="rotation_euler", frame=frame)
    rig.animation_data.action.name = "Nod"
    output.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(output.resolve()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    build(args.output)

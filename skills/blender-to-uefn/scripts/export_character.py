"""Export one bound character mesh set or the active action of one armature."""
import argparse
import sys
from pathlib import Path

import bpy


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--blend', type=Path, required=True)
    parser.add_argument('--rig', required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--parts', nargs='+', metavar='MESH')
    group.add_argument('--action', help='Must be the action bound to this armature')
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])
    if args.out.exists() or args.out.suffix.lower() != '.fbx':
        parser.error('Choose a new .fbx output path')
    bpy.ops.wm.open_mainfile(filepath=str(args.blend.resolve()))
    rig = bpy.context.scene.objects.get(args.rig)
    if not rig or rig.type != 'ARMATURE':
        parser.error('Named armature absent from scene')
    selected = [rig]
    options = {}
    if args.action:
        anim = rig.animation_data
        if not anim or not anim.action or anim.action.name != args.action:
            parser.error('Bind the intended action and slot to the rig in the source file')
        anim.use_nla = False
        start, end = anim.action.frame_range
        if start != int(start) or end != int(end):
            parser.error('Set an integral source frame range for this sampled export')
        bpy.context.scene.frame_start = int(start)
        bpy.context.scene.frame_end = int(end)
        bpy.context.scene.frame_set(int(start))
        options.update(bake_anim_use_all_actions=False, bake_anim_use_nla_strips=False,
                       bake_anim_use_all_bones=True, bake_anim_step=1, bake_anim_simplify_factor=0)
    else:
        for name in args.parts:
            mesh = bpy.context.scene.objects.get(name)
            if not mesh or mesh.type != 'MESH' or mesh.find_armature() != rig:
                parser.error(f'{name} is missing or bound to another rig')
            if any(m.type != 'ARMATURE' and m.show_viewport for m in mesh.modifiers):
                parser.error(f'{name} has additional modifiers. Prepare a topology-stable export copy.')
            selected.append(mesh)
        rig.data.pose_position = 'REST'
    bpy.ops.object.select_all(action='DESELECT')
    for obj in selected:
        obj.select_set(True)
    if set(bpy.context.selected_objects) != set(selected):
        parser.error('The requested objects must be visible/selectable in the active view layer')
    bpy.context.view_layer.objects.active = rig
    args.out.parent.mkdir(parents=True, exist_ok=True)
    result = bpy.ops.export_scene.fbx(
        filepath=str(args.out.resolve()), use_selection=True, object_types={'ARMATURE','MESH'},
        axis_forward='-Y', axis_up='Z', global_scale=1, apply_unit_scale=True,
        apply_scale_options='FBX_SCALE_ALL', bake_space_transform=False,
        armature_nodetype='NULL', primary_bone_axis='Y', secondary_bone_axis='X',
        add_leaf_bones=False, use_armature_deform_only=False, use_mesh_modifiers=False,
        colors_type='LINEAR', prioritize_active_color=True, mesh_smooth_type='FACE',
        bake_anim=bool(args.action), embed_textures=False, **options)
    if 'FINISHED' not in result or not args.out.is_file():
        raise RuntimeError('FBX export did not complete')
    print('CHARACTER_EXPORT', args.out.name, 'action' if args.action else 'mesh')


if __name__ == '__main__':
    main()

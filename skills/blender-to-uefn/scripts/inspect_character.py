"""Inspect one skeletal FBX in a fresh Blender scene. Positions are Blender world cm."""
import csv
import argparse
import hashlib
import json
import sys
from pathlib import Path

import bpy


def inspect(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=str(path), automatic_bone_orientation=False,
                             ignore_leaf_bones=False, use_anim=False)
    rigs = [o for o in bpy.context.scene.objects if o.type == 'ARMATURE']
    if len(rigs) != 1:
        raise ValueError(f"Expected one armature, found {len(rigs)}")
    rig = rigs[0]
    rig.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    bones = []
    for bone in rig.data.bones:
        pos = rig.matrix_world @ bone.head_local
        bones.append(dict(name=bone.name, parent=bone.parent.name if bone.parent else None,
                          head_cm=[round(v * 100, 4) for v in pos]))
    parts = []
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH' or not obj.data.vertices:
            continue
        # Basis mesh at rest, without animated shape keys, with object transform.
        z = [(obj.matrix_world @ v.co).z * 100 for v in obj.data.vertices]
        keys = obj.data.shape_keys
        parts.append(dict(mesh=obj.name, min_z_cm=min(z), max_z_cm=max(z),
                          skinned=obj.find_armature() == rig,
                          shapes=[k.name for k in keys.key_blocks[1:]] if keys else [],
                          slots=[s.name for s in obj.material_slots],
                          uv_maps=[u.name for u in obj.data.uv_layers]))
    return dict(blender=bpy.app.version_string, source_sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                armature_object=rig.name, bones=bones, parts=parts)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument('fbx', type=Path)
    p.add_argument('--json', type=Path, required=True)
    p.add_argument('--face-map', type=Path, help='CSV with source_curve and target_morph columns')
    p.add_argument('--face-mesh', help='Exact mesh to check against the mapping')
    args = p.parse_args(sys.argv[sys.argv.index('--') + 1:])
    result = inspect(args.fbx)
    if bool(args.face_map) != bool(args.face_mesh):
        p.error('--face-map and --face-mesh must be supplied together')
    missing = []
    if args.face_map:
        part = next((m for m in result['parts'] if m['mesh'] == args.face_mesh), None)
        if part is None:
            p.error('Named face mesh absent')
        with args.face_map.open(encoding='utf-8', newline='') as stream:
            mapping = list(csv.DictReader(stream))
        curves = [row['source_curve'] for row in mapping]
        if not curves or len(curves) != len(set(curves)) or any(not c for c in curves):
            p.error('Expected unique, nonempty source curves')
        missing = [row['source_curve'] for row in mapping if row['target_morph'] not in part['shapes']]
        result['face_check'] = dict(mesh=args.face_mesh, mapped=len(curves), missing_curves=missing)
    args.json.write_text(json.dumps(result, indent=2)+'\n', encoding='utf-8')
    print('CHARACTER_REPORT', len(result['bones']), 'bones,', len(result['parts']), 'meshes')
    if missing:
        raise SystemExit(1)

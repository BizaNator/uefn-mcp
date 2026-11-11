# FBX round-trip settings for animation (Blender to UE / UEFN)

These are the exact settings one pipeline used. They gave a 0.0005 cm / 0.003 deg round trip on a Fortnite-compatible
mannequin skeleton (Blender 5.x, UE 5.8 authoring project). Treat them as a known-good starting point and keep your own
round-trip gate. Asset paths are **examples**.

## 1. Export the target skeleton and base pose from Unreal (editor Python)

`unreal.AssetExportTask` with an `unreal.FbxExportOption`:

| option | value | why |
|---|---|---|
| `fbx_export_compatibility` | `FbxExportCompatibility.FBX_2020` | |
| `export_preview_mesh` | `False` | preview mesh export crashed in CPU skinning under a null-RHI editor |
| `bake_material_inputs` | `FbxMaterialBakeMode.DISABLED` | same crash class |
| `map_skeletal_motion_to_root` | `False` | keep root motion where it is |

`Skeleton.preview_skeletal_mesh` was not exposed to Python, so export from an AnimSequence on the skeleton.

## 2. Import that FBX into Blender

`bpy.ops.import_scene.fbx(use_anim=True, automatic_bone_orientation=False, ignore_leaf_bones=False, use_custom_props=False)`

Then set the scene rate again (`scene.render.fps = <fps>`, `scene.render.fps_base = 1.0`), because the import resets it.
The armature object must be named `root`.

## 3. Export the clip from Blender

Select only the armature, set `frame_start = 0`, `frame_end = <n>` and the fps again, then call:

```
bpy.ops.export_scene.fbx(
    use_selection=True, object_types={'ARMATURE'},
    use_armature_deform_only=False, add_leaf_bones=False,
    primary_bone_axis='Y', secondary_bone_axis='X', armature_nodetype='NULL',
    apply_unit_scale=True, apply_scale_options='FBX_SCALE_NONE', global_scale=1.0,
    axis_forward='-Z', axis_up='Y', bake_space_transform=False, use_space_transform=True,
    bake_anim=True, bake_anim_use_all_bones=True, bake_anim_use_nla_strips=False,
    bake_anim_use_all_actions=False, bake_anim_force_startend_keying=True,
    bake_anim_step=1.0, bake_anim_simplify_factor=0.0, use_custom_props=False)
```

Key every bone on every frame before export (including IK helper bones such as `ik_hand_r` / `ik_hand_l` /
`ik_hand_gun`, copied from the hands, if your skeleton has them).

## 4. Import the clip into Unreal (editor Python)

`unreal.FbxImportUI`:

| property | value |
|---|---|
| `automated_import_should_detect_type` | `False` |
| `mesh_type_to_import` | `FBXImportType.FBXIT_ANIMATION` |
| `import_mesh` / `import_materials` / `import_textures` | `False` |
| `import_animations` | `True` |
| `skeleton` | the loaded target Skeleton asset |

`anim_sequence_import_data`:

| property | value |
|---|---|
| `animation_length` | `FBXAnimationLengthImportType.FBXALIT_EXPORTED_TIME` |
| `use_default_sample_rate` | `False` |
| `import_bone_tracks` | `True` |
| `remove_redundant_keys` | `False` |
| `do_not_import_curve_with_zero` | `True` |

`unreal.AssetImportTask`: `automated=True`, `replace_existing=True`, `save=False`. After import:
`set_editor_property('enable_root_motion', <bool>)`, `set_editor_property('force_root_lock', <bool>)`, then set the bone
compression to `/Engine/Animation/DefaultAnimBoneCompressionSettings` (and curve compression to
`/Engine/Animation/DefaultAnimCurveCompressionSettings` if it is missing or ACL) through a path that fires a
property-change notification, then save that asset only.

## 5. Round-trip gate

Import the control clip (the base pose re-keyed and re-exported) to a temporary folder with `save=False`. Sample both clips
with `unreal.AnimationLibrary.get_bone_pose_for_time(anim, bone, t, False)` at several times for a bone set that covers
root, pelvis, spine, neck, head, both arms, a finger, both legs and the weapon bone. Compare translation (cm) and quaternion
angle (deg), and the play length. Pass: length exact (within 1e-3 s), worst error < 0.01 cm and < 0.01 deg.

## Axis notes

- These settings export into Unreal's own skeleton convention, so no extra rotation was applied on import (verify for a
  skeleton authored outside Unreal).
- UEFN shows Left-Up-Forward axes in the editor. Epic documents that this is a display/presentation change: it does not
  rotate migrated native packages. FBX Up/Forward on import is a separate import setting. Record which one you used.
- Verse transforms are LUF. Use the conversion APIs between Unreal and Verse types; do not copy Euler components by hand.

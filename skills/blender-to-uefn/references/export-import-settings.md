# Export and import settings, in detail

Everything here was observed in a working production pipeline. Values marked (verify) are that
pipeline's choice, or behaviour not yet confirmed as general. Paths are placeholders.

## Units and axes: two consistent routes

| Route | Blender authoring | FBX `global_scale` | Notes |
|---|---|---|---|
| (a) metres | Blender default (1 unit = 1 m) | 1.0 | UE reads it as 100 cm per Blender unit (verify on your Blender/UE versions) |
| (b) centimetres | 1 unit = 1 cm (a 200-unit door) | 0.01 | Source-proven: "authored 1 unit = 1 cm; FBX/UE read Blender units as metres" |

Do not mix routes inside one kit. The bounds gate (SKILL.md section 9) catches a wrong route at once.

Axes: UE is left-handed, +X forward, +Y right, +Z up. Blender is right-handed with Z up, and its
front view looks at the -Y face. The Blender FBX exporter defaults (`axis_forward='-Z',
axis_up='Y'`) plus the Unreal importer's `convert_scene=True` produce the correct up axis. Facing is
then fixed by rotating the mesh DATA before export:

```python
from mathutils import Matrix
import math
mesh.transform(Matrix.Rotation(math.radians(90.0), 4, 'Z'))   # authored front -Y -> UE +X
```

Rotate the mesh data, not the object, so the exported object transform stays identity. Rotate a COPY
after saving the review `.blend`/OBJ, so the authored file keeps the convenient front-view
orientation.

OBJ side-exports (`bpy.ops.wm.obj_export(..., forward_axis='NEGATIVE_Z', up_axis='Y',
export_triangulated_mesh=True, apply_modifiers=True)`) map to UE as X=z, Y=-x, Z=y. A forward check
can compare the imported bounds against the OBJ bounds through that mapping.

Rotations stored as data (prefab/recipe JSON) need a pinned sign convention, because RH -> LH flips
signs. One pipeline stored RH Forward/Left/Up degrees and converted with yaw = -RZ, pitch = -RY. It
refused any recipe with roll, because the roll sign was never pinned. Prove a convention with a fixture
(e.g. doors must swing outward) before baking.

## FBX export flags (static)

```python
bpy.ops.export_scene.fbx(
    filepath=fbx, use_selection=False,
    mesh_smooth_type='FACE',      # face smoothing (hard-surface / faceted)
    add_leaf_bones=False,
    axis_forward='-Z', axis_up='Y',
    bake_space_transform=False,
    global_scale=0.01)            # route (b) only
```

Material slots: the FBX material NAME becomes the UE slot name. A single-slot palette mesh:

```python
for p in mesh.polygons: p.material_index = 0
mesh.materials.clear()                  # clear() resets indices: assign AFTER rebuilding
mesh.materials.append(bpy.data.materials.get(SLOT) or bpy.data.materials.new(SLOT))
```

Collision boxes travel in the same FBX as separate objects named `UCX_<MeshName>_NN`, each a closed
convex box. Apply the same Forward rotation to them as to the render mesh. An oriented box can be built
from a unit cube: centre + axis vectors x half-sizes.

## Unreal import (Python)

```python
ui = unreal.FbxImportUI()
for k, v in {'import_mesh': True, 'import_as_skeletal': False, 'import_materials': False,
             'import_textures': False, 'import_animations': False,
             'mesh_type_to_import': unreal.FBXImportType.FBXIT_STATIC_MESH}.items():
    ui.set_editor_property(k, v)
d = ui.get_editor_property('static_mesh_import_data')
for k, v in {'combine_meshes': True, 'generate_lightmap_u_vs': False,
             'auto_generate_collision': False,
             'normal_import_method': unreal.FBXNormalImportMethod.FBXNIM_IMPORT_NORMALS,
             'convert_scene': True}.items():
    d.set_editor_property(k, v)
t = unreal.AssetImportTask()
for k, v in {'filename': fbx, 'destination_path': folder, 'destination_name': name,
             'automated': True, 'replace_existing': True, 'save': False, 'options': ui}.items():
    t.set_editor_property(k, v)
unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([t])
```

`generate_lightmap_u_vs=False` was that pipeline's choice for its lighting setup (verify for yours).
`auto_generate_collision=False` makes collision explicit: either from the authored UCX or added
afterwards:

```python
sms = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem) or unreal.EditorStaticMeshLibrary
sms.remove_collisions(sm)
sms.add_simple_collisions(sm, unreal.ScriptCollisionShapeType.BOX)
bs = sm.get_editor_property('body_setup')
bs.set_editor_property('collision_trace_flag', unreal.CollisionTraceFlag.CTF_USE_SIMPLE_AS_COMPLEX)
di = bs.get_editor_property('default_instance')
di.set_editor_property('collision_profile_name', 'BlockAll')     # or 'OverlapAll' for held items
bs.set_editor_property('default_instance', di)
```

Nanite and save:

```python
ns = sm.get_editor_property('nanite_settings'); ns.set_editor_property('enabled', False)
sm.set_editor_property('nanite_settings', ns)
unreal.EditorAssetLibrary.save_asset(path, only_if_is_dirty=False)
```

A profile applied by role must be re-applied on every import, and on every copy into another project.
In one pipeline the OverlapAll line was added after most meshes were already imported, nothing
re-applied it, and held items pushed the player and the camera in a playtest. Add an audit that lists
every mesh under the folder whose profile is wrong and exits non-zero. Run it after each import and
before each migrate.

## Kit-specific rules that generalise

- Snap pivots to the build grid and rotate only in 90 deg steps when pieces must join (grid:
  `get_skill('uefn-building')`). Size curved pieces by their EDGES on grid radii, not their centreline,
  or exits land on half tiles.
- Gate joinable ends in the build (the end profile matches to ~0.05 cm).
- Oriented collision boxes on curved/sloped pieces: use enough segments for a twisting surface, and
  gate the deck top within a few cm of its box top.
- Turn off what you don't use (distance field, Nanite, extra LODs) per class, and record it.

# Workflow details

All editor steps run through the python relay (`run_editor_python`) in the open project. Configure `sg_bake.py` once
per session (`configure_from_file`), then call its functions from the same namespace.

## sg_bake.py reference
| Call | Returns / effect |
|---|---|
| `extract(name)` | Manifest of the placed top-level SG entity `name` (object name, with uid suffix): prefab class, root transform, project Verse components, optional body colour, and per mesh piece its entity, group, part, mesh, transform, per-slot MIs, instance MIs and flags (Visible, HiddenInGame, Collidable, CastShadow). Written to `out_dir/<name>.json` when set. |
| `resolve_materials(piece, body_mi=None)` | `(slots, mats)` per slot index; raises on any slot it cannot place. |
| `build(manifest, part, label, folder, body_mi=None, exclude_meshes=())` | One actor with a HISM per (mesh, materials, collision, shadow) for the visible pieces of `part`. |
| `convert_static(name, label, folder)` | `extract` + `build` + `remove_placed`. Refuses entities with project Verse components. |
| `body_mi_for(colour, variant)` | Reuses or creates a child MI of `body_colour.mi_parent` with only the tint parameter set. |
| `place_door(manifest, bp, wall_mesh, leaf_mesh, label, folder)` | Creative Prop door at the wall piece with the SG materials; `leaf_error_cm` checks the BP DoorOffset. |
| `convert_house(name, label_prefix, folder, pad_actor=None, margin=300)` | Shell HISM (door pieces excluded) + door + interior volume + optional pad, then removes the SG building. Returns origin, kind and volume for the device step. |
| `wire_interior_device(device_path, volume_path, pad_actor, label, folder)` | Sets Volume and SpawnPads on a placed `building_interior_device`. |
| `zone_boxes()` / `zone_of(x, y, boxes)` | Loader mutator zones of the placed zone controller; first zone in `zone_order` holding the point, else `zone_fallback`. |
| `place_spawner(class_path, xf, props)` | DeviceToolset `PlaceDevice`, `SetDeviceProperty` per prop, `GetDeviceProperties` read-back. |
| `add_marker(device, manifest, label)` / `hide_device_in_game(dev)` | Editor-only marker actor attached to the device / device Visible in Creation Only, mesh hidden in game. |
| `convert_to_spawner(name, label, folder, boxes=None, zone=None, despawn_with_zone=True)` | Placed prefab -> `sg_zone_spawner` + marker; removes the SG. Receipt row. |
| `convert_to_subclass_spawner(name, spawner_class, label, folder, copy_fields, extra_props, marker_entity, also_remove, boxes)` | Same for a spawner subclass; copies component fields onto device properties. |
| `remove_placed(name)` | Destroys the placed entity by object handle and checks it is gone. |

Keep the receipts (return values) with the batch: they are the record of what was placed and removed.

## Gate before removal
- Instance transforms equal the manifest (0 missing, 0 extra), per HISM.
- Visual comparison: lift the baked copy beside the SG one, front and rear, at 1920 px; save the shots with the batch.
- Markers only show in the live viewport (`take_screenshot` renders the game view).

## Interior prefab (buildings)
Generated from the unchanged master; never edited by hand afterwards.
1. `EditorAssetLibrary.duplicate_asset(master, <master>_Interior)`, then
   `AssetEditorSubsystem.open_editor_for_assets` (call it twice to bring the prefab editor forward).
2. In the prefab editor outliner, filter on each shell and yard group name; click the first row, Shift+End, Delete;
   Ctrl+S.
3. Script routes do not work: `destroy_entity` in the prefab preview world is not committed on save,
   `duplicate_entity` on prefab children makes empty copies, EDIT COPY copies nothing.
4. Gate: stamp master and interior in a scratch level; the interior's component count equals the master's non-shell
   groups.

## Exterior door
HISM cannot open, so each front door becomes a Creative Prop door: a Blueprint child of `GrayBox_Door_C` (duplicate an
existing grey-box door prop), CDO `StaticMesh` = wall-with-opening mesh, `DoorMesh` = leaf, `DoorOffset` = leaf
position in wall-local space, `bAllowCustomMaterial` set so the per-instance materials from the manifest apply.
Cladding and storm screens stay in the HISM shell.

## Loose level entities (no prefab)
Make a prefab first so the spawner has something to spawn:
```python
pf = unreal.AssetToolsHelpers.get_asset_tools().create_asset(
    'PF_MyThing', '/MyIsland/Prefabs', unreal.EntityPrefab, unreal.EntityPrefabFactory())
ss = unreal.get_editor_subsystem(unreal.SceneGraphScriptSubsystem)
assert ss.can_create_prefab_from_entities([handle])
inst = ss.create_prefab_from_entities([handle], pf)
```
It works on loose level entities and keeps component settings; read transforms back before removing the originals.
Save the new prefab, compile so it appears in the Assets digest, add its folder's module line to
`Content/permissions.verse`, then add the spawn kind.

## Replacing a stale nested editable object
After changing a nested editable's class defaults, an existing placed device can keep the old serialized object and
report "Uninitialized array entry" in AssetCheck. Replace it with a fresh object and point the property at it:
```python
fresh = unreal.new_object(cls, outer=verse_obj)   # verse_obj = the device's Verse object
unreal.DeviceToolset.get_default_object().call_method(
    'SetDeviceProperty', (device, '<propertyName>', json.dumps({'refPath': fresh.get_path_name()})))
device.modify()
```
Then save that device package only.

## Saving
`compile_project` and `save_editor` save every dirty package, including other people's open edits. Save only the
packages you changed:
```python
unreal.EditorLoadingAndSavingUtils.save_packages([actor.get_package() for actor in mine], True)
```

## Memory calculation run
1. Note the editor log size (`--after` for the parser) and that no session is running.
2. Project > Launch Memory Calculation. When "Private version has been created!" appears (it can be on another
   monitor, even at negative coordinates), focus it, untick Show In Creator Portal, press Done.
3. Wait for `MemorySamplerStateChanged: EMemorySamplerState::Ready` after the summary; then parse.
4. A stuck attempt: `diagnose_memory_calculation.py` and the hosted `uefn-performance-audit` procedure.

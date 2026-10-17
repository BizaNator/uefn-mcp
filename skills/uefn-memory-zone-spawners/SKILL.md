---
name: uefn-memory-zone-spawners
description: "Cut a UEFN island's memory calculation (publish gate, PC limit 100,000) by removing placed data that charges the project _Verse and Verse Assets packages, while keeping the content in game through zone-driven runtime spawns. Audits which placed actors charge Assets, bakes static Scene Graph to HISM, converts Verse/interactive Scene Graph to zone spawners with editor-only markers, splits buildings into HISM shell + door prop + volume-spawned interior, fixes asset-instantiating @editables, and parses the memcalc summary."
---

# UEFN memory: zone spawners, HISM bake, Assets charge audit

**When to use:** the memory calculation fails or is close to the limit and the Top Resources table is led by the
project's `Assets` and `_Verse` Verse packages; or before placing many Scene Graph (SG) prefabs in a large map.
Run the island's stuck-calculation and evidence flow from `get_skill('uefn-performance-audit')` alongside this.

Everything project-specific is a parameter (project mount, map package, output folder, Verse class paths, zone names).
CityOfBrains is the worked example only: [references/CITYOFBRAINS_EXAMPLE.md](references/CITYOFBRAINS_EXAMPLE.md).

## Measured rules (CityOfBrains, 2026-10-17)
- Memcalc = Project > Launch Memory Calculation: a private upload, a server cook, then
  "Memory Calculation Results Summary" in the editor log plus CSVs in
  `%LOCALAPPDATA%/UnrealEditorFortnite/Saved/MemoryTestResults`.
- City before: 239,868 (Assets 111,356, _Verse 75,529). After converting every placed SG entity with project Verse
  components to zone spawners: 179,088 (Assets 76,451 with 2 actor refs, _Verse 41,472 with 691 actor refs).
  After removing the last 2 Assets refs: <pending>.
- The Verse `Assets` package is charged by PLACED data, not by Verse code. The asset registry showed `/<Mount>/_Verse`
  has zero package dependencies on `/<Mount>/_Verse/Assets`; the only map packages referencing Assets were 2 device
  actor files. Verse code that constructs `PF_X{}`, `MI_X{}` or `UW_X{}` does not charge it by itself.
- What charges Assets: any placed actor or placed SG entity whose saved data references an object in the Verse Assets
  package:
  - placed SG kit pieces (mesh and material components);
  - a device @editable filled with a project asset;
  - an @editable, or a nested editable object, whose DEFAULT is constructed in Verse
    (`@editable var InspectUI : UW_Inspect = UW_Inspect{}`, or a nested set whose field defaults to
    `array{MI_A{}, MI_B{}}`). The default is instanced onto the placed device and serialized.
  - An unset optional (`?texture = false`) saves nothing and is free.
- Placed Verse devices are free in an empty level. On a big map `_Verse` stays charged by many placed devices and
  tagged actors; why is still open, do not overclaim. Tagged actors on data layers that start Unloaded are free.
- Placed SG cannot go on data layers (it all lives in the always-loaded LevelEntity). Spawned SG is not charged.

## Scripts
| Script | Where | Does |
|---|---|---|
| `scripts/memcalc_charge_audit.py` | editor (relay) | Which map actor packages reference `/<Mount>/_Verse/Assets` and `/<Mount>/_Verse`; actor label/class; the saved asset-instance subobjects on each Assets referencer with property paths; whether `_Verse` depends on Assets. JSON. Read-only. |
| `scripts/sg_bake.py` | editor (relay) | `extract` manifest, `build` HISM, `convert_static`, `convert_house`, `zone_boxes`/`zone_of`, `add_marker`, `convert_to_spawner`, `convert_to_subclass_spawner`, `remove_placed`, `hide_device_in_game`. Removes placed SG in the convert_* calls. |
| `scripts/parse_memcalc_summary.py LOG [--after OFFSET]` | any Python 3.10+ | Latest summary block -> JSON (result, usage / limit, location, top resources, breakdown, CSV paths). |

Relay pattern (nothing runs on exec; keep a namespace):
```python
ns = {}
exec(open(r'<skill>/scripts/sg_bake.py').read(), ns)
ns['configure_from_file'](r'<my>/sg_bake_config.json')   # from templates/sg_bake_config.template.json
```
Tests (no editor): `python -m unittest discover -s scripts -p "test_*.py"`.

## Workflow
1. **Audit.** Record the log size, run the memcalc, then `parse_memcalc_summary.py LOG --after <size>`. In the editor
   run `memcalc_charge_audit.run('/<Mount>', '/<Mount>/<Map>', out_path=...)`. `targets.assets.rows` lists every
   placed actor that charges Assets and the asset instances it saved.
2. **Placed SG.**
   - Static SG (no project Verse components, no interaction): `extract` -> `build` -> gate -> `convert_static`.
     One HISM per (mesh, materials, collision, shadow) with the exact per-slot MIs the entity renders.
   - Interactive or Verse SG: `B = zone_boxes()` then `convert_to_spawner(name, label, folder, boxes=B)`.
     - It places a `sg_zone_spawner` at the prefab root (DeviceToolset `PlaceDevice`), sets `kind` and `zone` (most
       specific loader zone, else `Always`), and reads both back.
     - It sets the device to Visible in Creation Only and hides `StaticMeshComponent0` in game.
     - It adds `<label>_Marker`: an editor-only actor attached to the device, holding editor-only, hidden-in-game,
       no-collision HISMs of every visible piece. The Verse class references no mesh; the marker is stripped at cook.
     - It removes the placed SG entity.
   - Runtime-built SG (a component builds its own meshes): subclass the spawner
     ([templates/zone_spawner_subclass.verse](templates/zone_spawner_subclass.verse)) and use
     `convert_to_subclass_spawner(..., copy_fields={...})`.
   - Loose level entities with no prefab: make a prefab first (`create_prefab_from_entities`, see references).
   - Buildings: `convert_house` -> HISM shell + Creative Prop front door (Blueprint child of `GrayBox_Door_C`, set
     `bAllowCustomMaterial`) + interior volume (+ spawn pad inside). The interior prefab is spawned by a
     `building_interior_device` while a player is in the volume
     ([templates/building_interiors.verse](templates/building_interiors.verse)); wire it with `wire_interior_device`.
3. **Asset-instantiating @editables.** Keep @editables optional or empty; build assets lazily in code
   ([templates/lazy_editable_assets.verse](templates/lazy_editable_assets.verse)):
   - widget: `var MaybeUI<private> : ?UW_X = false` plus `UI<private>()<transacts>:UW_X` that creates on first use;
   - arrays: a `GetFlashMaterials():[]material` method returning `array{MI_A{}, MI_B{}}` when the override is empty;
   - after recompiling, re-save the device. A nested object that keeps "Uninitialized array entry" AssetCheck errors
     is replaced with a fresh object ([references/WORKFLOW_DETAILS.md](references/WORKFLOW_DETAILS.md)).
4. **Measure.** Re-run the memcalc and the parser; re-run the audit until `assets_map_referencers` is 0.

Verse side for spawners: [templates/sg_zone_spawner.verse](templates/sg_zone_spawner.verse),
[templates/datalayer_state_event.verse](templates/datalayer_state_event.verse) (zone signals `StateChangedEvent`),
[templates/zone_lookup.verse](templates/zone_lookup.verse). A new prefab kind needs an enum member appended at the
end, a `MakeSgSpawn` case, a `<public>` module line for its folder in `Content/permissions.verse`, the prefab in the
Assets digest before Verse references it, and a `spawn_kinds` row in the config.

## Traps
- Memcalc: the "Private version has been created!" modal can open on another monitor (even negative coordinates). Focus
  it before clicking, untick Show In Creator Portal, press Done; the sampler waits until it is closed. Launch Memory
  Calculation is greyed out while a session runs.
- `SceneGraphScriptSubsystem.find_entity` matches the display label, not the object name (ambiguous between copies).
  `remove_placed` builds the handle from the entity object (`unreal.new_object(unreal.EntityScriptHandle, outer=level)`
  + `set_object_reference(entity)` + `destroy_entity`).
- `ActorTools.add_component` takes `static_class()`, not a path string. `set_actor_location*` needs `modify()` first.
- DeviceToolset is callable from Python: `unreal.DeviceToolset.get_default_object().call_method(...)` with
  `'PlaceDevice'(SoftObjectPath, Transform)`, `'SetDeviceProperty'(actor, name, json)`,
  `'GetDeviceProperties'(actor, [names])`, `'ListDeviceProperties'(actor)`.
- `compile_project` / `save_editor` save EVERY dirty package, including other people's open edits. Save only your own
  with `EditorLoadingAndSavingUtils.save_packages`.
- Verse devices cannot go on data layers. Enum members must not collide with module names (error 3532); add members at
  the end only. Do not name a method after an asset module (`Materials` -> 3532).
- `take_screenshot` renders the game view, so editor-only markers do not show; check them in the live viewport.
- Never `execute_console_command(None, ...)`: a null world context crashes the editor.

## Worked example
CityOfBrains: 239,868 -> 179,088 by converting every placed Verse SG entity to zone spawners (shops, houses, gates,
street props, signs, display items, bus stops, gas stations). History: CL 14348 (first spawner) through CL 14391.
Details, config and numbers: [references/CITYOFBRAINS_EXAMPLE.md](references/CITYOFBRAINS_EXAMPLE.md).
Hosted follow-up: [references/HOSTED_PLAYBOOK_NOTE.md](references/HOSTED_PLAYBOOK_NOTE.md).

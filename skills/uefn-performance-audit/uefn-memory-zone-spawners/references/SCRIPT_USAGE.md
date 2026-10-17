# Editor-script usage

Child of `uefn-performance-audit`. The decision table, measured charge rules, and traps live on the hosted playbook: `call_hosted_mcp` with `get_skill('uefn-memory-zone-spawners')`. This file is how to run the scripts on the editor machine.

`sg_bake.py` and `memcalc_charge_audit.py` are **unverified** until each has had a first live `run_editor_python` relay run. Verse files under `templates/` are **unchecked** adaptations (no `compile_check`, no editor compile).

Example mount used below: `/ExampleProject`. Copy `templates/sg_bake_config.template.json` and fill it. Do not put `confirm` in that file.

## Order

1. Read-only audit. Note the editor log size, run Project > Launch Memory Calculation, then parse the new block. In the editor, run `memcalc_charge_audit.run`. `targets.assets.rows` is every placed actor that charges the Verse `Assets` package.
2. Dry run the conversion that matches the actor. Read the returned plan.
3. Apply with `confirm=True` only after that plan is right. `convert_*` places the replacement and then deletes the placed Scene Graph entity.
4. Re-run the memory calculation and the audit.

A stuck calculation is `diagnose_memory_calculation.py` plus `get_skill('uefn-performance-audit')`, before any click.

## Relay

Nothing runs on exec. Keep one namespace:

```python
ns = {}
exec(open(r'<checkout>/skills/uefn-performance-audit/uefn-memory-zone-spawners/scripts/memcalc_charge_audit.py').read(), ns)
report = ns['run']('/ExampleProject', '/ExampleProject/ExampleProject', out_path=r'C:/temp/charge_audit.json')
```

```python
ns = {}
exec(open(r'<checkout>/skills/uefn-performance-audit/uefn-memory-zone-spawners/scripts/sg_bake.py').read(), ns)
ns['configure_from_file'](r'<my>/sg_bake_config.json')
plan = ns['convert_to_spawner']('<TopEntityObjectName>', 'SGZ_ShopBakery', 'SG_Spawners/Shops')
# plan['dry_run'] is True and nothing was placed or deleted.
ns['convert_to_spawner']('<TopEntityObjectName>', 'SGZ_ShopBakery', 'SG_Spawners/Shops', confirm=True)
```

Send that source with the MCP tool `run_editor_python` (core). Offline, with no editor:

`python scripts/parse_memcalc_summary.py LOG [--after OFFSET]`

Tests, from this skill's `scripts/` folder: `python -m unittest discover -s . -p "test_*.py"`.

## What deletes, and what does not

| Call | Effect |
|---|---|
| `memcalc_charge_audit.run` | Read-only asset-registry report. |
| `extract`, `zone_boxes`, `zone_of` | Read-only. |
| `convert_static`, `convert_house`, `convert_to_spawner`, `convert_to_subclass_spawner`, `remove_placed` | Dry run unless `confirm=True` on that call, or `configure(confirm=True)`. A per-call `confirm=False` stays a dry run even if the session flag is set. |
| `build`, `place_door`, `place_spawner`, `add_marker`, `hide_device_in_game`, `wire_interior_device`, `place_pad` | Place or edit actors. They do not delete. They are not dry-run. |
| `body_mi_for` | Creates and saves one material instance. `convert_house` calls it only after `confirm=True`. |

`convert_static` with `confirm=True` extracts, builds one HISM, and removes the entity. Do not call `build` and then `convert_static` on the same entity: that places a second HISM. For a side-by-side check, call `build`, compare, then `remove_placed(name, confirm=True)`.

## Tools and editor APIs

MCP tools in this repo:

- `run_editor_python` — core. Runs the two editor scripts.
- `take_screenshot` — core. Renders the game view, so editor-only markers do not show. Check markers in the live viewport.
- `save_editor` — saves every dirty package (`src/asset-tools.js` calls `EditorLoadingAndSavingUtils.save_packages` on the full dirty list). Do not use it to save one device.
- `author_scene_graph_entities` — scene toolset. Optional prefab path calls Epic `SceneGraphScriptSubsystem.create_prefab_from_entities` (`src/scene-graph-author.js`).
- `compile_check` — hosted compiler front end, no editor. The templates have not been sent through it.
- `compile_project` — editor Verse compile. It also saves dirty packages.

Epic Python, only inside the editor, through `run_editor_python` (same calls this client already makes elsewhere; this skill's scripts have not been relayed live):

- `unreal.DeviceToolset.get_default_object().call_method` with `PlaceDevice`, `SetDeviceProperty`, `GetDeviceProperties`, `ListDeviceProperties`. Same shape as `src/verse-editable-tools.js`.
- `unreal.EntityToolset.get_default_object().call_method('GetComponentProperty', ...)`. `author_scene_graph_entities` uses EntityToolset through `call_epic_mcp` as well.
- `SceneGraphScriptSubsystem.create_prefab_from_entities` and `destroy_entity`. `remove_placed` builds an `EntityScriptHandle` from the entity object because `find_entity` matches the display label.
- `EditorLoadingAndSavingUtils.save_packages([package, ...], True)` for the packages you changed. `src/asset-tools.js`.
- `editor_toolset.toolsets.actor.ActorTools.add_component(actor, component_class.static_class(), name)` — a class object, not a path string.
- `editor_toolset.toolsets.object.ObjectTools` `get_properties` / `set_properties`.

Loose level entities have no prefab until `create_prefab_from_entities` (or `author_scene_graph_entities`) makes one. Save that prefab, `compile_project` so it is in the Assets digest, add the folder's `<public>` module line in `Content/permissions.verse`, then add a `spawn_kinds` row.

Replacing a stale nested editable object, after a recompile, is a `SetDeviceProperty` of `{'refPath': fresh.get_path_name()}` on a `unreal.new_object` owned by the device's Verse object, then `device.modify()`, then `save_packages` on that device only.

## Example (placeholders)

Mount `/ExampleProject`, map `/ExampleProject/ExampleProject`. One static prefab `PF_Shop_Bakery` is an HISM bake. One interactive prefab becomes `sg_zone_spawner` with kind `ShopBakery` and zone `ZoneTown` (enum members stay off module names; add them at the end). Config shape: `templates/sg_bake_config.template.json`. Real before/after numbers from one island are not stored in this skill.

## What these scripts do not do

They do not upload, start a memory calculation, or parse download size or Timing Insights. They do not compile the Verse templates. `parse_memcalc_summary.py` only reads a log the editor already wrote.

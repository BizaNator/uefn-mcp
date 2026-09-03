# On your machine — client editor catalog

These tools run **next to UEFN on the creator's PC**. They are first-class
game-making — not plumbing, not a hosted API. The cloud half (docs/API search)
is separate.

Inspired by / compared with [KirChuvakov/uefn-mcp-server](https://github.com/KirChuvakov/uefn-mcp-server) (MIT).
We reimplemented useful contracts on our in-editor relay. We did **not** vendor
their HTTP listener.

Copy-ready for the site **“On your machine”** section. Tool IDs are stable
(`snake_case`). Titles are maker language.

## See the island

| Title | Tool | What a maker does |
|---|---|---|
| What's in the level | `list_level_actors` | Inventory every placed actor |
| Inspect one actor | `get_actor_details` | Transform, class, components |
| What's selected | `get_selected_actors` | Current viewport / Outliner pick |
| What's in the Content Browser | `get_selected_assets` | Highlighted library assets |
| Snap a viewport shot | `take_screenshot` | See the island the way the editor camera sees it |
| Where is the camera | `get_viewport_camera` | Read the current editor view |
| Scene graph | `get_scene_graph` | Prefabs / entities in the open level |

## Build the island

| Title | Tool | What a maker does |
|---|---|---|
| Place a device | `place_device` | Drop a Fortnite creative device |
| Place a prop | `place_prop` | Drop a valid gallery / prop blueprint (not a raw mesh) |
| Drop a light or camera | `spawn_actor_class` | Place engine actors — PointLight, CameraActor, … |
| Move / rotate / scale | `set_actor_transform` | Nudge something already in the level |
| Tweak one setting | `set_actor_property` | Change a Details-panel value |
| Tweak several settings | `set_actor_properties` | Same, in one go |
| Duplicate in the level | `duplicate_actor` | Copy a placed actor |
| Group in the Outliner | `set_actor_folder` | File it under a folder |
| Remove one | `delete_actor` | Delete a placed actor |
| Remove several | `delete_actors` | Batch cleanup |

## Aim the view

| Title | Tool | What a maker does |
|---|---|---|
| Click these in the Outliner | `select_actors` | Select by name (level unchanged) |
| Frame the selection (F) | `focus_selected` | Point the viewport at the current pick |
| Show me these | `look_at` | Select + frame in one move, then screenshot |
| Park the editor camera | `set_viewport_camera` | Hold a shot for `take_screenshot` |

## Fortnite library

| Title | Tool | What a maker does |
|---|---|---|
| Browse placeable props | `list_assets` | Find CP_* creative-prop blueprints |
| Search the library | `search_assets` | Broader Content Browser search |
| What is this asset | `get_asset_info` | Name, class, place-ready path |
| Does this asset exist | `does_asset_exist` | Cheap yes/no |
| Rename / copy / save / delete an asset | `rename_asset` `duplicate_asset` `save_asset` `delete_asset` | **Your** project content only — not Epic's cooked library |

## Play and verify

| Title | Tool | What a maker does |
|---|---|---|
| Compile Verse | `compile_project` | Build on this machine |
| Push Verse into the session | `push_verse_changes` | Hot-reload |
| Start / stop a playtest | `session_control` | Play-adjacent lifecycle (launch, start, stop, refresh) |
| Did it compile | `get_verse_errors` `get_build_status` `watch_build` | Read the last build |
| What broke in play | `get_runtime_errors` `get_session_diagnostics` | Playtest triage |
| Is the level valid | `check_validation` | Catch illegal mesh refs before Play |
| Save the island | `save_editor` | Silent save — no blocking modal |

## Is the editor awake

| Title | Tool | What a maker does |
|---|---|---|
| Is UEFN listening | `ping_editor` | Ask the live editor, not just a port |
| Which project is open | `get_project_info` | Name, folder, current world |
| How big is the level | `get_level_info` | World name + actor count |
| Machine health | `client_status` | Ports, local digests, setup |

---

## Internal gap table (community → ours)

Community tool → ours (exists / added / skipped + why).

| Community (`kirchuvakov/uefn-mcp-server`) | This repo | Status |
|---|---|---|
| `ping` | `ping_editor` + `client_status` | **added** `ping_editor` |
| `execute_python` | `run_editor_python` | **exists** |
| `get_log` | — | **skipped** — their listener ring buffer |
| `shutdown` | — | **skipped** — do not remote-stop our relay |
| `get_editor_log` | `get_verse_errors` / `get_runtime_errors` / `get_session_diagnostics` | **exists** (richer) |
| `get_all_actors` | `list_level_actors` | **exists** |
| `get_selected_actors` | `get_selected_actors` | **added** |
| `spawn_actor` (`asset_path` or `actor_class`) | `place_device` / `place_prop` + `spawn_actor_class` | **added** class-name spawn. **skipped** raw `asset_path` (invalid FortStaticMeshActor) |
| `delete_actors` | `delete_actor` + `delete_actors` | **added** batch |
| `set_actor_transform` | `set_actor_transform` | **exists** |
| `get_actor_properties` | `get_actor_properties` | **exists** |
| `set_actor_properties` | `set_actor_property` + `set_actor_properties` | **added** batch |
| `select_actors` | `select_actors` | **added** |
| `focus_selected` | `focus_selected` + `look_at` | **added** (plus maker one-shot) |
| `list_assets` | `list_assets` | **exists** |
| `search_assets` | `search_assets` | **added** |
| `get_asset_info` | `get_asset_info` | **added** |
| `get_selected_assets` | `get_selected_assets` | **added** |
| `rename_asset` / `duplicate_asset` / `does_asset_exist` / `save_asset` / `delete_asset` | same names | **added** (project-authored only) |
| `get_project_info` | `get_project_info` | **added** |
| `save_current_level` | `save_editor` | **exists** |
| `get_level_info` | `get_level_info` | **added** |
| `get_viewport_camera` / `set_viewport_camera` | same names | **added** |

## What we deliberately did not copy

- Their HTTP listener, port-scan, heartbeat, tkinter status window.
- Hosted knowledge search / metering (not this package).
- `spawn_actor(asset_path=…)` via `spawn_actor_from_object` — known-invalid for UEFN meshes.
- Community aliases for tools we already had (`get_all_actors`, `execute_python`, `save_current_level`).

## Changelog

- Cherry-picked selection, engine-class spawn, batch delete/properties, Content Browser ops, viewport camera, and project/health tools from the MIT community server. Attribution: KirChuvakov/uefn-mcp-server.
- Added `look_at` (select + frame) and maker-language catalog titles for the site “On your machine” section.

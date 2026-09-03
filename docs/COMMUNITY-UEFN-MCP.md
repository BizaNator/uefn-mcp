# Community UEFN MCP — gap analysis (VISL-427)

Inspired by / compared with [KirChuvakov/uefn-mcp-server](https://github.com/KirChuvakov/uefn-mcp-server) (MIT).
We did **not** vendor their HTTP listener / FastMCP stack. High-value contracts
were reimplemented as `run_editor_python` snippets on our existing
`uefn_pyrelay.py` game-thread relay.

Their architecture: `mcp_server.py` (stdio) ↔ HTTP localhost ↔ `uefn_listener.py`
inside UEFN. Ours: Node stdio MCP → TCP `:8765` → in-editor relay. Same
`unreal` APIs, different transport.

## Gap table

Community tool → ours (exists / added / skipped + why).

| Community (`kirchuvakov/uefn-mcp-server`) | This repo | Status |
|---|---|---|
| `ping` | `ping_editor` (game-thread) + `client_status` (TCP ports) | **added** `ping_editor` |
| `execute_python` | `run_editor_python` | **exists** |
| `get_log` | — | **skipped** — their listener ring buffer; we have no equivalent log |
| `shutdown` | — | **skipped** — do not remote-stop our relay |
| `get_editor_log` | `get_verse_errors` / `get_runtime_errors` / `get_session_diagnostics` | **exists** (richer, identity-aware) |
| `get_all_actors` | `list_level_actors` | **exists** (also unions Scene Graph entities) |
| `get_selected_actors` | `get_selected_actors` | **added** |
| `spawn_actor` (`asset_path` **or** `actor_class`) | `place_device` / `place_prop` + `spawn_actor_class` | **added** class-name spawn. **skipped** raw `asset_path` spawn (`spawn_actor_from_object` creates FortStaticMeshActors that fail UEFN validation — see `place_prop`) |
| `delete_actors` (batch) | `delete_actor` (single) + `delete_actors` | **added** batch |
| `set_actor_transform` | `set_actor_transform` | **exists** |
| `get_actor_properties` | `get_actor_properties` | **exists** (ours dumps all readable props) |
| `set_actor_properties` (map) | `set_actor_property` (one) + `set_actor_properties` | **added** batch |
| `select_actors` | `select_actors` | **added** |
| `focus_selected` | `focus_selected` | **added** |
| `list_assets` | `list_assets` | **exists** (prop-oriented defaults) |
| `search_assets` | `search_assets` | **added** (broader `/Game`, optional class) |
| `get_asset_info` | `get_asset_info` | **added** |
| `get_selected_assets` | `get_selected_assets` | **added** |
| `rename_asset` | `rename_asset` | **added** (project-writable assets only) |
| `duplicate_asset` | `duplicate_asset` | **added** (not `duplicate_actor`) |
| `does_asset_exist` | `does_asset_exist` | **added** |
| `save_asset` | `save_asset` + `save_editor` | **added** single-asset; `save_editor` remains the silent dirty-package save |
| `delete_asset` | `delete_asset` | **added** (destructive; project-writable only) |
| `get_project_info` | `get_project_info` | **added** |
| `save_current_level` | `save_editor` | **exists** (`save_dirty_packages` — avoids the blocking save modal) |
| `get_level_info` | `get_level_info` | **added** |
| `get_viewport_camera` | `get_viewport_camera` | **added** |
| `set_viewport_camera` | `set_viewport_camera` | **added** |

## What we deliberately did not copy

- Their HTTP listener, port-scan, heartbeat, tkinter status window.
- Hosted KB / Vectorize / metering (those stay on BiloxiStudios/VerseIsland).
- `spawn_actor(asset_path=…)` via `spawn_actor_from_object` — known-invalid for UEFN meshes.
- Community tool-name aliases for things we already have (`get_all_actors`, `execute_python`, `save_current_level`).

## Changelog

- **VISL-427** — Cherry-picked selection, engine-class spawn, batch delete/properties, Content Browser ops, viewport camera, and project/health tools from the MIT community server. Attribution: KirChuvakov/uefn-mcp-server.

---
name: uefn-tool-contracts
description: Tool cheat sheet — "what I want to do" mapped to the exact tool across this client, uefnmcp.com, Epic's UEFN MCP (call_epic_mcp) and Epic's Unreal MCP (call_unreal_mcp), with the toolset to enable and the usual wrong pick. Playbook is hosted get_skill('uefn-tool-contracts').
---

# uefn-mcp tool cheat sheet

**When to use:** before picking a tool for a job, or when two tools both look right.

**What it covers:** session/status, Verse lookup → verify → compile, level and assets, play-testing and logs, editor UI with no API, and Epic's UEFN and Unreal servers through `call_epic_mcp` / `call_unreal_mcp`. Offline Epic schemas without the editor: core `get_epic_tool_catalog` (snapshot, not live availability; `access_mode` is not a permission). Before `call_epic_mcp` `action=call`, use `action=list`. World Outliner folder loss (FORT-1190867, Unconfirmed) → `enable_toolset('scene')` then `snapshot_outliner_folders` / `restore_outliner_folders` (`dryRun` defaults true; one undo; does not create, delete, or save). Full guidance is the hosted outliner folder-loss guidance via `get_skill('uefn-level-scripting')` and `get_skill('uefn-editor-production-pitfalls')` (alias `outliner-folders`).

Call hosted MCP tools `list_skills` / `get_skill('uefn-tool-contracts')` for the full table. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill`. A missing tool means its toolset is off (`enable_toolset`) or its layer is not connected (`get_skill('uefn-mcp-connectivity')`).

Launch Session rejected with `candidate_handler_too_many_staged_files` → `check_verse_file_budget` (session toolset; counts staged `.verse` files, not assets), not a guess from `get_build_status`.

Fortnite pak icons → `enable_toolset('scene')` then `extract_pak_icons`. It writes PNGs locally (`out`, `UEFNMCP_PAK_OUT`, or `<island>/.uefn-mcp/pak-extract/<class>`). `dry_run` and the local extract need `UEFNMCP_PAK_EXTRACTOR` (build from the AssetExtractor project; `docs/PAK-EXTRACTOR.md`). `dry_run` lists planned paths and writes nothing. `upload=true` is optional, POSTs `/mcp-api/pak-extract/<class>/<slug>` (PNG at most 4 MB), and is not required for a local extract.

Relay game-thread timeout, or the editor seems hung → `get_editor_dialogs` (ui toolset). `dismiss_editor_dialog` only for a known safe notice; Verse Build / Validation Errors are never answered. Catalogue: `get_skill('uefn-editor-dialogs')`.

Project identity comes from the open `.uefnproject` (see `get_project_info.project_identity`); never type a project name. Studio/project skills: `studio_skill_*` / `studio_rules_*` via `call_hosted_mcp`.

Scene review or a bounded playtest → `get_skill('uefn-playtesting')` then `enable_toolset('playtest')` (`review_scene`, `playtest`, `playtest_status`, `stop_playtest`, `upload_playtest_evidence`). Installed PCG, animation, cinematic, profiling, or import loops → `get_skill('uefn-production-loops')` and core `discover_editor_capabilities`. Cinematic, level, and performance checks upload with `upload_playtest_evidence` after live discovery. `get_toolset` returns `check_routes` (aliases include layout, placement, sequencer, and profiling). `get_epic_tool_catalog` is an offline catalog snapshot, not live availability. Do not auto-execute destructive native tools. Uncertainty is not retried. `build_performance_audit` does not upload. `project_preflight`, `author_verse`, `build_scene_graph`, and the editor relay (`start_editor_relay`, `editor_relay_status`, `stop_editor_relay`) are core. Session hotkeys and logs stay on `session`.

Create/spawn coverage (forum 2743365, 2026-10-25): `place_device`, `place_verse_device`, `spawn_actor_class`, and `place_prop` (`CP_*_C` only; a raw StaticMesh is refused) place classes that already exist. `duplicate_actor` / `duplicate_asset` copy something that already exists. `author_scene_graph_entities` needs Epic's MCP. This client does not create materials, UMG, meshes, textures, Niagara, or imported files. When MCP cannot create the object, record the blocker and continue other work. The editor has to create materials, UMG, meshes, textures, Niagara, and imported files. No create-asset tool fills that gap.

Sell for V-Bucks or an offer lifecycle → `get_skill('uefn-in-island-transactions')` (child of `get_skill('UI')`; hosted aliases island-purchases, offer-validation, vbucks). Publish this island → `get_skill('uefn-creator-publishing')` (hosted aliases creator-portal, publish-island, iarc). No CLIENT tool publishes an island, uploads a version, or validates an offer. Editor and Creator Portal paths stay manual. Alias `in-island-transactions` (FORT-1181959) stays `get_skill('uefn-epic-update-troubleshooting')`. Batch Python → `route_python_script` then `get_skill('uefn-python-scripting')` (programmatic sleep limit 10 seconds; a pre-v43 `def run()` is rejected; Execute Python calls `read_me` first). Bundled editor skills → `read_epic_skill` (read-only). PCG Data View refuses an overlapping `GetNodeDataView` or `ExecuteGraphInstance`. `RunPCGInstantGraph` stays a direct call. `set_actor_transform` uses Unreal XYZ centimeters, not Verse LUF.

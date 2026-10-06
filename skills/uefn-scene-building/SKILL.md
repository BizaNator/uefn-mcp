---
name: uefn-scene-building
description: Build a UEFN lesson/tutorial scene in the live editor (place Fortnite prefabs + devices, theme it, save, screenshot). Use when building sample maps/scenes, or for known issues with a custom Verse Scene Graph component, staged .verse cooks, and the 42.30 keyframed-entity camera. Corpus/article publishing is Verse Island, not this client.
---

# UEFN scene-building pipeline

**When to use:** building sample maps/scenes in the live editor (place, theme, save, screenshot), or when a custom Scene Graph component, a staged Verse cook, or a keyframed camera misbehaves. Corpus/article publishing is Verse Island, not this client.

Call hosted MCP tools `list_skills` / `get_skill('uefn-scene-building')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Playtest pawn: park the camera a few meters back and above the target (clear of floor/device collision), then `teleport_player_to_viewport` (`ensure_editor_keybinds` installs Ctrl+Alt+F8).

Before inventing SG custom items (Beta v40.20) → `get_skill('uefn-itemization')`. Custom weapons / Armory → `get_skill('uefn-custom-weapons')`. Inventory / hotbars → `get_skill('uefn-inventory')`.

**Known issue (FORT-1149996, To Do):** A custom Verse Scene Graph component pulls the whole compiled Verse binary into live memory.

**Known issue:** Cooking `/ExampleProject` fails when many `.verse` files are staged (`candidate_handler_too_many_staged_files`).

**42.30 camera (FORT-1164690, Ready for QA as of 2026-10-05):** A camera on a keyframed entity renders about one frame behind the mesh. Regression from 42.20.

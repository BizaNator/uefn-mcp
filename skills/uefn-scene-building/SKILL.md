---
name: uefn-scene-building
description: Build a UEFN lesson/tutorial scene in the live editor (place Fortnite prefabs + devices, theme it, save, screenshot). Use when building sample maps/scenes for lessons or capstone islands. Corpus/article publishing is Verse Island, not this client.
---

# UEFN scene-building pipeline

**When to use:** building sample maps/scenes for lessons or capstone islands in the live editor (place, theme, save, screenshot). Corpus/article publishing is Verse Island, not this client.

Call hosted MCP tools `list_skills` / `get_skill('uefn-scene-building')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Playtest pawn: park the camera a few meters back and above the target (clear of floor/device collision), then `teleport_player_to_viewport` (`ensure_editor_keybinds` installs Ctrl+Alt+F8).

Before inventing SG custom items (Beta v40.20) → `get_skill('uefn-itemization')`. Custom weapons / Armory → `get_skill('uefn-custom-weapons')`. Inventory / hotbars → `get_skill('uefn-inventory')`.

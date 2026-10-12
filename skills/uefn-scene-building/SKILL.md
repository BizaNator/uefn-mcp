---
name: uefn-scene-building
description: Build a UEFN lesson/tutorial scene in the live editor (place Fortnite prefabs + devices, theme it, save, screenshot). Use for Scene Graph prefabs, scene events, and LUF transforms. Building grid, piece sizes, and galleries are the child skill uefn-building.
---

# UEFN scene-building pipeline

**When to use:** building sample maps/scenes for lessons or capstone islands in the live editor (place, theme, save, screenshot), and for Scene Graph prefab composition, scene events, and LUF transforms. Corpus/article publishing is Verse Island, not this client.

**Not for:** Fortnite building-grid metrics, piece sizes, and galleries (`get_skill('uefn-building')`). Programmatic level edits are the sibling `get_skill('uefn-level-scripting')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-scene-building')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Child pointers: `get_skill('uefn-building')` (grid, pieces, galleries); `get_skill('uefn-scene-graph-kits')` (kits as entity trees, per-entity materials, motion, runtime assembly).

Playtest pawn: park the camera a few meters back and above the target (clear of floor/device collision), then `teleport_player_to_viewport` (`ensure_editor_keybinds` installs Ctrl+Alt+F8).

Publish a picture with `enable_toolset('scene')` then `share_screenshot` (`source=viewport`, or `source=path` for an existing `.png` / `.jpg` / `.jpeg` / `.webp` up to 10 MB). The link is public to anyone who has it and expires. `delete_shared_screenshot` removes it. Sign-in is the same hosted OAuth as `search_hosted_kb` (a `uefn_sk_*` key is CI-only). This client does not hold R2 or Cloudflare credentials. `take_screenshot` still returns the image inline and does not publish it.

Before inventing SG custom items (Beta v40.20) → `get_skill('uefn-itemization')`. Custom weapons / Armory → `get_skill('uefn-custom-weapons')`. Inventory / hotbars → `get_skill('uefn-inventory')`.

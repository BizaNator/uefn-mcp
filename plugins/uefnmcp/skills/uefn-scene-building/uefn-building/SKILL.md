---
name: uefn-building
description: Place modular UEFN architecture on the Fortnite building grid (cell snap, piece sizes, galleries). Use before authoring or placing walls, floors, roofs, roads, or gallery props, or before auditing Building Actor snaps. LEGO brick mode is available again; if it is missing, update UEFN. Details: get_skill('uefn-building'). Not for Scene Graph entities, custom items, materials, or inventory.
---

# UEFN building (grid, pieces, galleries)

**When to use:** modular Fortnite architecture — Editor Cell Snap, piece sizes and LOD0 budgets, Creative galleries and prefabs.

**Not for:** Scene Graph entities, prefab composition, scene events, or LUF transforms (`get_skill('uefn-scene-building')`); Scene Graph custom items (`get_skill('uefn-itemization')`); materials (`get_skill('uefn-materials')`); player state (`get_skill('uefn-multiplayer-state')`).

Child of `get_skill('uefn-scene-building')`. Programmatic actor edits beyond prop spawn: `get_skill('uefn-level-scripting')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-building')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**LEGO brick mode:** brick mode is available again. If it is missing, update UEFN. Details: `get_skill('uefn-building')`.

Placement uses existing tools: `enable_toolset('scene')` then `list_assets`, `place_prop`, `set_actor_transform`, `duplicate_actor`, `get_actor_details`, `list_level_actors`, `check_validation`, `look_at`, `take_screenshot`, `save_editor`. Read-only audits use `enable_toolset('verse')` then `run_editor_python`. Confirm `spawn_prop_result` with `get_symbol`. World Settings Editor Cell Snap has no client tool.

**UEFN v43.12 Content Browser Semantic Search:** the AI toggle beside the editor search bar (blue while on) matches assets by look and kind. `list_assets` and `search_assets` stay substring and class filters. There is no scripting API for that toggle. Details: `get_skill('uefn-asset-org')` and `get_skill('uefn-building')`. FORT-1207241 (Unconfirmed, 43.12; aliases semantic-search, semantic-search-idle, fort-1207241): the Content Browser AI (Semantic) Search toggle left on keeps the main thread busy while idle. Turn the toggle off; no restart is needed. There is still no scripting API and no client tool. The agent turns the toggle off and does not ask or tell the user. FORT-1207239 (Unconfirmed; aliases collection-grey-icons, fort-1207239): Fortnite props can show grey icons instead of thumbnails inside Content Browser collections while that toggle is on, and show correctly in gallery folders. The reporter later said turning Semantic Search off restored the thumbnails. Do not record a separate collections-never-thumbnail bug once the toggle is off. No client tool. The agent turns that toggle off and does not ask or tell the user. Details: get_skill('uefn-asset-org').

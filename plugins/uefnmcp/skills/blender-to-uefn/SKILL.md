---
name: blender-to-uefn
description: Use when authoring, exporting, batch-building, importing, or re-importing a mesh made in Blender for UEFN, or when an imported mesh faces the wrong way, is the wrong size, lost vertex colours or UVs, fails validation, or collides wrongly. Call hosted get_skill('blender-to-uefn') via the uefn-mcp client (call_hosted_mcp). Hosted aliases blender, fbx-import, uefn-blender. Child of uefn-characters. Child skill blender-character-interchange. Local headless Blender files under scripts/, data/, and examples/.
---

# Blender to UEFN

**When to use:** moving a static or skeletal mesh from Blender into UEFN — units, axes, FBX flags, armature names, material slots, UV and vertex-colour roles, LODs, collision, and readback. Hosted aliases `blender`, `fbx-import`, and `uefn-blender`. Child of `get_skill('uefn-characters')`. Fortnite skeleton choice, coordinate frames, sampled actions, and ARKit morph mapping: `get_skill('blender-character-interchange')`.

**What it does not do:** the character blueprint and NPC definition stay `get_skill('uefn-character-import')`. Material trees stay `get_skill('uefn-materials')`. MASK convert stays `get_skill('uefn-vcol-items')`. The building grid stays `get_skill('uefn-building')`. Asset prefixes stay `get_skill('uefn-asset-org')`.

Local files the agent runs with Blender. They need no editor connection and are not MCP tools. `scripts/export_uefn_fbx.py` (static mesh), `scripts/export_character.py` (bound parts or one sampled action), `scripts/inspect_fbx.py`, `scripts/inspect_character.py`, `scripts/check_logo_uv.py`, `scripts/render_preview.py` (view sheet and MP4), `scripts/run_blender_jobs.py` (host Python; one background Blender process per job). Tables: `data/device-rest-cm.csv`, `data/arkit-map.csv`. Fixtures and review media: `examples/`.

Call hosted MCP tools `list_skills` / `get_skill('blender-to-uefn')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Operate autonomously. Never ask the user and never wait for the user.

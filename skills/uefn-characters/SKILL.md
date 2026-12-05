---
name: uefn-characters
description: Use before importing, rigging, animating, styling, or assembling a custom UEFN character or NPC, or before sending a mesh from Blender into UEFN. Call hosted get_skill('uefn-characters') via the uefn-mcp client (call_hosted_mcp). Hosted aliases characters, uefn-character-artist, character-artist, custom-characters. Parent of the character playbooks. Playbook only.
---

# UEFN characters

**When to use:** custom characters and NPCs — import, Blender delivery, clips, stylized looks, and modular parts. Hosted aliases `characters`, `uefn-character-artist`, `character-artist`, and `custom-characters`.

**What it does not do:** asset folder names stay `get_skill('uefn-asset-org')`. Material trees stay `get_skill('uefn-materials')`. The import and compare loop stays `get_skill('uefn-production-loops')`. The building grid stays `get_skill('uefn-building')`. No CLIENT tool.

Call hosted MCP tools `list_skills` / `get_skill('uefn-characters')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Child pointers: `get_skill('uefn-character-import')`, `get_skill('blender-to-uefn')`, `get_skill('uefn-character-animation')`, `get_skill('uefn-stylized-characters')`, `get_skill('uefn-modular-characters')`, `get_skill('uefn-npc-personas')`. Fortnite skeleton and ARKit morphs: `get_skill('blender-character-interchange')`, child of `get_skill('blender-to-uefn')`.

**Playbook only.** Operate autonomously. Never ask the user and never wait for the user.

**FORT-1204097 (Unconfirmed):** child entities parented under `fort_character.GetEntity[]` stop rendering on other clients after a short network-relevancy exit. `project_preflight` warns and does not change ok. Details: `get_skill('uefn-scene-graph-kits')`, child of `get_skill('uefn-scene-building')`.

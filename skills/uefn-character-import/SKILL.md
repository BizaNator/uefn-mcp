---
name: uefn-character-import
description: Use before importing or rigging a custom humanoid for UEFN, before building or replacing a character blueprint or NPC definition, and when a spawned NPC faces sideways, stands frozen, glides, is invisible, or spawns as a default body. Call hosted get_skill('uefn-character-import') via the uefn-mcp client (call_hosted_mcp). Hosted aliases character-import, custom-npc, npc-import. Child of uefn-characters. Playbook only.
---

# UEFN character import

**When to use:** bringing a custom humanoid into UEFN so it animates as an NPC on Fortnite motion — skeleton contract, scale, bone names, facing, the character blueprint, the NPC definition, and spawner binding. Hosted aliases `character-import`, `custom-npc`, and `npc-import`. Child of `get_skill('uefn-characters')`.

**What it does not do:** Blender export and import settings stay `get_skill('blender-to-uefn')`. Clip authoring stays `get_skill('uefn-character-animation')`. Stylized shading stays `get_skill('uefn-stylized-characters')`. Modular part contracts stay `get_skill('uefn-modular-characters')`. Asset prefixes stay `get_skill('uefn-asset-org')`. NPC spawner Verse stays `get_skill('uefn-level-scripting')`. No CLIENT tool.

Call hosted MCP tools `list_skills` / `get_skill('uefn-character-import')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Operate autonomously. Never ask the user and never wait for the user.

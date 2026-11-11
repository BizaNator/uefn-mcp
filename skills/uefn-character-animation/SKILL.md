---
name: uefn-character-animation
description: Use before authoring a character clip, importing animation, or wiring a clip into Verse or a prefab, and when an NPC stands frozen, faces sideways, glides, or its clothes do not follow. Call hosted get_skill('uefn-character-animation') via the uefn-mcp client (call_hosted_mcp). Hosted aliases character-animation, character-clips, retarget-animation. Child of uefn-characters. Playbook only.
---

# UEFN character animation

**When to use:** character clips for players and NPCs — authoring, FBX round trip, compression, IK retarget, playback, and cloth or secondary motion that must follow the body. Hosted aliases `character-animation`, `character-clips`, and `retarget-animation`. Child of `get_skill('uefn-characters')`.

**What it does not do:** skeleton choice, the character blueprint, and NPC devices stay `get_skill('uefn-character-import')`. Keyframed transform motion stays `get_skill('uefn-scene-graph-kits')`. The inspect and compare loop stays `get_skill('uefn-production-loops')`. No CLIENT tool.

Call hosted MCP tools `list_skills` / `get_skill('uefn-character-animation')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Operate autonomously. Never ask the user and never wait for the user.

---
name: blender-character-interchange
description: Use when matching a Blender armature to a Fortnite character, choosing a skeleton, measuring bind or scale, exporting one sampled action, or mapping ARKit Live Link curves to facial morphs. Call hosted get_skill('blender-character-interchange') via the uefn-mcp client (call_hosted_mcp). Child of blender-to-uefn. Playbook only.
---

# Blender character interchange

**When to use:** Fortnite skeleton choice, coordinate frames, sampled actions, and ARKit morph mapping. Child of `get_skill('blender-to-uefn')`.

**What it does not do:** static-mesh export, batch jobs, and review renders stay the local files on `get_skill('blender-to-uefn')`. The character blueprint and NPC definition stay `get_skill('uefn-character-import')`. Clip authoring stays `get_skill('uefn-character-animation')`. Modular bake stays `get_skill('uefn-modular-characters')`. No CLIENT tool.

Rest positions: `skills/blender-to-uefn/data/device-rest-cm.csv`. ARKit curve-to-morph rows: `skills/blender-to-uefn/data/arkit-map.csv`.

Call hosted MCP tools `list_skills` / `get_skill('blender-character-interchange')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Operate autonomously. Never ask the user and never wait for the user.

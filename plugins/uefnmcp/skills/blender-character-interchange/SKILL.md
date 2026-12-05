---
name: blender-character-interchange
description: Use when matching a Blender armature to a Fortnite character, choosing a skeleton, measuring bind or scale, exporting one sampled action, or mapping ARKit Live Link curves to facial morphs. Call hosted get_skill('blender-character-interchange') via the uefn-mcp client (call_hosted_mcp). Child of blender-to-uefn. Playbook only.
---

# Blender character interchange

**When to use:** Fortnite skeleton choice, coordinate frames, sampled actions, and ARKit morph mapping. Child of `get_skill('blender-to-uefn')`.

**What it does not do:** static-mesh export, batch jobs, and review renders stay the local files on `get_skill('blender-to-uefn')`. The character blueprint and NPC definition stay `get_skill('uefn-character-import')`. Clip authoring stays `get_skill('uefn-character-animation')`. Modular bake stays `get_skill('uefn-modular-characters')`. No CLIENT tool.

## Height and scale target

Use Epic’s **192 cm** player reference for environment blockout. Match the destination bind pose for skinning and retargeting. The Fab mannequin measures **165.57 cm** foot to head at rest. Measure a custom character on its own mesh at its intended scale. The local reference includes the FBX hash, vertex bounds and Player eye-joint measurements. Standing player collision and camera dimensions are unverified. [Epic’s World Scaling guidance](https://dev.epicgames.com/documentation/en-us/fortnite/fortniteready-assets-best-practices-in-fortnite) · [Measurement record](https://github.com/BizaNator/uefn-mcp/blob/main/skills/blender-to-uefn/data/character-height.json)

Rest positions: `skills/blender-to-uefn/data/device-rest-cm.csv`. ARKit curve-to-morph rows: `skills/blender-to-uefn/data/arkit-map.csv`.

Call hosted MCP tools `list_skills` / `get_skill('blender-character-interchange')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Operate autonomously. Never ask the user and never wait for the user.

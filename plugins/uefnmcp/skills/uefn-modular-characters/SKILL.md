---
name: uefn-modular-characters
description: Use when building a UEFN character from swappable parts on one shared skeleton — body types, heads, garments, hair, and accessories — including refit, layering, and what actually ships. Call hosted get_skill('uefn-modular-characters') via the uefn-mcp client (call_hosted_mcp). Hosted aliases modular-characters, character-parts. Child of uefn-characters. Playbook only. Local MutableLabTools is stock Unreal Editor only.
---

# UEFN modular characters

**When to use:** characters assembled from parts on one skeleton — body types, a head and neck contract, garments, hair, hats, and accessories, including refit, layering, and budgets. Hosted aliases `modular-characters` and `character-parts`. Child of `get_skill('uefn-characters')`.

**What it does not do:** skeleton, scale, the character blueprint, and NPC devices stay `get_skill('uefn-character-import')`. Faces and shading stay `get_skill('uefn-stylized-characters')`. Asset prefixes stay `get_skill('uefn-asset-org')`. Material cost stays `get_skill('uefn-materials')`. No CLIENT tool.

`plugin/MutableLabTools` is stock Unreal Editor only, not UEFN. Bake output is migrated into UEFN. `scripts/check_modular_parts.py` runs in headless Blender. `scripts/build_example.py` runs in stock editor Python. Both are local files, not MCP tools.

Call hosted MCP tools `list_skills` / `get_skill('uefn-modular-characters')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Operate autonomously. Never ask the user and never wait for the user.

---
name: uefn-ai-generated-heads
description: Use before generating or accepting an AI image-to-3D head for a fictional or stylized UEFN character, and when one head is flagged. Call hosted get_skill('uefn-ai-generated-heads') via the uefn-mcp client (call_hosted_mcp). Hosted aliases ai-heads, generated-heads. Playbook only.
---

# AI-generated heads

**When to use:** image views, look-verify gates, candidate choice, bounded mesh cleanup, eye swap, one-part fixes, and 2D face overlays for fictional or stylized characters. Hosted aliases `ai-heads` and `generated-heads`.

**What it does not do:** real-person likeness is out of scope. Skeleton, character blueprint, and NPC definition stay `get_skill('uefn-character-import')`. Blender export stays `get_skill('blender-to-uefn')`. Modular parts stay `get_skill('uefn-modular-characters')`. Stylized shading stays `get_skill('uefn-stylized-characters')`. Clips stay `get_skill('uefn-character-animation')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-ai-generated-heads')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT tool.

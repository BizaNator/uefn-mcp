---
name: uefn-multiplayer-state
description: What solo testing cannot tell you about Verse on a creative_device — every var, material parameter and held widget is ONE copy for the whole island. Use before writing Verse that touches player state, before a persistence load (FORT-1171283 / FORT-1179431 load gaps and a defensive load), and before calling a mechanic done without 2 players.
---

# UEFN multiplayer state

**When to use:** before writing Verse that touches player state, before a persistence load (FORT-1171283 / FORT-1179431 load gaps and a defensive load), and before calling a mechanic done without 2 players.

Call hosted MCP tools `list_skills` / `get_skill('uefn-multiplayer-state')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Before inventing inventory / hotbars that touch player state → `get_skill('uefn-inventory')`. Custom weapons → `get_skill('uefn-custom-weapons')`.

**Persistence load (FORT-1171283 / FORT-1179431):** load gaps and a defensive load. Details: `get_skill('uefn-multiplayer-state')`.

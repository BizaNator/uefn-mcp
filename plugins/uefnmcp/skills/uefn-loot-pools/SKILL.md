---
name: uefn-loot-pools
description: 43.10 experimental Loot Pool API, including fort_loot_pool_* tables. Cannot publish yet. Hosted alias loot-pool. Child of uefn-inventory. Playbook only. Call get_skill('uefn-loot-pools').
---

# Loot pools

**When to use:** before inventing the 43.10 experimental Loot Pool API. Hosted alias `loot-pool`. Child of `get_skill('uefn-inventory')`. Islands that use it cannot publish yet.

Call hosted MCP tools `list_skills` / `get_skill('uefn-loot-pools')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Confirm names with `search_digest` / `get_symbol`. Parent context stays `get_skill('uefn-inventory')`.

---
name: uefn-stylized-characters
description: Use before designing a stylized, cartoon, or toon character look, writing a character master material, adding face animation, or cutting character texture memory. Call hosted get_skill('uefn-stylized-characters') via the uefn-mcp client (call_hosted_mcp). Hosted aliases stylized-characters, cartoon-characters, toon-characters. Child of uefn-characters. Playbook only.
---

# UEFN stylized characters

**When to use:** a stylized, cartoon, or toon character look that stays cheap — facet shading, line techniques, palette and vertex-colour colour, and 2D face atlases. Hosted aliases `stylized-characters`, `cartoon-characters`, and `toon-characters`. Child of `get_skill('uefn-characters')`.

**What it does not do:** material-tree rules stay `get_skill('uefn-materials')`. MASK convert stays `get_skill('uefn-vcol-items')`. Modular part fit stays `get_skill('uefn-modular-characters')`. Memory numbers stay `get_skill('uefn-performance-audit')`. No CLIENT tool.

Call hosted MCP tools `list_skills` / `get_skill('uefn-stylized-characters')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Operate autonomously. Never ask the user and never wait for the user.

---
name: uefn-ui
description: UEFN UI reference - the three UI systems (Scene Graph in-world User Widgets, screen-space Verse UI, UMG User Widgets) and when to use which, plus canvas positioning, interactable widgets, material_block, Verse Fields, custom buttons, and Scene Graph components/prefabs. Use when building or debugging any UEFN UI.
---

# UEFN UI

**When to use:** building or debugging any UEFN UI (Scene Graph in-world User Widgets, screen-space Verse UI, or UMG User Widgets).

Call hosted MCP tools `list_skills` / `get_skill('UI')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Before inventing inventory / hotbars / OnReceive → `get_skill('uefn-inventory')`. Custom weapons → `get_skill('uefn-custom-weapons')`. SG custom items → `get_skill('uefn-itemization')`.

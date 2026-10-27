---
name: uefn-materials
description: Performant, reusable UEFN materials — shared masters, MI variants, transparency, mobile audit, and custom-depth / post-process outline notes (FORT-1135171). Use before inventing materials, MI trees, or a mobile material audit.
---

# UEFN materials

**When to use:** before inventing materials, Material Instance trees, transparency, or a mobile material audit.

Call hosted MCP tools `list_skills` / `get_skill('uefn-materials')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Before inventing MASK/vcol CreativeProp convert → `get_skill('uefn-vcol-items')` / local `convert_mesh_to_vcol` (optional `windOnLeaves`).

**Known issue (FORT-1135171, Ready for QA):** custom-depth outlines for players behind walls can work in the edit phase, then only the local player keeps the outline after Start Game; Thermal AR is affected too. Details: `get_skill('uefn-materials')`.

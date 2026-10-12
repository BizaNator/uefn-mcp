---
name: uefn-vcol-items
description: Convert UEFN props to MASK vertex-color items in the live editor. MASK channels, CreativeProp wrap, windOnLeaves (vertex A). Use before inventing MASK/vcol CreativeProp convert. Tool is CLIENT-only — enable_toolset("materials") then convert_mesh_to_vcol.
---

# Vcol items

**When to use:** before converting a prop to MASK vertex color, wrapping a CreativeProp, painting wind into vertex A (`windOnLeaves`), or stamping original atlas colors onto Details pickers / CP_* CPD.

Call hosted MCP tools `list_skills` / `get_skill('uefn-vcol-items')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT tool:** `enable_toolset("materials")` then `convert_mesh_to_vcol` (optional `windOnLeaves`, with `windPainter` `plant` / `reed` / `auto`). Convert is local (live editor Geometry Script). Do not reimplement it as hosted Python.

**Flat texel regions (pilot):** `convert_mesh_to_vcol({ exportFlatRegionInput })` writes the planner input, `scripts/vcol-flat-regions.py` builds the plan, then pass it as `flatRegionPlan`. Steps and limits: `get_skill('uefn-vcol-items')`.

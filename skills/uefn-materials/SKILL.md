---
name: uefn-materials
description: Performant, reusable UEFN materials — shared masters, MI variants, transparency, mobile audit. Use before inventing materials, MI trees, or a mobile material audit.
---

# UEFN materials

**When to use:** before inventing materials, Material Instance trees, transparency, or a mobile material audit.

Call hosted MCP tools `list_skills` / `get_skill('uefn-materials')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Before inventing MASK/vcol CreativeProp convert → `get_skill('uefn-vcol-items')` / local `convert_mesh_to_vcol` (optional `windOnLeaves`).

Texture size, compression, sRGB, and mips → `get_skill('uefn-asset-validation')` and `audit_textures`. Compression (BC7, BC4, BC5) is `get_skill('uefn-texture-compression')`. Channel packing, alpha, single channel, atlas builders, and image edits are `get_skill('uefn-texture-channel-packing')`. `check_validation` only checks level actors.

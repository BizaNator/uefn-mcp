---
name: uefn-asset-org
description: UEFN Content layout, asset folders, and organization conventions. Use before inventing asset names or choosing where imported props, UMG, and uassets go under Content.
---

# UEFN asset organization

**When to use:** before inventing asset names or Content folder paths (props, UMG, uassets — not Verse source).

Call hosted MCP tools `list_skills` / `get_skill('uefn-asset-org')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Known issue (no ticket yet):** an FBX with an LOD group imports as separate static meshes with no LODs, and LOD Import adds nothing. Details: `get_skill('uefn-asset-org')`.

---
name: uefn-asset-validation
description: Check UEFN textures before Launch Session or upload. Use when importing art, when a texture shows an error, or before any upload. Call get_skill('uefn-asset-validation') first. Aliases include audit_textures and audit-textures.
---

# UEFN asset validation

**When to use:** before Launch Session or upload, after importing textures, or when a texture shows a Content Browser error.

Call hosted MCP tools `list_skills` / `get_skill('uefn-asset-validation')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

CLIENT read: `enable_toolset('scene')` then `audit_textures` (read-only unless `fix` is true). `check_validation` only checks level actors. Each finding carries `fix_skill`.

Compression settings (BC7, BC4, BC5, and the rest), sRGB, and mips → `get_skill('uefn-texture-compression')`.

Channel packing, alpha, single channel, atlas builders, and image edits → `get_skill('uefn-texture-channel-packing')`.

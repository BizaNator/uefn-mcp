---
name: epic-valkyrie-mcp
description: Use Epic's built-in UEFN MCP server (the Valkyrie toolsets, shipped in Fortnite Ecosystem v42.00) alongside uefn-mcp — connecting it past the port trap, wiring Verse @editable references, editing UMG widget trees, and driving pushes/playtests. Use when an agent needs editor capabilities uefn-mcp does not provide, or when Epic's MCP returns 500s.
---

# Epic's built-in UEFN MCP (Valkyrie toolsets)

**When to use:** Epic's in-editor MCP (Valkyrie) — connect past the port trap, wire Verse `@editable`s, edit UMG widget trees, or drive pushes/playtests. Complementary to uefn-mcp, not a replacement.

Call hosted MCP tools `list_skills` / `get_skill('epic-valkyrie-mcp')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Object-typed `@editable` writes stay on this client: `bind_verse_editable_reference` / `inspect_verse_editable_reference`.

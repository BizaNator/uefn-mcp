---
name: uefn-verse-naming
description: Epic Verse style (PascalCase members) plus @editable Categories/ToolTip on every config field. Use before inventing Verse names when writing or generating .verse.
---

# Verse naming

**When to use:** before inventing Verse identifiers (modules, types, functions, files). Follow Epic Verse style (PascalCase members) and put Categories + ToolTip on every config `@editable`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-verse-naming')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

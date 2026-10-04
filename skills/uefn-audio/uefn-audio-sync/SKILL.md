---
name: uefn-audio-sync
description: Hosted pointer for audio sync. Use before inventing audio sync. Playbook only — get_skill('uefn-audio-sync'). No client editor tool.
---

# Audio sync

**When to use:** before inventing audio sync.

Child of `get_skill('uefn-audio')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio-sync')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT editor tool.

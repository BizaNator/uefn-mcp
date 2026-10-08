---
name: uefn-audio-patchwork
description: Hosted pointer for Patchwork audio. Use before inventing Patchwork audio. Playbook only — get_skill('uefn-audio-patchwork'). No client editor tool.
---

# Patchwork audio

**When to use:** before inventing Patchwork audio.

Child of `get_skill('uefn-audio')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio-patchwork')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT editor tool.

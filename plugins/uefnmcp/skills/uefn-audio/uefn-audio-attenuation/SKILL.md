---
name: uefn-audio-attenuation
description: Distance attenuation and spatialization for UEFN world audio. Use before inventing attenuation. Playbook only — get_skill('uefn-audio-attenuation'). No client editor tool.
---

# Distance attenuation

**When to use:** before inventing distance attenuation or spatialization for world audio.

Child of `get_skill('uefn-audio')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio-attenuation')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT editor tool.

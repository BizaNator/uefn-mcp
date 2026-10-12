---
name: uefn-audio-mixer
description: Control Buses, Control Bus Mixes, and Audio Mixer devices. Use before inventing mixer routing. Playbook only — get_skill('uefn-audio-mixer'). No client editor tool.
---

# Control Buses and Audio Mixer

**When to use:** before inventing Control Bus mixes or Audio Mixer routing.

Child of `get_skill('uefn-audio')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio-mixer')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT editor tool.

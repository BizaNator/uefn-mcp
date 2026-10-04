---
name: uefn-audio
description: Route UEFN audio to the hosted uefn-audio playbook. Use before inventing audio; child pointers name the hosted skills.
---

# UEFN audio

**When to use:** before inventing UEFN audio. Follow the child pointer that matches the hosted skill id.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Child pointers: `get_skill('uefn-audio-metasound')`, `get_skill('uefn-audio-attenuation')`, `get_skill('uefn-audio-mixer')`, `get_skill('uefn-audio-clips')`, `get_skill('uefn-audio-patchwork')`, `get_skill('uefn-audio-sync')`, `get_skill('uefn-audio-optimize')`, `get_skill('uefn-audio-midi')`.

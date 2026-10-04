---
name: uefn-audio
description: Route UEFN audio to the hosted uefn-audio playbook. Use before inventing MetaSound presets, distance attenuation, or Control Bus mixes.
---

# UEFN audio

**When to use:** before inventing MetaSound presets, distance attenuation, or Control Bus / Audio Mixer setup.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Child pointers: `get_skill('uefn-metasounds')`, `get_skill('uefn-audio-attenuation')`, `get_skill('uefn-audio-mixer')`.

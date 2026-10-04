---
name: uefn-audio-metasound
description: MetaSound preset repair in the live editor. Use before inventing MetaSound preset create or repair. Playbook is hosted get_skill('uefn-audio-metasound'). Editor script preset_audio.py stays on this client.
---

# MetaSound presets

**When to use:** before creating or repairing a MetaSound preset in the live editor.

Child of `get_skill('uefn-audio')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio-metasound')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT editor script:** `skills/uefn-audio/uefn-audio-metasound/scripts/preset_audio.py` via `run_editor_python`. Manifest `mount` example: `/ExampleProject`.

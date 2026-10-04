---
name: uefn-audio-metasound
description: MetaSound authoring in Unreal and UEFN presets. Use before inventing a MetaSound graph or preset. Playbook is hosted get_skill('uefn-audio-metasound'). Editor script preset_audio.py stays on this client.
---

# MetaSounds

**When to use:** before authoring a MetaSound in Unreal or repairing a UEFN preset.

Child of `get_skill('uefn-audio')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio-metasound')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Unreal Editor:** add a MetaSound Source and edit its graph there, then audition it. That graph stays in the Unreal project. Epic documents no file export that UEFN imports as a custom graph ([MetaSounds in UEFN](https://dev.epicgames.com/documentation/fortnite/metasounds-in-uefn)).

**UEFN:** MetaSounds are read-only. You cannot add your own MetaSound nodes or edit the exposed graph. Create a Source Preset of an exposed parent (`MSS Play Random Loop` or `MSS Play Random Oneshot`) and override its waves. Import `.wav`, `.aif`, `.flac`, or `.ogg` under `/ExampleProject`.

**CLIENT editor script:** `skills/uefn-audio/uefn-audio-metasound/scripts/preset_audio.py` via `run_editor_python`. Manifest `mount` example: `/ExampleProject`.

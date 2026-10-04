---
name: uefn-audio-midi
description: Convert audio to MIDI for Song Sync, Patchwork, and drum devices. Use before inventing audio-to-MIDI. Playbook is hosted get_skill('uefn-audio-midi'). CLIENT tool audio_to_midi.
---

# Audio to MIDI

**When to use:** before turning a recording into MIDI for Song Sync, a Patchwork player, or a drum device.

Child of `get_skill('uefn-audio')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio-midi')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT tool:** `enable_toolset('audio')` then `audio_to_midi`. Writes a Type 0 MIDI file on channel 1 from the dominant pitch (`client/audio_convert.py`). Import the MIDI asset under `/ExampleProject`.

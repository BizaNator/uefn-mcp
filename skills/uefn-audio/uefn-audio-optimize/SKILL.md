---
name: uefn-audio-optimize
description: Shrink audio before UEFN import (stereo to mono, sample rate, bit depth). Use before inventing audio optimization. Playbook is hosted get_skill('uefn-audio-optimize'). CLIENT tool optimize_audio.
---

# Optimize imported audio

**When to use:** before shrinking a file you will import.

Child of `get_skill('uefn-audio')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio-optimize')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT tool:** `enable_toolset('audio')` then `optimize_audio` (`client/audio_convert.py`, `pip install -r client/requirements-audio.txt`). Import the wav under `/ExampleProject`. Cooked size follows channel count and sample rate; UEFN stores 16-bit PCM before compression.

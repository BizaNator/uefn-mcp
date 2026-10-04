---
name: uefn-audio-optimize
description: Shrink audio before UEFN import and measure integrated LUFS. Use before inventing audio optimization. Playbook is hosted get_skill('uefn-audio-optimize'). CLIENT tools optimize_audio and measure_audio_loudness.
---

# Optimize imported audio

**When to use:** before shrinking a file you will import.

Child of `get_skill('uefn-audio')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio-optimize')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT tools:** `enable_toolset('audio')` then `optimize_audio` or `measure_audio_loudness` (`client/audio_convert.py`). `measure_audio_loudness` reports `input_i` (integrated LUFS) and true peak, and whether that sits within 1 LU of the EBU R128 broadcast anchor (-23 LUFS). It does not rewrite the file. ffmpeg must be on PATH. Import a shrunk wav under `/ExampleProject`. Cooked size follows channel count and sample rate; UEFN stores 16-bit PCM before compression.

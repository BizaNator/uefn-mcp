---
name: uefn-audio-optimize
description: Shrink audio before UEFN import and measure integrated LUFS. Use before inventing audio optimization. Playbook is hosted get_skill('uefn-audio-optimize'). CLIENT tools optimize_audio and measure_audio_loudness.
---

# Optimize imported audio

**When to use:** before shrinking a file you will import.

Child of `get_skill('uefn-audio')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-audio-optimize')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT tools:** `enable_toolset('audio')` then `analyze_audio`, `optimize_audio` or `measure_audio_loudness` (`client/audio_convert.py`). `analyze_audio` is read only: edge silence and silent gaps, stereo that is really mono, a repeat period that can become a loop, content bandwidth against the sample rate, bit depth, each with estimated cooked bytes saved, plus `apply` (the `optimize_audio` arguments for every fix at once: `trimSilence`, `loopSeconds`, `mono`, `sampleRate`, `bitDepth`). Studio setting `auto_optimize` (from `project_identify` or `studio_settings`): false, missing or unknown (no project, no studio, an error) means show the recommendations and wait; only true means run `optimize_audio` with `apply` to a new file, then re-import. A found loop is a hint: confirm by ear, then set Looping on the Sound Wave or MetaSound. `measure_audio_loudness` reports `input_i` (integrated LUFS) and true peak, and whether that sits within 1 LU of the EBU R128 broadcast anchor (-23 LUFS). It does not rewrite the file. ffmpeg must be on PATH. Import a shrunk wav under `/ExampleProject`. Cooked size follows channel count and sample rate; UEFN stores 16-bit PCM before compression.

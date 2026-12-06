---
name: uefn-voice-lines
description: Use when a private edit session should play one spoken line into a named virtual-cable playback device. Hosted playbook is get_skill('uefn-voice-lines').
---

# Spoken lines into a named playback device

**When to use:** a private mic test, or a draft spoken line that should reach the game as microphone input.

Call `list_skills` / `get_skill('uefn-voice-lines')`. Routing is `get_skill('uefn-audio-routing')`. Finished recordings are `get_skill('uefn-recording')`. Do not invent parallel flows.

**CLIENT tools:** `enable_toolset('playtest')`, then `list_audio_devices` and `play_clip_to_virtual_mic`. The playback device name is required. These tools install nothing, leave the default playback device and the game microphone unchanged, record nothing, and press no keys.

This client cannot detect a live public party voice channel. Use a private edit session.

Contract: `docs/VOICE-MIC.md`.

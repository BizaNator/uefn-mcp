---
name: uefn-voice-loop-test
description: Use when a feature listens to the player's microphone or speaks back and has to be tested without a person talking. Hosted playbook is get_skill('uefn-voice-loop-test').
---

# Test voice in and voice out

**When to use:** a persona, a voice command, or voice chat needs a known line fed into the game microphone, with the input side and the output side both recorded and compared.

Call `list_skills` / `get_skill('uefn-voice-loop-test')`. Making the line is `get_skill('uefn-voice-lines')`. Routing is `get_skill('uefn-audio-routing')`. The report is `get_skill('uefn-reports')`, kind `voice_loop`. Do not invent parallel flows.

**CLIENT tools:** `enable_toolset('playtest')`, then `list_audio_devices`. When no VB-Audio Virtual Cable is listed, `install_virtual_audio_cable` downloads the vendor driver pack, checks that the installer is validly signed by VB-Audio's publisher, and runs it elevated (one Windows administrator prompt). The install, its administrator prompt, and any restart belong to whoever runs that host. `reboot_required: true` means the devices appear after a restart, which is theirs to do or allow. Then `check_virtual_mic_loopback` and `play_clip_to_virtual_mic`. Record both ends with `start_recording` and `voice_device` set to the cable's capture name (`CABLE Output (VB-Audio Virtual Cable)`): what the game heard is on track `voice_in`, what the game played is on track `game`. `install_recorder` sets the recorder up once per machine.

The tools change no default device, microphone, or game setting and press no keys. This client cannot detect a live public party voice channel. Use a private edit session.

Contracts: `docs/VOICE-MIC.md`, `docs/RECORDER.md`.

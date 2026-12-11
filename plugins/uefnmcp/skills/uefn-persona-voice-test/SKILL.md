---
name: uefn-persona-voice-test
description: Use when an LLM persona has to be tested by talking to it, with its structured result and in-game behavior checked against each spoken line. Hosted playbook is get_skill('uefn-persona-voice-test').
---

# Test a persona by talking to it

**When to use:** a persona built on Epic's `persona_component` needs known lines said to it by a generated voice, turn by turn, and each reply checked: did it hear the line, answer, return the structured output the line calls for, and do what the game should do.

Call `list_skills` / `get_skill('uefn-persona-voice-test')`. The audio path is `get_skill('uefn-voice-loop-test')`, the persona itself is `get_skill('uefn-persona-production')`, and the report is `get_skill('uefn-reports')`, kind `voice_loop` with its `persona` block. Do not invent parallel flows.

**Windows only.** The voice cable, the clip tools, and the recorder run on the Windows PC with the editor session and the Fortnite client. On any other system `list_audio_devices` answers `unsupported_platform`. An agent with no Windows machine sends the run to one that has it.

**CLIENT tools:** `enable_toolset('playtest')`, then `list_audio_devices`, `check_virtual_mic_loopback`, `play_clip_to_virtual_mic`, and `start_recording` / `stop_recording` with `voice_device` set to the cable's capture name. The lines come from the hosted `generate_voice`. Nothing here turns the persona's spoken reply into text: its words are checked by a person on a review card, and the machine checks read the log markers the hosted playbook's Verse probe prints.

Use a private edit session and a generated voice, never a recording of a real person.

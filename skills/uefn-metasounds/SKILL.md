---
name: uefn-metasounds
description: Create and repair UEFN MetaSound presets through uefn-mcp, choose finite or looping Epic parents, override wave arrays and exposed inputs, and verify saved presets and playback.
---

# MetaSound presets

Part of [UEFN audio](../uefn-audio/SKILL.md). UEFN supports presets of exposed Epic sources, not arbitrary authored graphs. Python can build/save a graph that subsequently fails Valkyrie with **MetaSound must be a preset**. Stock Unreal authoring does not establish shipping legality.

[Epic's UEFN guide](https://dev.epicgames.com/documentation/en-us/fortnite/metasounds-in-uefn): Epic > Audio > MetaSounds > Sources exposes MSS Play Random Oneshot and MSS Play Random Loop. Right-click Create MetaSound Source Preset, save under the island mount, then Override Inherited Default for waves and parameters.

Select one-shot for finite UI clicks; do not copy a looping vehicle preset for convenience. Continuous engines use a loop parent and an explicit Play/Stop lifecycle. Inspect actual parent paths, input names, types and units; do not transfer numeric assumptions between templates.

Read [native recipe and evidence](references/NATIVE_PRESETS.md), then use [preset_audio.py](scripts/preset_audio.py) with an explicit manifest. It inspects wave/input existence, creates a source preset or converts an existing asset in place, assigns Sounds and floats, reads back preset parent/wave and saves only affected assets. Conversion replaces the authored graph and its interface. Before APPLY, verify all target classes, dirty/open ownership, current graphs, referencers and input types; preserve preimage bytes/current overrides. Recompile consumers if interfaces change. Partial writes are possible: retain receipts and inspect saved state before retrying.

Never forge preset flags, copy raw stock packages containing /Game references, or edit generated Verse asset digests. Validate with the registered Valkyrie MetaSound validator, then full session cook; builder success/compile alone is insufficient.

Presets inherit SoundBase and work with audio devices. Private UI uses an Audio Player configured Heard by Instigator / Instigating Player, autoplay off, attenuation/spatialization off, with Play(Agent)/Stop(Agent). Inspect actual options. A sound_component Play() has no player argument; attachment to a player does not prove privacy.

Vehicle Scene Graph playback uses concrete generated preset classes, the current digest's exact input names/types, and AutoPlay false when needed. Stop horns/loops on teardown. New asset references require full content cook, not only Verse hot push. Cancel UI cues on Back/retry/replacement/departure and avoid duplicate/late rhythmic cues. Audio should not change scoring deadlines.

Listen for finite completion, no autoplay, clean Stop/reopen, spatial behavior and correct audience; use two players to establish private delivery. Keep vehicle profiles and game-specific cue timing beside their systems.

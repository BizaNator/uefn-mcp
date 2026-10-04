---
name: uefn-audio-attenuation
description: Configure and verify distance attenuation and spatialization for UEFN world audio and MetaSound presets, using local editor property readback and listening tests.
---

# Distance attenuation

Part of [UEFN audio](../uefn-audio/SKILL.md). Attenuation changes loudness with distance; spatialization changes perceived direction. Flat private UI generally disables both. World engines/horns/ambience need explicit near/far ranges.

The vehicle skill records owner listening for its single-pair workflow (CL7839; [provenance](references/VEHICLE_PROVENANCE.json)), not a new test in this task: create SoundAttenuation with SoundAttenuationFactory, read its attenuation struct, set attenuate/spatialize true, attenuation_shape SPHERE, attenuation_shape_extents Vector(inner_radius_cm,0,0), and falloff_distance in cm. Set the edited struct back, then assign the preset's attenuation_settings. Save exactly those packages. Inspect current editor properties before adapting this recipe. The vehicle per-class batch was documented as untested; it does not prove generic batch automation.

Choose measured gameplay distances. Inner radius and outer falloff differ; curves and spatial settings affect listening. Separate preset/attenuation pairs can serve classes with different ranges. The proven vehicle route controls pitch/volume via Verse, not runtime attenuation edits.

Inspect the complete wave/preset/device-or-component/transform chain. An unassigned attenuation asset has no effect; device overrides may supersede it. Read back effective assignment/options, validate dependencies, cook, then listen inside the near radius, through falloff and beyond it, from multiple directions. Repeat with a second listener and simultaneous sources. Property readback alone does not prove audibility.

[Epic Sound Attenuation](https://dev.epicgames.com/documentation/en-us/unreal-engine/sound-attenuation-in-unreal-engine) describes the engine model. Verify UEFN exposure/legality in the actual install before using general Unreal features.

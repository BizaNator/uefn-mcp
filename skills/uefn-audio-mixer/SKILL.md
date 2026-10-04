---
name: uefn-audio-mixer
description: Set up UEFN Control Buses, Control Bus Mixes and Audio Mixer devices for category volumes, ducking and player mixes, with routing and audible release checks.
---

# Control Buses and Audio Mixer

Part of [UEFN audio](../uefn-audio/SKILL.md). Follow [Epic's Audio Mixer device guide](https://dev.epicgames.com/documentation/fortnite/using-audio-mixer-devices-in-unreal-editor-for-fortnite?lang=en-US). This base provides the documented editor workflow; native bus/mix automation has not been exercised here.

Create a Control Bus under Audio > Modulation and set its Parameter to Volume. On each custom SoundWave set Modulation > Volume Routing to Override, enable Modulate, then add buses to Volume Modulators. Confirm that the wave actually used by the preset is routed. Epic documents waves/cues; listen through the selected MetaSound to verify effective routing.

Create a Control Bus Mix with stages for Bus, Value, Attack Time and Release Time. Assign the mix to an Audio Mixer device. Direct event bindings can Activate Mix/Deactivate Mix. Verse also exposes mix activation and player registration/unregistration; inspect the installed audio_mixer_device digest for exact signatures. Match listener/audience options to intent and clean up on departure/teardown. Avoid unregister-all for a private listener transition.

Built-in categories include global, ambient, footsteps, impacts, music, Patchwork, vehicles and vehicle engines. Choose categories deliberately; global affects unrelated audio. Inspect available assets instead of guessing package names from display labels. Mix gain and distance attenuation are separate stages.

Listen to baseline, attack, target value, deactivation/release, overlapping activation and round/session restart. For private mixes test two listeners independently. Capture assignments, wave routing and lifecycle evidence; validate/save exact bus/mix/wave/device packages, then cook. The MetaSound repair receipt does not establish mixer runtime behavior.

Future agents can add reflected native creation/readback and device binding recipes after target-version testing. Keep API, cook and listening evidence separate.

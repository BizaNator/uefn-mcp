# Play a clip into one named playback device

`list_audio_devices` and `play_clip_to_virtual_mic` are in the `playtest` toolset.
They stay hidden until `enable_toolset` with id `playtest`.

Windows is the supported host. The player is `client/play-to-device.ps1`, which uses
the built-in Windows media player in shared mode. Other operating systems return
`unsupported_platform` and play nothing.

`list_audio_devices` returns playback and capture names. `play_clip_to_virtual_mic`
plays to exactly one playback name the caller supplies. There is no default.
`CABLE Input (VB-Audio Virtual Cable)` is the usual playback side of that cable.
A name that is not a playback device returns `device_not_found` plus the names
the tool can see, and nothing is played.

`source` is one of:

- a `clip_id` such as `vc_01HXYZTEST`, resolved by the hosted `get_voice_clip` tool
- an `https` URL on the configured uefnmcp host
- a `.wav` path inside the workspace (`UEFN_PROJECT_PATH`, otherwise the process directory)

Hosted bytes are downloaded with the existing hosted sign-in. The key is not
written to the tool result or a log. Redirects are refused. `gain_db` is -12 to
+6 and defaults to 0. Sample values are clamped to 16-bit PCM. `wait` defaults
to true and the result then includes real `started_at` and `ended_at` timestamps
plus `duration_ms`, so a caller can line them up with a game log.

The tools install nothing, do not change the Windows default playback device,
microphone selection, or game settings, do not record, and do not press keys.
Talk keys stay with the existing screen-control tools.

This client cannot detect a live public party voice channel. Use a private edit session.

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

- a `clip_id` from `generate_voice`, `vc_` plus 26 RFC 4648 base32 characters (`A-Z` and `2-7`, including `I` and `U`), fetched from `https://shots.uefnmcp.com/voice/<clip_id>.wav`. `vc_2QBXKQ3FFWKGSWS6PR7E35PU4I` is a live id. Any other id returns `invalid_clip_id`
- an `https` URL whose host is the configured uefnmcp host or `shots.` plus that host, whose path is `/voice/<name>.wav`, with no credentials
- a `.wav` path inside the workspace (`UEFN_PROJECT_PATH`, otherwise the process directory)

The clip GET sends no authorization header. A 404 returns `clip_not_found` and plays nothing. A redirect is followed only when the next URL is still an allowed `/voice/` wav. A redirect off those hosts, including a look-alike such as `shots.uefnmcp.com.evil.test`, is refused. `gain_db` is -12 to
+6 and defaults to 0. Sample values are clamped to 16-bit PCM. `wait` defaults
to true. A clip that finishes is `played: true` and includes real `started_at`
and `ended_at` timestamps plus `duration_ms`, so a caller can line them up with
a game log. A media failure is `playback_failed`. When the deadline arrives
while playback is still playing, the result is `playback_timeout`. When it is
still opening or buffering, including a buffering stall after playback has
started, the result is `playback_stalled`. Those results are `played: false`
and have no end time.

The tools install nothing, do not change the Windows default playback device,
microphone selection, or game settings, do not record, and do not press keys.
Talk keys stay with the existing screen-control tools.

This client cannot detect a live public party voice channel. Use a private edit session.

## Check the named cable with a synthetic signal

On the local Windows stdio client, enable `playtest`, run `list_audio_devices`,
and call `check_virtual_mic_loopback` with both exact endpoint names.

```json
{
  "playback_device": "CABLE Input (VB-Audio Virtual Cable)",
  "capture_device": "CABLE Output (VB-Audio Virtual Cable)"
}
```

If Windows lists `CABLE In 16 Ch (VB-Audio Virtual Cable)` or
`Speakers (VB-Audio Virtual Cable)` instead, use that exact playback name and
the same `CABLE Output` capture name.
The probe needs an existing, idle VB-Audio Virtual Cable and a
DirectShow-capable FFmpeg. Close game and voice sessions before running it.
The probe selects the unique named cable output from DirectShow's device list
and checks for a quiet pre-roll before playing a 2.6-second low-volume three-tone signal
through the existing player. It keeps up to 12 seconds of the cable signal
in memory and returns only the detection result. Windows and DirectShow must
both report a unique endpoint. The final Windows playback lookup checks the
same render endpoint ID. The probe and the in-process playback tool share one
slot. [FFmpeg DirectShow device documentation](https://ffmpeg.org/ffmpeg-devices.html#dshow)

Success confirms that the test signal crossed the named cable on that host.
The game's selected microphone and persona workflow need their own witness.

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

These two tools install nothing (the installer is `install_virtual_audio_cable`, below), do not change the Windows default playback device,
microphone selection, or game settings, do not record, and do not press keys.
Talk keys stay with the existing screen-control tools.

This client cannot detect a live public party voice channel. Use a private edit session.

To record both ends of a voice test, call `start_recording` with `voice_device`
set to the cable's capture name. What the game heard is then on track
`voice_in` and what the game played is on track `game`. See
[the recorder contract](RECORDER.md).

## Install the cable when it is missing

`install_virtual_audio_cable` is in the `playtest` toolset on the local Windows
stdio client. It is not registered on the LAN server.

It first runs the same device list as `list_audio_devices`. When a playback name
ends in `(VB-Audio Virtual Cable)` and `CABLE Output (VB-Audio Virtual Cable)`
is a capture name, it returns `already_present: true` and does nothing else.

Otherwise it:

1. Downloads the driver pack from `https://download.vb-audio.com/Download_CABLE/`.
   The default is `VBCABLE_Driver_Pack46.zip`. `pack_url` or
   `UEFN_VBCABLE_PACK_URL` selects a newer pack on that same host and folder.
   Any other host, a query string, or credentials return `invalid_pack_url`.
   The pack is at most 16 MiB and must be a zip.
2. Extracts it to a temporary folder and finds `VBCABLE_Setup_x64.exe`.
3. Reads the installer's Authenticode signature. Anything other than `Valid`
   returns `signature_invalid` and nothing is run. A valid signature must also
   name VB-Audio's publisher as the certificate's organization (`O=`), the one
   on driver pack 46. Any other signer returns `signer_unexpected` and nothing
   is run. The signer is returned as `signer`.
4. Runs the installer elevated with `-i -h`. Windows shows one administrator
   prompt. Declining it returns `elevation_declined`. Windows can also show
   its own driver trust prompt on a first install.
5. Lists devices again for about 20 seconds. `devices_visible: true` returns
   the two names. Otherwise `reboot_required: true`: the devices appear
   after a Windows restart. The tool never restarts the host. A restart is
   for whoever runs that host to do or allow. Call `list_audio_devices`
   after it. VB-Audio recommends a restart after installing either way.

`dry_run: true` returns the URL, installer name and arguments, and downloads
nothing. Only a 64-bit Windows host is supported (`unsupported_platform`,
`unsupported_architecture`). One install runs at a time
(`install_in_progress`). Other failures are `download_failed`,
`extract_failed`, `installer_not_found`, `signature_check_failed`, and
`installer_failed` with `exit_code`. The temporary folder is removed in every
case.

The tool changes no default device, microphone, or game setting. VB-CABLE is
donationware from VB-Audio; the pack is fetched from the vendor on that host
and is not bundled with this client. The `-i -h` switches are the ones common
package scripts use and are not documented by the vendor. The first run on a
real host is the witness for them.

## Check the named cable with a synthetic signal

On the local Windows stdio client, enable `playtest`, run `list_audio_devices`,
and call `check_virtual_mic_loopback` with both exact endpoint names.

```json
{
  "playback_device": "CABLE Input (VB-Audio Virtual Cable)",
  "capture_device": "CABLE Output (VB-Audio Virtual Cable)"
}
```

If Windows lists `Speakers (VB-Audio Virtual Cable)` instead, use that exact
playback name and the same `CABLE Output` capture name. Driver pack 46 on
Windows 11 lists both `CABLE In 16 Ch (VB-Audio Virtual Cable)` and
`Speakers (VB-Audio Virtual Cable)`: a clip did not start on the 16-channel
endpoint there and did on `Speakers`, and the loopback probe passed with
`Speakers`. `install_virtual_audio_cable` reports `CABLE Input`, then
`Speakers`, before any other cable endpoint.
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

# Check a finalized recording locally

`check_clip` is a stdio-only tool in the `playtest` toolset. Default
visibility leaves it disabled until `enable_toolset` with id `playtest`.
The LAN server and any build created without `localClipInspection` list
`check_clip`, `record_playtest_clip`, and `share_playtest_clip` under `missing`
when enabling `playtest`. The recording playbook is `get_skill('uefn-recording')`.

## Record a Windows playtest window

Run the local stdio client in the logged-on desktop session with the window
capture bridge available, Python 3, FFmpeg with `libx264`, and ffprobe. The
client uses PATH by default. `UEFN_CU_PYTHON`, `UEFN_PLAYTEST_FFMPEG`, and
`UEFN_PLAYTEST_FFPROBE` select installed executables when needed.

Get the selected `window` identity from `capture_playtest_frame` for `fortnite`
or `uefn`. Pass its `hwnd` and, when available, its `pid` and `process_started`
to `record_playtest_clip`.

```json
{
  "source": "uefn",
  "window": { "hwnd": "8104", "pid": 82, "process_started": "134006034000000000" },
  "durationSeconds": 30,
  "poster": true
}
```

The duration defaults to 30 seconds and accepts 2–120 seconds. When the
private recorder is installed (`install_recorder`), the clip records through
it, held to the exact window: an H.264 MP4 with AAC audio, the mix first, then
the game's own sound, then `voice_in`. Pass `voice_device` for a voice test.
The result names the tracks and their levels in `audio`, and keeps the MKV
original. The details are in [RECORDER.md](RECORDER.md#short-clips).

Without the recorder, the client records video only in a local H.264 MP4 and
says why in `audio: { recorded: false, code, note }`. It verifies the selected
window while capturing, and checks the finalized file. The capture process uses
Win32 `PrintWindow` and leaves focus and application lifecycle alone. A changed
window or interrupted capture discards the unfinished clip. `check_clip` can
recheck this recording with `allowVideoOnly: true`.

Either way it returns the local path, measured duration, bytes, SHA-256, and
the check result. A requested poster is a local JPEG with its own path, size,
and SHA-256.
Allow up to five minutes in the caller for a 120-second recording, including
capture startup, decode checks, and optional poster generation.

For private run evidence, call `upload_playtest_evidence` with `kind: "video"`,
the clip `path` and `sha256`, and the same `org_id`, `project_id`, `run_id`, and
`client_id` as the run. It checks the exact MP4 again and returns a private
evidence ID. Mix loudness findings are kept in that check and do not refuse
the upload: a quiet game is still evidence. An explicit `share_playtest_clip` call creates a public share. It
accepts `path`, `sha256`, `project_id`, optional `org_id`, and `studio_gallery`.
To attach the recording's poster, pass its `poster_path` and `poster_sha256`.
The client creates the video share first and uses that share ID for the poster
update. The receipt includes `video_url` and `playback_url` for the MP4 and
`poster_url` for the image. A `poster_error` leaves the existing share and its
generic poster available. If the receipt has `studio_error`, use its existing
share ID to retry gallery filing. Both upload actions require the corresponding
hosted video endpoint. Recording and checking are local.

## Inspect a finalized clip

It runs when `ffmpeg` and `ffprobe` are on the client PATH. It takes a local
MP4, MOV, MKV or WebM. Let the recorder finish before calling it. Audio track
ordinals start at zero and count only audio streams. The final mix defaults to
audio track zero. Declare each stem that must have signal. `allowVideoOnly`
permits a playtest recording with zero audio streams. A declared stem still
requires a matching audio stream.

```json
{
  "path": "/recordings/session.mp4",
  "profile": "playtest",
  "finalMixTrack": 0,
  "stems": [{"track": 1, "name": "game"}, {"track": 2, "name": "voice"}],
  "evidence": true
}
```

| Profile | Strict delivery dimensions | Maximum length | Integrated mix |
| --- | --- | --- | --- |
| playtest | Displayed landscape, at least 1280×720 | 60 minutes | −30 to −10 LUFS |
| social_vertical | Exactly 1080×1920 displayed | 3 minutes | −20 to −12 LUFS |
| trailer | Displayed landscape, at least 1280×720 | 10 minutes | −24 to −12 LUFS |

By default, lower resolution is reported in `advisories` and does not fail an otherwise valid capture. Pass `"strictDimensions": true` to enforce the selected profile’s delivery dimensions.

Social captures require displayed portrait 9:16, regardless of resolution. They require H.264 with yuv420p and AAC audio at 48 kHz on every
audio track. Average and nominal frame rates must match one of 30, 60,
30000/1001 or 60000/1001 fps. Playtest and trailer require displayed landscape. Unsupported display transforms leave orientation unverified.
Playtest and trailer accept 24–120 fps.

All profiles expect square pixels, at least two seconds of media,
at most −1 dBTP mix true peak, and a peak above −60 dBFS on each declared stem.
The checker reports full-frame black, dark, and frozen intervals of about one
second or longer. Intentional holds, fades, and dark scenes can still trigger
findings. A reviewer should inspect the returned time ranges.

`PASS` means the measurements completed and met the selected profile. `FAIL`
indicates a measured violation. `INDETERMINATE` means the inspection could not
finish, for example because the file changed, decoding failed, a tool was
missing, or the two-minute inspection budget expired. Recheck after fixing
that condition. A contact sheet is an optional eight-frame local JPEG for
human HUD and debug review. The client does not assess HUD content or upload
the clip or sheet. Delete the sheet's temporary directory when finished.

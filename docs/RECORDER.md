# Private recorder

`install_recorder`, `start_recording`, `stop_recording`, and `recording_status`
record a playtest take with sound. They are in the `playtest` toolset on the
local Windows stdio client. The LAN server does not register them and lists
them under `missing`.

`record_playtest_clip` stays the short, picture-only capture (2 to 120
seconds). Use the recorder when a take needs sound or runs longer.

## What it is

The recorder is the official OBS Studio release, unchanged. `install_recorder`
downloads one pinned zip from `github.com/obsproject/obs-studio`, checks its
SHA-256 against the value in `src/portable-recorder.js`, and unpacks it into
this client's own folder:

```
%LOCALAPPDATA%\uefn-mcp\recorder\
  obs-<version>\        OBS Studio, its settings, and a marker file
  takes\                recordings (default)
  state.json            process id and control port of the running recorder
```

`UEFN_RECORDER_DIR` moves that root. The download is about 236 MB and the
unpacked folder about 620 MB. Nothing from OBS is stored in this repository.
There is no installer, no administrator prompt, no driver, no service, no
registry entry, and no Start menu entry. Deleting the folder removes it.

A zip with any other checksum is never unpacked (`checksum_mismatch`). A new
OBS version is a client update that changes the version and the checksum
together.

## Why it cannot conflict with an installed OBS

- It starts with `--portable`. In that mode OBS keeps every setting, profile,
  scene, and log under `obs-<version>\config\obs-studio`. The installed OBS's
  `%APPDATA%\obs-studio` is not read and not written.
- It starts with `--multi`, so it runs beside an OBS that is already open and
  asks nothing.
- It has its own profile and scene collection, both named `UEFNMCP`.
- Its control server uses a free port and a new random password at every start.
  The password is written only to the recorder's own settings file and is never
  returned by a tool.
- A close targets one process: the process id this client started, and only
  while that process's image path is the recorder's own `obs64.exe`. Another
  OBS is never closed, and no OBS is closed by name.

## What a take is

| Part | How |
|---|---|
| Picture | The Fortnite client window (`source: "fortnite"`, default) or the UEFN editor window (`source: "uefn"`), by Windows Graphics Capture. Nothing is injected into the game. The frame is 1280x720 by default, `1080p`, or `portrait` (1080x1920). |
| Track 1 `game` | That application's own sound, by per-application audio capture. |
| Track 2 `voice_in` | The capture device named in `voice_device`, such as `CABLE Output (VB-Audio Virtual Cable)`. Silent when no device is named. |
| Track 3 `mix` | Tracks 1 and 2 together. |

No desktop sound and no default microphone are recorded. A music player, a
call, or a notification on the same machine is not in the take.

OBS writes an MKV, which survives a crash. `stop_recording` then writes an MP4
viewing copy next to it by stream copy (FFmpeg on `PATH` or
`UEFN_PLAYTEST_FFMPEG`; nothing is re-encoded). The MP4 has `mix` as its first
audio stream, so a browser plays everything by default, then `game`, then
`voice_in`.

## Calls

1. `install_recorder` once per machine. `dry_run: true` returns the URL,
   checksum, and folder and downloads nothing. A long download returns
   `installed: false` with `state` and `bytes_done`: call again to follow it.
   `zip_path` uses a copy of the same zip already on the machine.
2. `start_recording`. Returns `film_started_at` (UTC), `tracks`,
   `voice_device`, and `window_title`. The recorder starts hidden in the system
   tray. `max_minutes` (default 30) stops the take by itself while this client
   is running.
3. `stop_recording`. Returns `source_path` (MKV), `path` (the MP4 when it was
   written), `bytes`, `duration_ms`, `audio_streams`, and `check_clip`: the
   arguments to pass to `check_clip` for this file. A file over the 100 MB
   limit of `upload_playtest_evidence` has `over_upload_limit: true`. The
   recorder is closed unless `keep_open` is true.
4. `recording_status` reads whether the recorder is installed, running, and
   recording. It starts nothing.

## Results that stop a take

| Code | Meaning |
|---|---|
| `recorder_not_installed` | Call `install_recorder` first. |
| `window_not_found` | No open window of that application. Start it and leave it un-minimized. |
| `capture_not_ready` | The window gives no picture, usually because it is minimized. |
| `app_audio_not_found` | OBS does not list the application as a sound source yet. |
| `app_audio_unavailable` | Windows is older than Windows 10 version 2004. |
| `voice_device_not_found` | `voice_device` is not a capture name from `list_audio_devices`. |
| `already_recording` | A take is running. Call `stop_recording`. |
| `low_disk_space` | Less than 2 GB is free where takes are saved. |
| `recorder_did_not_start` | OBS did not answer within a minute. A missing Microsoft Visual C++ 2015-2022 x64 runtime is the usual cause. |
| `record_did_not_start` | OBS refused the recording. The recorder is closed again. |
| `node_too_old` | This Node.js has no built-in WebSocket client. The recorder needs Node.js 22 or later. |

Install results are `download_failed`, `zip_unreadable`, `checksum_mismatch`,
`unpack_failed`, `unpack_incomplete`, `network_folder`, `invalid_zip_path`,
`unsupported_platform`, and `unsupported_architecture`.

## What the person at the machine can see

- An OBS icon in the system tray while the recorder runs.
- Windows can ask once whether OBS Studio may accept network connections,
  because the OBS control server listens on the machine's network addresses.
  Either answer works: this client connects from the same machine. Cancel
  keeps other machines out.

The recorder changes no Windows default device, no microphone selection, and
no game setting, and presses no keys.

# Private recorder

`install_recorder`, `start_recording`, `stop_recording`, and `recording_status`
record a playtest take with sound. They are in the `playtest` toolset on the
local Windows stdio client. The LAN server does not register them and lists
them under `missing`.

`record_playtest_clip` (2 to 120 seconds) records through this recorder when
it is installed, so a short clip has sound too: see "Short clips" below. Use
`start_recording` and `stop_recording` for a longer take, or one that spans
several steps.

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

The codecs are fixed by the recorder's own profile: video is H.264 (`obs_x264`,
yuv420p) and every audio track is AAC from FFmpeg's encoder (`ffmpeg_aac`), on
every machine. OBS would otherwise pick Apple's or Fraunhofer's AAC when those
libraries happen to be installed. The MP4 copy is written with its index at the
front (`+faststart`), so it plays and uploads as a finished file. `timeline`
reports the codecs ffprobe reads from each file: check them before an upload
that needs H.264 and AAC.

## Calls

1. `install_recorder` once per machine. `dry_run: true` returns the URL,
   checksum, and folder and downloads nothing. A long download returns
   `installed: false` with `state` and `bytes_done`: call again to follow it.
   `zip_path` uses a copy of the same zip already on the machine.
2. `start_recording`. Returns `take_id`, `film_started_at` (UTC, an
   estimate: see "Take timeline"), `film_start`, `clock`, `tracks`,
   `voice_device`, and `window_title`. The recorder starts hidden in the system
   tray. `max_minutes` (default 30) stops the take by itself while this client
   is running. That stop names the take, so it never stops a take that another
   call or client started later. When another recorder call is running at that
   moment, the stop is tried again every 30 seconds.
3. `stop_recording`. Returns `take_id`, `source_path` (MKV), `path` (the MP4
   when it was written), `sha256` of `path`, `bytes`, `duration_ms`,
   `timeline`, `audio_streams`, and `check_clip`: the arguments to pass to
   `check_clip` for this file. A file over the 100 MB limit of
   `upload_playtest_evidence` has `over_upload_limit: true`. The recorder is
   closed unless `keep_open` is true. With `take_id` it stops only that take:
   when another take is being recorded it returns `take_mismatch` and leaves
   that take, its `max_minutes` limit, the recorder and its state as they are.
   When no take is being recorded it returns `not_recording` and changes
   nothing, so a recorder another call kept open stays open.

   `still_at_ms` also writes one JPEG next to the MKV (`<take>.still.jpg`):
   the first frame at or after that many milliseconds from the take's first
   frame, decoded from the MKV, for a report still or a thumbnail. `still`
   returns its `path`, `content_type` (`image/jpeg`), `bytes`, and `sha256`;
   the timeline has its measured frame time. When no still can be written,
   `still_note` says why (no FFmpeg, no measured first frame, or no frame at
   or after that time) and the take is unchanged.
4. `recording_status` reads whether the recorder is installed, running, and
   recording, and `last_take` (`take_id`, `path`, `sha256`, `timeline`) of the
   last stopped take, including one stopped by `max_minutes`. It starts
   nothing.

Several clients on one PC (two agents, say) share the recorder folder and the
recorder. `start_recording` and `stop_recording` take a lock in
`<recorder folder>/locks` first, so one start or stop runs at a time across all
of them, and the take a stop checks is read while it holds that lock. A call
that finds the lock held returns `recorder_busy` with `holder` (process id,
call, since when); call again in a moment. A lock whose process has ended is
passed over, never deleted, so a client that crashed cannot block the
recorder.

A recorder that is alive but does not answer within 15 seconds (a heavy game
session can slow it) is never closed or replaced while a take was started:
`start_recording` and `stop_recording` return `recorder_unresponsive` with the
`take`, and `recording_status` returns `responsive: false`. Call again in a
moment. Closing the recorder from its tray icon ends that take. A recorder
that does not answer and has no take is closed and started again by
`start_recording`.

## Take timeline

`stop_recording` returns `timeline` (schema `uefnmcp.take_timeline/1`). It
names files by role and SHA-256 only: no path, no file name, and no
credential.

| Field | What it is | Measured or estimated |
|---|---|---|
| `take_id` | A random id made at `start_recording`, the same in the start result, `recording_status`, the stop result, and `last_take`. | Fixed |
| `clock` | `host_id` (a random id kept in the recorder folder, never a machine or user name), `monotonic` (`hrtime_ns`), and `monotonic_zero_utc`. Two monotonic readings compare only when `host_id` matches and `monotonic_zero_utc` agrees. The id is created once by the shared initializer in `src/host-clock.js`, so the recorder and the playtest runner starting together on an empty folder get the same id. A damaged `host-id` file is repaired by one caller only, under a `host-id.repair` lock; a lock left by a repair that did not finish is never taken over, and the call fails with `host_id_repair_locked` until that file is deleted. | Fixed |
| `film_start` | `utc` and `monotonic_ns` of the first frame, `method` `obs_output_duration`, `estimate: true`, `uncertainty_ms`, `observed` (the reply that first showed the take running: its UTC, monotonic reading, OBS's `output_duration_ms`, and `round_trip_ms`), and `source_pts_ms`, the MKV's first video timestamp that `utc` belongs to. | Estimated |
| `source` | The MKV: `sha256`, `bytes`, `first_presented_pts_ms` (first decoded video frame), `video_start_ms`, `container_start_ms` (the earliest stream's start, which FFmpeg's input seek counts from), `duration_ms` (ffprobe's container duration, from the file's own time zero), and `video_span_ms`: `[start, end)` of the video in the file's own timestamps, from the first frame to the end of the final frame. `video_span_ms` is `null` when either end was not measured. | Measured |
| `source.codecs` | `video` (`codec`, `pixel_format`, `width`, `height` of the first video stream) and `audio` (the codec of each audio stream in file order), as ffprobe reads them. | Measured |
| `derivatives[]` (`mp4_copy`) | The MP4 copy, with the same fields and `codecs`, plus `source_offset_ms` (a time in the copy plus this is the same frame in the MKV) and `source_interval_ms` (the part of the MKV the copy covers, `[start, end)`). Absent when no MP4 was written. | Measured |
| `derivatives[]` (`still`) | The JPEG from `still_at_ms`: `sha256`, `bytes`, `film_ms` (the time asked, from the take's first frame), `source_pts_ms` (the MKV timestamp of the frame written, as FFmpeg reports it), and `film_pts_ms` (that frame's time from the take's first frame). `film_pts_ms` is at or after `film_ms` by less than one frame time. Its UTC is `film_start.utc + film_pts_ms`. | Measured |

How the start is estimated: OBS reports how long the take has run, as frames
written times the frame time. That length is taken from the middle of the
request that first saw the take running. `uncertainty_ms` is half that
request's round trip plus one frame. OBS counts a frame after the encoder takes
it, so the first frame can be earlier by the encoder delay, which
`uncertainty_ms` leaves out. A visible marker found in the film measures the
residual: put the marker's UTC or monotonic time next to the frame it is seen
on, and record the difference from the estimate as the alignment residual.

Audio can run past the video. `duration_ms` and `source_interval_ms` cover the
whole file, sound included. A visual seek, a still, or a thumbnail belongs
inside that file's `video_span_ms`: past its end there is no frame, and
`still_at_ms` there returns `still_note` (no frame at or after that time).

The MKV keeps the original timebase and is never changed. The MP4 copy can
start at another time: FFmpeg moves the earliest stream of the copy to zero.
A take whose video starts 400 ms in, with audio 23 ms earlier, has its video
at 23 ms in the copy, so `source_offset_ms` is 377. A frame at 6.000 s of the
MKV is at 5.623 s of the copy. A time in the MP4 maps to UTC as
`film_start.utc + (t - first_presented_pts_ms)` of the MP4.

Evidence ids: `upload_playtest_evidence` returns `evidence.id` and
`evidence.sha256`. The uploaded file is the same file only when that
`evidence.sha256` equals the `sha256` in this timeline. Record the evidence id
next to that file's role in the report. A cut made later is a new derivative:
record its own hash, its interval of the MKV, its first video timestamp, and
its duration the same way.

Without ffprobe (`PATH` or `UEFN_PLAYTEST_FFPROBE`), hashes are still written,
timestamps are `null`, and `probe_note` says why.

Uploads: the recorder uploads nothing and holds no upload address. The MKV
stays on the machine as the original. The MP4 copy is the file to send as video
and the still is the file to send as a picture. An upload address or upload
token is a capability: keep it out of tool arguments that are logged, out of
returned evidence, and out of this timeline. Record only what the upload
returns about the file (its id and its `sha256`) next to that file's role.

## Short clips

`record_playtest_clip` uses the recorder when all of these hold:

- the capture bridge reports the pinned window's full title, and no other
  window of that application has the same title (`title_unique`), so the
  recorder can be held to that one window;
- the recorder is installed and is not already recording a take.

The take is then held to that exact window. Its picture and its sound come from
the window with that whole title, never from another window of the same
application, and a title that names two windows refuses the take
(`window_ambiguous`). OBS finds a window by its title, executable and class,
never by its handle, so the bridge checks the pinned window (handle, process,
start time) right after the recorder picks it, every 5 seconds during the clip,
and at the end: it must still exist, still have that title, and still be the
only window of the application with it. `window_checks` counts them. These
are samples: a title change that comes and goes between two checks is not
seen. A title
that changed (`capture_lapse: "title_changed"`) or that another window took
(`"title_reused"`) makes the clip `capture_unverified`, because the recorder
may then show another window. The clip stops only its own take
(`stop_recording` with its `take_id`): if another call stopped it first, the
clip is incomplete and fails with `take_mismatch` or `not_recording`, and any
other take is left running. When another call or client holds the recorder at
that moment, the clip asks again every second for up to 30 seconds. A recorder
the clip started is closed again; one that was already running stays open. The MP4 copy is cut to the clip length from the start of
the take, so it stays within the upload bounds. The MKV keeps the whole take
and is returned as `original.path`.

The result has `backend: "recorder"`, `take_id`, `timeline`, and `audio`:
`recorded: true`, the audio streams, and `game` (its track, `peak_dbfs`, and
`silent` at or below -60 dBFS). A silent game track is reported in
`audio.note` and does not fail the clip. Mix loudness findings are reported in
`check` and do not fail it either. Any other `check_clip` finding, an
INDETERMINATE check, a window that changed (`window_identity_changed`), or
`capture_unverified` makes `ok` false, and the take is kept. Cancelling the call stops the take and
removes it.

A voice test passes `voice_device`. The device is recorded on `voice_in`, and
the clip fails with `voice_not_recorded` when that track is silent or missing.
A voice test needs the recorder: without it the result is
`voice_test_needs_recorder` and nothing is recorded.

When the recorder cannot take the clip before it starts, the clip is recorded
as before, picture only, with `backend: "printwindow"` and `audio:
{ recorded: false, code, note }`. The codes are `window_title_unavailable` (an
older bridge, or the window is not listed), `window_title_not_unique`,
`recorder_not_installed`, `recorder_busy_with_take`, and any code
`start_recording` returns, such as `window_ambiguous`, `window_not_found`,
`app_audio_not_found`, or `node_too_old`.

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
| `take_mismatch` | `stop_recording` was given a `take_id` that is not the take being recorded. Nothing was stopped. |
| `recorder_busy` | Another start or stop is running, in this client or another one on this PC. `holder` names it. Call again in a moment. |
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

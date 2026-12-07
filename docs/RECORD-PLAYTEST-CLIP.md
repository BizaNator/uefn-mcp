# Record a playtest clip

`record_playtest_clip` is in the `playtest` toolset. It records the Fortnite
or UEFN game window for a bounded time with ffmpeg on Windows, checks the
finished file with `check_clip`, and grabs one poster frame. With
`upload: true` it also publishes the clip as a video share. The longer
recording playbook (OBS, multi-track audio, social cuts) is
`get_skill('uefn-recording')`.

Requirements: Windows, `ffmpeg` and `ffprobe` on PATH (or
`UEFN_PLAYTEST_FFMPEG` / `UEFN_PLAYTEST_FFPROBE`), and the game window open
and not minimized.

## What it does

1. Finds the main window of the target process (`FortniteClient-Win64-Shipping.exe`
   for `fortnite`, the UEFN editor for `uefn`), the same process scope
   `capture_playtest_frame` uses. If more than one window matches, pass
   `window` (`{hwnd}` or `{pid}`) or `window_title`.
2. Records that window with ffmpeg `gdigrab` by title. Nothing is focused,
   raised, moved or closed. The mouse cursor is not drawn. No audio track is
   recorded.
3. Encodes H.264, `yuv420p`, `+faststart` MP4. Odd window sizes are rounded
   down to even dimensions. An existing output file is never overwritten.
4. Runs `check_clip` (profile `playtest`) and grabs one PNG poster frame from
   the clip (at most 1280 px wide).
5. With `upload: true`: checks the size (100 MB cap) and the MP4 `ftyp` box,
   then `POST /mcp-api/shares` with `Content-Type: video/mp4` and an exact
   `Content-Length`, then `PUT /mcp-api/shares/<id>/poster` with the PNG.
   With `run_id`, the same clip is also uploaded as private playtest
   evidence (`kind=video`).

## Arguments

| Argument | Default | Notes |
| --- | --- | --- |
| `source` | `fortnite` | `fortnite` or `uefn`. No desktop capture. |
| `window` | | `{hwnd}` and/or `{pid}` to pick one window. |
| `window_title` | | Exact title, to pick one window. |
| `seconds` | 30 | Clamped to 2–120. |
| `fps` | 30 | Integer 24–60; other values fall back to 30. |
| `output_path` | temp folder | Local `.mp4` path; must not exist. |
| `contact_sheet` | false | Ask `check_clip` for a local contact sheet. |
| `upload` | false | Publish as a video share. |
| `title` `description` `tags` `gallery` `gallery_id` `project_name` | | Same as image shares. |
| `studio_gallery` `org_id` `project_id` | | Also add to a studio gallery (editor role or higher). |
| `pin` | false | Pinned shares do not expire (plan permitting). |
| `run_id` `client_id` | | With `project_id`, also upload as playtest evidence `kind=video`. |

## Result

```json
{
  "ok": true,
  "path": "C:/…/playtest-fortnite-2026-12-07T22-16-42-314Z.mp4",
  "duration_seconds": 30,
  "bytes": 18234567,
  "sha256": "<64 hex>",
  "mime_type": "video/mp4",
  "poster": { "ok": true, "path": "….poster.png", "bytes": 188098, "sha256": "<64 hex>", "width": 1280, "height": 720, "mime_type": "image/png" },
  "window": { "source": "fortnite", "pid": 1234, "hwnd": "656786" },
  "recording": { "requested_seconds": 30, "seconds": 30, "clamped": false, "fps": 30, "started_at": "…", "ended_at": "…", "audio": false },
  "check": { "verdict": "FAIL", "findings": [{ "code": "mix_missing" }], "video": { "codec": "h264", "pixelFormat": "yuv420p" } },
  "video_verdict": "PASS",
  "upload": {
    "ok": true,
    "share": { "id": "…", "media_kind": "video", "url": "…", "video_url": "…", "poster_url": "…", "thumb_url": "…", "page_url": "…", "video_bytes": 18234567, "expires_at": "…", "studio": null, "studio_error": null },
    "poster": { "ok": true, "id": "…", "poster": "client" },
    "evidence": { "ok": true, "id": "…", "sha256": "<64 hex>", "revision": 3 }
  }
}
```

`check` is the unmodified `check_clip` report. The recording has no audio,
so `check_clip` always reports `mix_missing`. `video_verdict` is the same
verdict with only that expected finding removed. A clip whose check is
`INDETERMINATE` is not uploaded. The tool result also carries the poster as
an inline PNG when it is 2 MB or smaller.

A failed poster or evidence upload does not undo the share; each step reports
its own `ok` and `error`.

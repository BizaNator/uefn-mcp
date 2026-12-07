# Check a finalized recording locally

`check_clip` is a stdio-only tool in the `playtest` toolset. Default
visibility leaves it disabled until `enable_toolset` with id `playtest`.
The LAN server and any build created without `localClipInspection` do not
register the tool. `enable_toolset('playtest')` still succeeds there and lists
`check_clip` under `missing`. The recording playbook is
`get_skill('uefn-recording')`. To record a bounded game-window clip and run this
check in one step, use `record_playtest_clip` ([contract](RECORD-PLAYTEST-CLIP.md)).

It runs when `ffmpeg` and `ffprobe` are on the client PATH. It takes a local
MP4, MOV, MKV or WebM. Let the recorder finish before calling it. Audio track
ordinals start at zero and count only audio streams. The final mix defaults to
audio track zero. Declare each stem that must have signal.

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

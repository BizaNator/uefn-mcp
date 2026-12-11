---
name: uefn-reports
description: Use when playtest results, editor progress, validation results, a voice test, or anything else (assets, concepts, artwork, game design, loops) have to be shown to a person and answered by them on review cards. Hosted playbook is get_skill('uefn-reports').
---

# Build a report a person can answer

**When to use:** before `playtest_review_publish`, and again when reading the answers with `playtest_review_get`.

Call `list_skills` / `get_skill('uefn-reports')`. It has the five kinds (`playtest`, `editor_progress`, `validation`, `voice_loop`, and `general` for everything else), the optional playtest slots for the island code, the memory test and profiler results, the film, sound and stills each needs, the `uefnmcp.report/1` record to fill in, the chapter fields, and the standard confirm, decision and priority cards. What to prove per area is `get_skill('uefn-validation-loops')`. Do not invent parallel flows.

**CLIENT tools:** `enable_toolset('playtest')`, then `upload_playtest_evidence` (`kind` `video` for the checked MP4, `screenshot` for stills, `other` for `report-record.json`) and `check_clip` on every finalized take, with `stems` naming each audio track so a silent track is a finding. `record_playtest_clip` (2 to 120 seconds) records through the private recorder when it is installed, held to the exact window, with the game's sound on its own track and `voice_in` for a voice test (`voice_device`); without the recorder the clip is picture only and `audio.recorded` is false with the reason. A take with sound uses the private recorder: `install_recorder` once per machine, `start_recording` before the run (it returns `film_started_at` for the record), and `stop_recording` after it (it returns the MP4 path, its `sha256`, the `check_clip` arguments for that file, and a `timeline` with `take_id`, each file's hash, codecs and measured first video timestamp, and the start estimate's method and uncertainty; see `docs/RECORDER.md`). The MP4 is H.264 with AAC audio. `still_at_ms` on `stop_recording` also writes a JPEG of the first frame at or after that time from the take's first frame, with its measured frame time in the timeline: upload it as `screenshot`. Every take has three audio tracks: `game`, `voice_in`, and `mix`. The recorder keeps its own settings and never reads, changes, or closes an OBS the person installed.

Publishing and reading answers are hosted tools through `call_hosted_mcp`. Private run evidence never goes through `share_screenshot` or `share_playtest_clip`.

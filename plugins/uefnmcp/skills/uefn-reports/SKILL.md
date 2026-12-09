---
name: uefn-reports
description: Use when playtest results, editor progress, validation results, or a voice test have to be shown to a person and answered by them on review cards. Hosted playbook is get_skill('uefn-reports').
---

# Build a report a person can answer

**When to use:** before `playtest_review_publish`, and again when reading the answers with `playtest_review_get`.

Call `list_skills` / `get_skill('uefn-reports')`. It has the four kinds (`playtest`, `editor_progress`, `validation`, `voice_loop`), the film, sound and stills each needs, the `uefnmcp.report/1` record to fill in, the chapter fields, and the standard confirm, decision and priority cards. What to prove per area is `get_skill('uefn-validation-loops')`. Do not invent parallel flows.

**CLIENT tools:** `enable_toolset('playtest')`, then `upload_playtest_evidence` (`kind` `video` for the checked MP4, `screenshot` for stills, `other` for `report-record.json`) and `check_clip` on every finalized take, with `stems` naming each audio track so a silent track is a finding. `record_playtest_clip` writes video only. A take with sound uses the private recorder: `install_recorder` once per machine, `start_recording` before the run (it returns `film_started_at` for the record), and `stop_recording` after it (it returns the MP4 path and the `check_clip` arguments for that file). Every take has three audio tracks: `game`, `voice_in`, and `mix`. The recorder keeps its own settings and never reads, changes, or closes an OBS the person installed.

Publishing and reading answers are hosted tools through `call_hosted_mcp`. Private run evidence never goes through `share_screenshot` or `share_playtest_clip`.

---
name: uefn-validation-loops
description: Use after any change to UI animation, Input Action bindings, visuals, a gameplay function, scoring, accolades, or save and persistence, before calling it done. Hosted playbook is get_skill('uefn-validation-loops').
---

# Validate that a change did what it was meant to

**When to use:** right after a change in one of those areas, without being told to. Write the expected result first, record the run, compare the log marker and the stills with the expectation, and send what a machine cannot decide to a review card.

Call `list_skills` / `get_skill('uefn-validation-loops')`. The report and its cards are `get_skill('uefn-reports')`. Run and evidence mechanics are `get_skill('uefn-playtesting')`. Voice in and out is `get_skill('uefn-voice-loop-test')`. A project's debug menu, which presses a row by code and prints one result line per press, is `get_skill('uefn-debug-menus')` for the full body; `get_log_tail` reads its `VAL dbg` lines. Do not invent parallel flows.

**CLIENT tools:** `enable_toolset('playtest')` for `playtest`, `capture_playtest_frame`, `review_scene`, `record_playtest_clip` (with sound through the private recorder when it is installed, else picture only), `start_recording` and `stop_recording` (a take with sound), `check_clip`, and `upload_playtest_evidence`. `get_viewport_camera` and `set_viewport_camera` keep a before and an after on the same camera. `get_log_tail` reads the `VAL` marker lines.

A status is set by a log witness or by the person on a card. A picture alone is never a pass. A loop that cannot run is recorded as `NOT_WITNESSED` with the reason.

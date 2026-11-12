---
name: uefn-upload-moderation-gate
description: Stop re-uploading a UEFN project while Epic moderation has rejected assets in it. Use before every Launch Session, Push Changes, Upload Private Version (private code) or Launch Memory Calculation, after reading the Epic sanctions page, when an asset or upload is rejected (Alcohol & Drug, All Bets Are Off, Violence & Gore, Keep It on the Island ...), and when fixing flagged art. Local client skill; the moderation_gate tool is always on and the uploading tools call it first.
---

# Upload moderation gate

`moderation_gate` is always on.
`action=check` returns PASS or BLOCK before an upload.
`action=sync` merges this project's sanctions-page rows into `<island>/.uefn-mcp/moderation-ledger.json`.
`action=resolve` records one fix and refuses while that file still has the rejected MD5 (`note` required).
`action=status` lists the ledger.

The agent reads https://safety.epicgames.com/sanctions-and-appeals/my-sanctions-and-appeals in the browser, scrolls to the bottom so every row loads, and passes that text to `sync`. That page sync is a computer-use step in this session.

BLOCK when a rejection is open, a fixed asset or its `renamed_to` is back to the rejected bytes, or the ledger was never synced or is older than `max_sync_age_hours` (24). No ledger means the gate is not adopted and uploads pass with a note. `UEFN_MODERATION_GATE=strict` blocks with no ledger. `UEFN_MODERATION_GATE=0` (`false`, `off`, `no`) disables the gate and writes `UEFN_MODERATION_GATE=0` to stderr on every check.

Every check and every gated upload also scans the editor logs: only the new bytes of `UnrealEditorFortnite*.log` from the last 14 days, with offsets in `~/.upload-moderation-gate/log_state.json` (home, not LOCALAPPDATA). A `LogVKEditorModeration` or rejection line that names an asset blocks until the ledger resolves that asset after the line's time. Any other `LogVKEditorModeration` line blocks until `action=ack_log` with its `hash` and a `note`. `Skipping main project ... project doc is not set (no backend access)` means this editor is blind to moderation results: it is reported and does not block, and the 24-hour page sync covers it. `action=scan_logs` runs only the scan.

Ledger location: `UEFN_MODERATION_LEDGER` (absolute, or relative to the island), else the first line of `<island>/.uefn-mcp/moderation-ledger-path.txt` (absolute or island-relative, so a team can keep one ledger in revision control), else `<island>/.uefn-mcp/moderation-ledger.json`. Keys the client does not use are kept, dates use local time with offset, and a shared ledger never gets a machine `content_root`. A read-only ledger is opened with `p4 edit` when p4 is available.

Enforced before editor I/O: `session_control` `launch_session`, `push_changes`, and `refresh_session`; `push_verse_changes` with `verseOnly=false`; `run_editor_python` and `call_epic_mcp` that call `StartSession`, `PushChanges`, `LaunchSession`, `UploadPrivateVersion`, `CreatePrivateVersion`, or `LaunchMemoryCalculation` (a dotted tool name or an `execute_tool` / `call_tool` argument counts; a comment or an unrelated quoted word does not). Editor menu clicks and `cu_click` / `cu_hotkey` are not hooked, so run `check` before those.

Full playbook: `get_skill('uefn-upload-moderation-gate')`. That id is a hosted alias of `uefn-creator-publishing`, with `moderation-gate`.

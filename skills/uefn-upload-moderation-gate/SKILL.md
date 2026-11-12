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

BLOCK when a rejection is open, a fixed asset or its `renamed_to` is back to the rejected bytes, or the ledger was never synced or is older than `max_sync_age_hours` (24). No ledger and no recorded upload: uploads pass with a note. A recorded upload with no later sync BLOCKs even when there is no ledger. `UEFN_MODERATION_GATE=strict` also blocks with no ledger. `UEFN_MODERATION_GATE=0` (`false`, `off`, `no`) disables the gate and writes `UEFN_MODERATION_GATE=0` to stderr on every check.

Every check and every gated upload also scans the editor logs: only the new bytes of `UnrealEditorFortnite*.log` from the last 14 days, with offsets in `~/.upload-moderation-gate/log_state.json` (home, not LOCALAPPDATA). A `LogVKEditorModeration` or rejection line that names an asset blocks until the ledger resolves that asset after the line's time. Any other `LogVKEditorModeration` line blocks until `action=ack_log` with its `hash` and a `note`. `Skipping main project ... project doc is not set (no backend access)` means this editor is blind to moderation results: it is reported and does not block, and the 24-hour page sync covers it. `action=scan_logs` runs only the scan.

Every upload is recorded from the log too: `LogValkyrie: Module upload completed [<Project>](<module>)` ends Upload to Private Version (the private playtest code), Launch Memory Calculation and a session push alike. The next upload BLOCKs until the sanctions page is synced after the last recorded upload: one page read per upload, so a rejection is seen before the same asset goes up again. This covers a project with no ledger: once it has uploaded, its next upload needs the first `sync`, which creates the ledger. No new-project setup is needed. `UEFN_MODERATION_SYNC_AFTER_UPLOAD=0` or ledger `"require_sync_after_upload": false` turns this rule off. A state file written before this rule is read again from the start once, so uploads already in the logs count.

Upload to Private Version and Launch Memory Calculation are editor-menu actions with no tool or Python API, so agents drive them with OS input. While the gate BLOCKs, `cu_click`, `cu_type`, `cu_key` and `cu_hotkey` are refused if an `Upload to Private Version` or `Launch Memory Calculation` dialog is open in the editor (visible windows of UnrealEditorFortnite, read only on the blocked path). Esc always passes, so the agent can cancel. The "Private version has been created!" notice does not count. A human at the editor is never blocked.

Claude Code hook for what the server cannot see: `scripts/upload-gate-hook.mjs`. It gates Epic's UEFN MCP directly (`call_tool` `StartSession` / `PushChanges`, Python that calls them) and OS input from other computer-use servers (Windows-MCP `Click` / `Type` / `Shortcut`, a `computer` tool) into an open upload dialog. The matcher is broad so those calls are seen; any other tool is allowed. A hook error allows the call. The project is `UEFN_PROJECT_PATH`, else the one `.uefnproject` in the session folder, an ancestor, or two levels below. The local plugin registers it (`plugins/uefn-mcp/hooks/hooks.json`). Without the plugin, add to `~/.claude/settings.json`, which covers every project on the machine. The command reads `LOCALAPPDATA` in node so the Windows install path resolves under cmd, PowerShell, and Git Bash:

```json
"PreToolUse": [{ "matcher": "mcp__.*([Uu][Ee][Ff][Nn]|[Ee]pic|[Vv]alkyrie|[Ff]ortnite|[Ww]indows|[Cc]omputer).*",
  "hooks": [{ "type": "command", "command": "node --input-type=module -e \"import { spawnSync } from 'node:child_process'; import path from 'node:path'; const root = process.env.UEFN_MCP_HOME || (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'uefn-mcp')); if (!root) process.exit(0); const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'upload-gate-hook.mjs')], { stdio: 'inherit' }); process.exit(r.status ?? 0);\"", "timeout": 30 }] }]
```

Ledger location: `UEFN_MODERATION_LEDGER` (absolute, or relative to the island), else the first line of `<island>/.uefn-mcp/moderation-ledger-path.txt` (absolute or island-relative, so a team can keep one ledger in revision control), else `<island>/.uefn-mcp/moderation-ledger.json`. Keys the client does not use are kept, dates use local time with offset, and a shared ledger never gets a machine `content_root`. An existing ledger is opened with `p4 edit` before every write when p4 is available, also when the file is already writable, so a checked-in ledger never changes without a checkout (`UEFN_MODERATION_P4=0` skips p4).

Enforced before editor I/O: `session_control` `launch_session`, `push_changes`, and `refresh_session`; `push_verse_changes` with `verseOnly=false`; `run_editor_python` and `call_epic_mcp` that call `StartSession`, `PushChanges`, `LaunchSession`, `UploadPrivateVersion`, `CreatePrivateVersion`, or `LaunchMemoryCalculation` (a dotted tool name or an `execute_tool` / `call_tool` argument counts; a comment or an unrelated quoted word does not). Menu uploads are covered by the log record and the dialog guard above. A click by a human is not, so after one, sync the page before the next agent upload.

Full playbook: `get_skill('uefn-upload-moderation-gate')`. That id is a standalone hosted skill, child of `uefn-creator-publishing`. Aliases: `moderation-gate`, `moderation_gate`, `moderation-gate-log-scan`.

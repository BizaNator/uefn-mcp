---
name: uefn-upload-moderation-gate
description: Stop re-uploading a UEFN project while Epic moderation has rejected assets in it. Use before every Launch Session, Push Changes, Upload Private Version (private code) or Launch Memory Calculation, after reading the Epic sanctions page, when an asset or upload is rejected (Alcohol & Drug, All Bets Are Off, Violence & Gore, Keep It on the Island ...), and when fixing flagged art. Local client skill; the moderation_gate tool is always on and the uploading tools call it first.
---

# Upload moderation gate

`moderation_gate` is always on.
`action=check` returns PASS or BLOCK before an upload.
`action=resolve` records one fix and refuses while the file still has the rejected MD5 (`note` required). It works for a rejection only the editor log knows: no sanctions-page access is needed.
`action=sync` (island owner only) merges this project's sanctions-page rows into the ledger.
`action=status` lists the ledger.

**The editor log is the gate.** Only the account that owns the island can read https://safety.epicgames.com/sanctions-and-appeals/my-sanctions-and-appeals, so team seats cannot depend on it. The editor's moderation module logs results in the editor of the account that uploaded. Every check and every gated upload scans the editor logs: only the new bytes of `UnrealEditorFortnite*.log` from the last 14 days, with offsets in `~/.upload-moderation-gate/log_state.json` (home, not LOCALAPPDATA).
- A `LogVKEditorModeration` or rejection line that names an asset BLOCKs every upload from this machine until that asset is fixed and resolved. The asset's MD5 is recorded when the line is first seen. `resolve` refuses while the file still has those bytes, then adds the asset to the ledger (`source: editor-log`), so other seats see the fix once the ledger is checked in.
- Any other `LogVKEditorModeration` line BLOCKs until `action=ack_log` with its `hash` and a `note`: read it in the Message Log / notifications of the editor that logged it.
- `Skipping main project ... project doc is not set (no backend access)` means this editor cannot see moderation results. It is reported and does not block. Its own log cannot catch a rejection of an upload made from it, so the ledger (an owner page sync, or a resolve recorded on another seat) is the other source.
- `action=scan_logs` runs only the scan.

**When a moderation result appears** (a popup or notification in the editor, or a `LogVKEditorModeration` line), the agent does this first, before any other work:
1. Tell the humans and the other agents on this project at once (team channel, and the human in this session). Each new log line triggers `UEFN_MODERATION_NOTIFY_CMD` once, if set: a shell command that gets JSON `{ text, items, island, host }` on stdin, for example a script that posts to the team channel with the seat's own credential. Without it, the BLOCK result says to post the alert yourself.
2. Stop every upload that creates a private code on every seat: Upload to Private Version, Launch Memory Calculation, Launch Session, Push Changes. The gate already refuses them from this machine. Other machines only stop when told, because their own logs may not show the result.
3. Fix the asset (the pixels, not the name), then `resolve` it, check in the ledger, and tell the team it is clear.
A BLOCK caused by the log starts with that STOP text.

BLOCK also when a ledger rejection is open, or a fixed asset or its `renamed_to` is back to the rejected bytes. With no ledger, uploads pass unless the log blocks. A stale or never-synced page sync is a note, not a block. The owner can make it blocking with ledger `"require_page_sync": true` or `UEFN_MODERATION_GATE=strict`; strict also blocks with no ledger. `UEFN_MODERATION_GATE=0` (`false`, `off`, `no`) disables the gate and writes `UEFN_MODERATION_GATE=0` to stderr on every check.

Every upload is recorded from the log: `LogValkyrie: Module upload completed [<Project>](<module>)` ends Upload to Private Version (the private playtest code), Launch Memory Calculation and a session push alike (`scan_logs` shows `last_upload`). An owner seat can opt in to one page sync per upload (ledger `"require_sync_after_upload": true` or `UEFN_MODERATION_SYNC_AFTER_UPLOAD=1`). It is off by default because other seats could never clear it. A state file written before uploads were recorded is read again from the start once.

Upload to Private Version and Launch Memory Calculation are editor-menu actions with no tool or Python API, so agents drive them with OS input. While the gate BLOCKs, `cu_click`, `cu_type`, `cu_key` and `cu_hotkey` are refused if an `Upload to Private Version` or `Launch Memory Calculation` dialog is open in the editor (visible windows of UnrealEditorFortnite, read only on the blocked path). Esc always passes, so the agent can cancel. The "Private version has been created!" notice does not count. A human at the editor is never blocked.

Claude Code hook for what the server cannot see: `scripts/upload-gate-hook.mjs`. It gates Epic's UEFN MCP directly (`call_tool` `StartSession` / `PushChanges`, Python that calls them) and OS input from other computer-use servers (Windows-MCP `Click` / `Type` / `Shortcut`, a `computer` tool) into an open upload dialog. The matcher is broad so those calls are seen; any other tool is allowed. A hook error allows the call. The project is `UEFN_PROJECT_PATH`, else the one `.uefnproject` in the session folder, an ancestor, or two levels below. The local plugin registers it (`plugins/uefn-mcp/hooks/hooks.json`). Without the plugin, add to `~/.claude/settings.json`, which covers every project on the machine. The command reads `LOCALAPPDATA` in node so the Windows install path resolves under cmd, PowerShell, and Git Bash:

```json
"PreToolUse": [{ "matcher": "mcp__.*([Uu][Ee][Ff][Nn]|[Ee]pic|[Vv]alkyrie|[Ff]ortnite|[Ww]indows|[Cc]omputer).*",
  "hooks": [{ "type": "command", "command": "node --input-type=module -e \"import { spawnSync } from 'node:child_process'; import path from 'node:path'; const root = process.env.UEFN_MCP_HOME || (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'uefn-mcp')); if (!root) process.exit(0); const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'upload-gate-hook.mjs')], { stdio: 'inherit' }); process.exit(r.status ?? 0);\"", "timeout": 30 }] }]
```

Ledger location: `UEFN_MODERATION_LEDGER` (absolute, or relative to the island), else the first line of `<island>/.uefn-mcp/moderation-ledger-path.txt` (absolute or island-relative, so a team can keep one ledger in revision control), else `<island>/.uefn-mcp/moderation-ledger.json`. Keys the client does not use are kept, dates use local time with offset, and a shared ledger never gets a machine `content_root`. An existing ledger is opened with `p4 edit` before every write when p4 is available, also when the file is already writable, so a checked-in ledger never changes without a checkout (`UEFN_MODERATION_P4=0` skips p4).

Enforced before editor I/O: `session_control` `launch_session`, `push_changes`, and `refresh_session`; `push_verse_changes` with `verseOnly=false`; `run_editor_python` and `call_epic_mcp` that call `StartSession`, `PushChanges`, `LaunchSession`, `UploadPrivateVersion`, `CreatePrivateVersion`, or `LaunchMemoryCalculation` (a dotted tool name or an `execute_tool` / `call_tool` argument counts; a comment or an unrelated quoted word does not). Menu uploads are covered by the log scan and the dialog guard above. A human's own clicks are never blocked; a moderation result their upload produces still blocks the next agent upload on that machine.

Full playbook: `get_skill('uefn-upload-moderation-gate')`. That id is a standalone hosted skill, child of `uefn-creator-publishing`. Aliases: `moderation-gate`, `moderation_gate`, `moderation-gate-log-scan`.

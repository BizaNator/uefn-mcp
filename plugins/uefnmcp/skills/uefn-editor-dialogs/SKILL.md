---
name: uefn-editor-dialogs
description: "Find and answer modal dialogs that block the UEFN editor game thread. Use when a relay call returns game-thread timeout, the editor seems hung, after an editor write batch, or before releasing the editor. CLIENT tools get_editor_dialogs / dismiss_editor_dialog (ui toolset). Playbook is hosted get_skill('uefn-editor-dialogs')."
---

# UEFN editor dialogs

**When to use:** `run_editor_python`, a scene tool, or the force-save before `compile_project` / `push_verse_changes` returns `game-thread timeout`, or the editor seems hung. A modal blocks the game thread and often sits off the monitor a one-monitor `cu_screenshot` captured.

Call hosted MCP tools `list_skills` / `get_skill('uefn-editor-dialogs')` for the catalogue. Do not invent parallel flows. This file is a pointer. Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill`. Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT tools** (ui toolset, on by default; Windows; `skills/uefn-editor-dialogs/scripts/editor_dialogs.ps1`):

| Tool | Does |
|------|------|
| `get_editor_dialogs` | Lists editor-process dialogs without the game thread. Untitled windows: a toast (at most 360x130) is ignored, a slow-task progress bar (about 654x141: "Saving packages...", "Make Assets Private") is reported as `busy` (wait; relay timeouts are expected), any other untitled window is a dialog. `raise=true` brings each dialog forward for `cu_screenshot`. |
| `dismiss_editor_dialog` | `action="ok"` closes only a known single-button notice and checks it is gone. `action="raise"` only raises. |

Call `get_editor_dialogs` after every editor write batch, before releasing the editor, and on any relay timeout. A Python trust dialog (allow / enable / untrusted Python) is clicked Allow with `cu_click`, then the script is retried once. The click point has not been captured live. Do not ask the user.

**Never answer** Verse Build Errors or Verse Validation Errors (`dismiss_editor_dialog` refuses them and does not close the window). It also refuses Save Content, Make Assets Private (wait; follow the returned `action`), and unknown dialogs. Read those with `get_editor_dialogs` `raise=true`, then `cu_screenshot`, and answer with `cu_click`. It cannot tick "Don't show this again" (`cu_click`). Out of scope: closing the main editor window, pressing Continue, and fixing Verse (`get_verse_errors`, then the hosted playbook).

**Verse-only push (FORT-1196365):** `leaked_objects: true` on `push_verse_changes` is an editor-log warning, not a dialog and not a failed push. Relaunch the session or do a full Push Changes. Details: `get_skill('uefn-verse-pitfalls')`.

`run_editor_python`, `compile_project`, and `push_verse_changes` attach this check on a timeout or failure (`dialogs`, `hint` / `dialogHint`). `UEFN_TIMEOUT_DIALOG_CHECK=0` turns that off. `UEFN_EDITOR_PANEL_TITLES` adds panel titles that are not dialogs. Shell: `powershell -NoProfile -ExecutionPolicy Bypass -File skills\uefn-editor-dialogs\scripts\editor_dialogs.ps1`

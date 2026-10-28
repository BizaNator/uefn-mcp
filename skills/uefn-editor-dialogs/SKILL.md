---
name: uefn-editor-dialogs
description: "Find and answer modal dialogs that block the UEFN editor game thread. Use after every editor write batch, before releasing the editor to another agent, and whenever run_editor_python or compile_project returns \"game-thread timeout\" or a relay timeout. Covers Custom Material Detected, Save Content, Verse Build Errors, Verse Validation Errors and Make Assets Private. CLIENT tools get_editor_dialogs / dismiss_editor_dialog (ui toolset). Playbook is hosted get_skill('uefn-editor-dialogs')."
---

# UEFN editor dialogs

**Why:** a modal dialog in UEFN blocks the editor game thread. Every relay call queued behind it
(`run_editor_python`, the scene tools, the force-save before `compile_project`) ends in
`game-thread timeout`, which looks like a hung or slow editor. Most relay timeouts are an unseen
modal. The dialog often opens on another monitor or behind another app, so a `cu_screenshot` of the
editor's monitor does not show it.

**CLIENT tools (ui toolset, on by default):**

| Tool | Does |
|------|------|
| `get_editor_dialogs` | Lists the editor process's visible top-level windows (EnumWindows by PID; needs no game thread). Anything that is not the main `Unreal Editor for Fortnite` window or a known panel (`Spatial Profiler`, `View Changes`, empty-title toasts) is a dialog, returned with its catalogue id, severity, action and rect. `raise=true` brings each dialog to the front so `cu_screenshot` sees it. |
| `dismiss_editor_dialog` | `action="ok"` closes a known single-button notice (WM_CLOSE, same as OK) and checks it is gone. `action="raise"` only raises. Refuses Verse Build / Validation Errors, Save Content and unknown dialogs. |

`run_editor_python` and `compile_project` / `push_verse_changes` run the same check on a timeout or
failure and return what they found (`dialogs`, `hint` / `dialogHint`). Turn that off with
`UEFN_TIMEOUT_DIALOG_CHECK=0`. Add floating panels of your own layout to the non-dialog list with
`UEFN_EDITOR_PANEL_TITLES` (comma-separated, for example `Viewport 1`).

## When to check

1. After every editor write batch (placing, assigning materials, saving).
2. Before releasing the editor to another agent or person. Name every dialog you answered in the hand-over.
3. On any relay timeout. Do not re-run a timed-out mutating call before checking: the queued call
   still runs once the dialog is answered, and a retry doubles the edit.

## Dialog catalogue

| Dialog | Severity | Do |
|--------|----------|-----|
| Custom Material Detected | safe | Tick "Don't show this again", then OK. The paused call resumes. `dismiss_editor_dialog` closes it but cannot tick the box; to stop it coming back, raise it, `cu_screenshot`, tick with `cu_click`, then OK. It can surface late from an earlier call that timed out. |
| Save Content / Select Content to Save | decision | Save, unless it reports a revision-control conflict (out of date): sync first. Cancel or closing the window aborts the launch or compile that opened it. Read the list with `cu_screenshot` before choosing. |
| Verse Build Errors | blocking | Never Continue and never save. The project Verse did not compile when it opened. Fix it (`get_verse_errors`) or sync to a revision that compiles, then relaunch. |
| Verse Validation Errors | blocking | Never Continue and never save. A Verse device or entity no longer matches its class, often after a Verse device package was reloaded during a compile. Fix the Verse or restart without saving. Never reload a Verse device package to fix it. |
| Make Assets Private | progress | Launch Session pass. Wait. If it stops on "All assets must be saved before upload", check the files out and save. Sync first on a shared depot. |
| anything else | unknown | Raise it, `cu_screenshot` its monitor (`rect` gives the position; `monitor="all"` if unsure), and decide from its text. |

## Loop

```text
get_editor_dialogs                      -> dialogCount 0: carry on
get_editor_dialogs raise=true           -> cu_screenshot (monitor of rect, or "all")
safe notice                             -> dismiss_editor_dialog title=... (or cu_click OK)
decision / unknown                      -> read it, answer with cu_click
blocking (Verse Build / Validation)     -> stop; report; fix Verse or restart without saving
get_editor_dialogs                      -> confirm dialogCount 0 before the next call
```

From a shell (same script the tools run):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File skills\uefn-editor-dialogs\scripts\editor_dialogs.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File skills\uefn-editor-dialogs\scripts\editor_dialogs.ps1 -Raise <hwnd>
```

Hosted playbook: `call_hosted_mcp` with `tool` `get_skill` and `id` `uefn-editor-dialogs`.
Do not add a second `mcpServers` entry for uefnmcp.com.

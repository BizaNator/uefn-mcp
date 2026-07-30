# uefn-mcp canonical installer — design

**Date:** 2026-07-30
**Author:** verse-eros (EROS)
**Status:** approved, ready for implementation plan

## Problem

`git pull uefn-mcp` does not currently get you a working automation stack. `hydra/setup.ps1`
exists and is close, but it is **internally inconsistent**, and the inconsistency fails
silently.

The stack has three moving parts:

| Part | Port | Lifetime |
|---|---|---|
| `uefn_pyrelay.py` — in-editor relay, game-thread `unreal` API | 8765 | owned by the UEFN process; dies and re-arms with the editor |
| `uefn_cu_bridge.py` — Computer-Use desktop bridge, pyautogui | 8766 | detached `pythonw`; outlives the editor |
| `init_unreal.py` — auto-arm hook, run by UEFN on Python startup | — | `<Project>\Content\Python\` |

`setup.ps1` deploys the first two to a machine-wide `$PipelineRoot` (step 5) and the third
into `<Project>\Content\Python\` (step 6). It **never** sets `UEFN_PYRELAY` or
`UEFN_CU_BRIDGE` — verified by grep, there is no `setx` and no
`[Environment]::SetEnvironmentVariable` anywhere in the file. So the installed hook falls
through to its hardcoded default:

```python
_relay = os.environ.get("UEFN_PYRELAY", r"A:\BrainDeadPipeline\uefn_pyrelay.py")
```

**The installer writes to one path and the hook reads from another.** It works on the
current box only because `$PipelineRoot` happens to equal `A:\BrainDeadPipeline`. Install
against any other root and the hook points at files that were never written there.

Two failure modes observed on EROS on 2026-07-30:

1. **`A:` is session-scoped.** From inside the editor,
   `os.path.exists("A:\\BrainDeadPipeline")` is `True`. From any agent shell (Git-Bash or
   PowerShell) it is `False`, and `A:` appears in neither `net use`, `HKCU:\Network`, nor
   `Win32_LogicalDisk` — while `B:`/`H:`/`R:`/`S:`/`V:` all do. It is a `subst`-style
   mapping owned by the interactive desktop session. Consequence: agents cannot read or
   edit the scripts driving their own bridge.

2. **Arm failure is silent.** When the relay path did not resolve, the in-project fallback
   (`Content/Python/uefn_pyrelay.py`) did not exist either, and the `try/except` printed
   only on *exception*, never on not-found. `:8765` was simply dead with nothing in the
   editor log to say why.

## Goal

`git pull` → one command → a project whose next editor launch arms the full stack, and a
second command that proves it did or names the exact fault.

## Design

### 1. `hydra/setup.ps1` — make it self-consistent

Deploy **all three** scripts into `<Project>\Content\Python\`, not just `init_unreal.py`.
The project becomes self-contained: it carries everything needed to arm itself, and the
scripts are visible to agent tooling.

`-PipelineRoot` keeps its existing job (watchdog + log destination) and gains a new
`-SharedScripts` switch that *additionally* drops the relay and bridge there, for anyone
who wants a fleet-shared copy. The hardcoded `A:\BrainDeadPipeline` stops being
load-bearing — resolution happens through the search order below, so there is no longer a
path the installer writes but the hook does not read.

Preserve what already works: `SupportsShouldProcess`/`-WhatIf`, idempotent re-runs, the
`.uefnproject` backup before editing `bEnablePythonForProject`, `-SkipNpm`, `-SkipTask`.

### 2. `hydra/init_unreal.py` — canonical again

The copy in `Template_CharacterCamerasAndNPCs\Content\Python\` is currently **ahead** of
`hydra/init_unreal.py`; it was hand-patched on 2026-07-30. Fold those three changes back
into hydra so hydra is the single source of truth, then let `setup.ps1` redeploy from it.

1. **Search order** for both scripts: `env override → in-project → pipeline root`.
   In-project sits ahead of the shared root so a project is self-sufficient by default,
   while `UEFN_PYRELAY`/`UEFN_CU_BRIDGE` still let a shared install win.
2. **Log which path armed**, and warn loudly when none did — this is the specific
   regression being fixed. Not-found must never be indistinguishable from success.
3. **`_find_pythonw()` from `USERPROFILE`.** The hardcoded
   `C:\Users\Home\miniconda3\pythonw.exe` never matched on this box (profile is
   `C:\Users\Biza`) and fell through to the WindowsApps interpreter by luck. Note it does
   resolve to the real PythonSoftwareFoundation 3.12 package, not the Store alias stub.

### 3. `hydra/doctor.ps1` — new

One line per check, non-zero exit on any fault:

- `.uefnproject` located under the given project root
- `bEnablePythonForProject` is enabled
- all three scripts present in `<Project>\Content\Python\`
- `:8765` is listening **and owned by an `UnrealEditorFortnite` PID**
- `:8766` is listening **and owned by a `pythonw` PID**
- last `init_unreal:` line from the newest editor log, echoed verbatim
- pipeline root reachability, explicitly flagged when it is visible to the editor but not
  to the shell — the `A:` trap

Port *ownership* matters, not just that something is listening. A port answering from the
wrong process is exactly the class of false-green that made `get_build_status` report
success against an editor that had never compiled the project.

### 4. `package.json`

```json
"setup":  "powershell -NoProfile -ExecutionPolicy Bypass -File hydra/setup.ps1",
"doctor": "powershell -NoProfile -ExecutionPolicy Bypass -File hydra/doctor.ps1"
```

Discoverable from the repo you just pulled. No `postinstall` hook — installing into a
project requires a project path that `npm install` cannot know, and silently writing into
a UEFN tree as a side effect of dependency installation would be wrong.

### 5. Docs

Update `hydra/SETUP-HYDRA.md` and the `hydra/README.md` quick start to match. Record the
session-scoped-drive finding so the next person does not re-derive it.

## Error handling

This is the substance of the change, not a footnote. Every path that currently skips
silently gets a named failure naming the file, port, or PID involved. The bar: a broken
install must be diagnosable from one `npm run doctor` without reading editor logs.

## Testing

The live EROS box is the rig — the stack is currently up, so it can be verified against
truth rather than assumption.

1. `npm run doctor` against `Template_CharacterCamerasAndNPCs` reports all-green while the
   stack is confirmed running (`:8765` → `UnrealEditorFortnite-Win64-Shipping` PID 88720,
   `:8766` → `pythonw3.12` PID 113012 at time of writing).
2. `npm run setup -- -ProjectPath <CCA> -WhatIf` shows no destructive surprises.
3. Real `setup` run, then `doctor` again — still green.
4. Next editor bounce logs `init_unreal: relay armed from ...Content\Python\uefn_pyrelay.py`.
5. Negative test: temporarily rename the in-project relay, confirm `doctor` fails with a
   named fault instead of reporting green.

Test 5 is the one that matters. The bug being fixed is a false green.

## Out of scope

Watchdog behavior, an adopt-all/fleet mode, and the MCP server's own tool surface.

## Open question (async)

Asked `verse-cortex` and `vi-lead` on AgentComms thread `uefn-mcp-installer` how the
VerseIsland compile brokers resolve script paths, whether they hit the same
session-scoped-drive problem, and whether any of their installer is worth lifting directly.
Answers may simplify §1 and §3. Not a blocker — the design stands without them.

# uefn-mcp — fresh Windows UEFN box setup (HYDRA pipeline)

Get the **entire** uefn-mcp automation stack working out of the box on a clean Windows
UEFN machine. After the manual prereqs below, one command (`hydra\setup.ps1`) arms
everything; one UEFN launch brings all three channels online; a watchdog self-heals crashes.

The reference box is **HYDRA** (10.15.0.90), the BrainDead Guild Verse build/test host, but the
installer is parameterized — nothing is hardcoded to `PipelineBuild`.

## What you get after setup
A single UEFN launch auto-arms three loopback channels (no firewall rules, no file shares):

| Port | Channel | uefn-mcp tools |
|------|---------|----------------|
| `127.0.0.1:1962` | Verse Workflow Server (hosted by the editor) | `compile_project`, `push_verse_changes` |
| `127.0.0.1:8765` | In-editor Python relay (`uefn_pyrelay.py`, game-thread `unreal` API) | `run_editor_python` + editor/asset tools |
| `127.0.0.1:8766` | Computer-Use desktop bridge (`uefn_cu_bridge.py`, pyautogui full-screen) | `cu_screenshot`, `cu_click`, `cu_type`, `cu_key`, `cu_hotkey`, `cu_scroll`, `cu_drag`, `cu_move` |

The **UEFN-Watchdog** scheduled task (every 3 min) relaunches UEFN if it crashes or `:1962`
stops listening; relaunch re-fires `init_unreal.py`, which re-arms `:8765` + `:8766`. Recovery
is ~60s and uses cached Epic Launcher creds (token auto-auth) — no human at the keyboard.

> This exact chain was validated by a controlled crash-test: kill → watchdog relaunch →
> token auto-auth → `init_unreal` auto-armed both `:8765` relay and `:8766` CU bridge in ~60s.

## Manual PREREQS (one-time, need the desktop / a human)
The installer can't do these — they require interactive sign-in, hardware, and the UEFN UI.

1. **Epic Games Launcher signed in to the dev account.** Sign in once so the auth token
   caches on disk. The watchdog's auto-relaunch relies on this cache (valid for days). If the
   launcher is signed out, a relaunch lands on the login screen and stalls until someone signs in.
2. **GPU present + drivers installed.** UEFN/Fortnite needs a real GPU; this is a workstation/
   build host, not a headless VM.
3. **Auto-login recommended** (`AutoAdminLogon=1`) so the box boots straight into the
   interactive desktop session — the CU bridge must run in that session (session 1) to see and
   drive the screen. On HYDRA this is already set.
4. **Node 18+ and a real Python** (miniconda or python.org) installed. The installer locates
   them from `%USERPROFILE%` and `PATH`; it does **not** install Node/Python themselves.
   Override with `UEFN_CU_PYTHON` / `UEFN_CU_PYTHONW` if you need a specific interpreter.
5. **Create the UEFN project once.** Launch UEFN, sign in, create a project from any island
   template, and save it somewhere the **shell** can reach, e.g. `C:\GameDev\UEFN\MyIsland` —
   *not* on a session-scoped drive letter (see [the `A:` trap](#script-resolution-and-the-a-trap)).

## Run the installer
From the cloned `uefn-mcp` repo on the box. **Dry-run first** — it writes into a UEFN tree:

```powershell
npm run setup -- -ProjectPath C:\GameDev\UEFN\MyIsland -WhatIf   # prints every action, changes nothing
npm run setup -- -ProjectPath C:\GameDev\UEFN\MyIsland
```

Equivalent direct invocations:

```powershell
powershell -ExecutionPolicy Bypass -File hydra\setup.ps1 -ProjectPath C:\GameDev\UEFN\MyIsland
```
```cmd
hydra\install.cmd -ProjectPath C:\GameDev\UEFN\MyIsland
```

There is deliberately **no `postinstall` hook**: installing into a project needs a project
path that `npm install` cannot know, and silently writing into a UEFN tree as a side effect
of installing dependencies would be wrong.

The installer is **idempotent** (safe to re-run). It:

1. Resolves + validates the project, the `.uefnproject`, the pipeline root, and the editor exe.
2. Finds a standalone Python (+ `pythonw`) and `pip install`s **pyautogui + pillow**.
3. Deploys **all three** runtime scripts — `uefn_pyrelay.py`, `uefn_cu_bridge.py` and
   `init_unreal.py` — into `<ProjectPath>\Content\Python\`. The project becomes
   self-contained: it carries everything needed to arm itself, and the scripts are visible
   to agent tooling. See [Script resolution](#script-resolution-and-the-a-trap).
4. With `-SharedScripts`, *additionally* mirrors the relay + bridge into the pipeline root
   for a fleet-shared copy. Purely additive — the in-project copies still win.
5. Sets `pythonExperimental.bEnablePythonForProject = true` in the `.uefnproject` (JSON edit,
   all other keys preserved; backs up to `*.uefnproject.bak` first). This is what makes UEFN
   run `init_unreal.py` at startup.
6. Runs `npm install` in the uefn-mcp repo.
7. Renders `uefn-watchdog.cmd` into the pipeline root with **this box's** project/exe/log paths,
   then registers the **UEFN-Watchdog** scheduled task (every 3 min, current user session).
8. Prints a "what's armed" summary.

### Useful flags
| Flag | Effect |
|------|--------|
| `-PipelineRoot <path>` | Where the watchdog + its log land (default: parent-of-parent of ProjectPath). Runtime scripts no longer depend on this. |
| `-SharedScripts` | Also drop the relay + bridge in `-PipelineRoot` for a fleet-shared copy. |
| `-EditorExe <path>` | UnrealEditorFortnite shipping exe for relaunch (default: standard Epic path). |
| `-RelayPort` / `-CuPort` | Override `:8765` / `:8766` (also set the matching env vars below). |
| `-SkipNpm` / `-SkipTask` | Skip node deps / the scheduled task. |
| `-WhatIf` | Dry run — prints every action, changes nothing. |

Default `EditorExe` (HYDRA / standard install):
`C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\UnrealEditorFortnite-Win64-Shipping.exe`

## Then: launch UEFN once → DONE
Open the project in UEFN. On Python startup `init_unreal.py` arms the relay (`:8765`) and
spawns the CU bridge (`:8766`); the editor hosts the Verse Workflow Server (`:1962`).

## Verify: `npm run doctor`
This is the supported check. It is **read-only** — no files written, no processes started or
stopped, the editor is never touched.

```powershell
npm run doctor -- -ProjectPath C:\GameDev\UEFN\MyIsland
```

One line per check, non-zero exit on any fault:

```
[ OK ] uefnproject    MyIsland.uefnproject
[ OK ] python-flag    dataSets.experimental.pythonExperimental.bEnablePythonForProject = true
[ OK ] hook-script    init_unreal.py (10106 bytes)
[ OK ] relay-script   uefn_pyrelay.py (3933 bytes)
[ OK ] bridge-script  uefn_cu_bridge.py (7767 bytes)
[ OK ] relay-port     :8765 listening, owned by UnrealEditorFortnite-Win64-Shipping (PID 88720)
[ OK ] bridge-port    :8766 listening, owned by pythonw3.12 (PID 113012)
[info] init-unreal    ...LogPython: init_unreal: relay armed from ...\Content\Python\uefn_pyrelay.py [in-project] -> :8765
[ OK ] pipeline-root  C:\GameDev (reachable from this shell)

ALL GREEN - stack armed and owned by the expected processes.
```

`relay-port` and `bridge-port` verify **ownership by PID**, not merely that something is
listening. A port answering from the wrong process is exactly the class of false-green that
had `get_build_status` reporting success against an editor that had never compiled the
project. `[WARN]` does not fail the run; `[FAIL]` exits 1.

The bar doctor is built to meet: **a broken install must be diagnosable from one
`npm run doctor` without reading editor logs.** Every fault names the file, port or PID
involved.

`netstat -an | findstr "1962 8765 8766"` still works as a crude liveness peek, but it cannot
tell you *which process* holds a port, so it cannot distinguish armed from squatted.

## Script resolution, and the `A:` trap
`init_unreal.py` resolves the relay and the bridge in this order:

```
env override (UEFN_PYRELAY / UEFN_CU_BRIDGE)  ->  in-project  ->  pipeline root
```

In-project sits ahead of the shared root so a project is self-sufficient by default, while
the env vars still let a deliberate shared install win. The pipeline-root fallback honors
`UEFN_PIPELINE_ROOT` and falls back to the legacy `A:\BrainDeadPipeline` last.

Two things were learned the hard way on 2026-07-30 and are worth not re-deriving:

**1. `A:` is session-scoped.** From inside the editor, `os.path.exists("A:\\BrainDeadPipeline")`
returned `True`. From every agent shell — Git Bash and PowerShell alike — it was `False`, and
`A:` appeared in neither `net use`, `HKCU:\Network`, nor `Win32_LogicalDisk`, while
`B:`/`H:`/`R:`/`S:`/`V:` all did. It is a `subst`-style mapping owned by the interactive
desktop session. **Consequence: agents cannot read or edit scripts stored there — including
the scripts driving their own bridge.** Never put anything load-bearing on a drive letter
that does not appear in `Win32_LogicalDisk`. `doctor.ps1` calls this case out explicitly when
the editor log references a root the shell cannot reach.

**2. Arm failure used to be silent.** The installer wrote the relay and bridge to
`$PipelineRoot` while the hook read the hardcoded `A:\BrainDeadPipeline` — paths that
matched only by coincidence on one box. When the path stopped resolving, the in-project
fallback did not exist either, and the `try/except` printed only on *exception*, never on
not-found. `:8765` was simply dead with nothing in the editor log to say why. Both scripts
now log **which path armed**, and warn loudly when none did.

## uefn-mcp env vars
Register uefn-mcp as a **stdio** MCP server (`node <repo>\index.js`) on the **same box as UEFN**.
Defaults match this setup; override only for non-default ports/paths:

| Var | Default | Meaning |
|-----|---------|---------|
| `UEFN_PROJECT_ROOT` | (CityOfBrains sample) | `<ProjectPath>\Content\Verse\` (or `...\Plugins\<Plugin>\Content\Verse\`) |
| `VERSE_WORKFLOW_HOST` / `VERSE_WORKFLOW_PORT` | `127.0.0.1` / `1962` | Verse build server |
| `UEFN_RELAY_HOST` / `UEFN_RELAY_PORT` | `127.0.0.1` / `8765` | in-editor Python relay |
| `CU_BRIDGE_HOST` / `CU_BRIDGE_PORT` | `127.0.0.1` / `8766` | Computer-Use bridge |
| `UEFN_LOG_DIR` / `FORTNITE_LOG_DIR` | `%LOCALAPPDATA%\…\Saved\Logs` | log scan roots (correct on HYDRA) |

Overrides honored by `init_unreal.py` — all optional, the in-project copies are found without them:

| Var | Effect |
|-----|--------|
| `UEFN_PYRELAY` | Absolute path to `uefn_pyrelay.py`. Wins over the in-project copy. |
| `UEFN_CU_BRIDGE` | Absolute path to `uefn_cu_bridge.py`. Wins over the in-project copy. |
| `UEFN_PIPELINE_ROOT` | Directory searched **last** for both scripts (the `-SharedScripts` mirror). Defaults to the legacy `A:\BrainDeadPipeline`. |
| `UEFN_CU_PYTHONW` | Force a specific `pythonw.exe` for the bridge. |

## Manual fallback (if Python-at-startup is off)
Arm the relay by hand in the UEFN Python console — the scripts live in the project now:

```python
import runpy; runpy.run_path(r'C:\GameDev\UEFN\MyIsland\Content\Python\uefn_pyrelay.py')
```

The CU bridge can also be launched manually:

```cmd
pythonw C:\GameDev\UEFN\MyIsland\Content\Python\uefn_cu_bridge.py
```

## Verify the build channel (live)
Call `compile_project` → it should drive a real build and return
`{numErrors, numWarnings, message, logs}`; `push_verse_changes` hot-reloads.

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
4. **Node 18+ and a real Python** (miniconda or python.org) installed. HYDRA uses miniconda
   3.13.5 at `C:\Users\Home\miniconda3` and Node v22. The installer locates them; it does **not**
   install Node/Python themselves.
5. **Create the UEFN project once.** Launch UEFN, sign in, create a project from any island
   template, and **save it under the pipeline dir**, e.g.
   `A:\BrainDeadPipeline\Projects\PipelineBuild`. (This is the project the pipeline builds into.)

## Run the installer
From the cloned `uefn-mcp` repo on the box:

```powershell
powershell -ExecutionPolicy Bypass -File hydra\setup.ps1 -ProjectPath A:\BrainDeadPipeline\Projects\PipelineBuild
```

or via the wrapper:

```cmd
hydra\install.cmd -ProjectPath A:\BrainDeadPipeline\Projects\PipelineBuild
```

The installer is **idempotent** (safe to re-run). It:

1. Resolves + validates the project, the `.uefnproject`, the pipeline root, and the editor exe.
2. Finds a standalone Python (+ `pythonw`) and `pip install`s **pyautogui + pillow**.
3. Copies `uefn_pyrelay.py` + `uefn_cu_bridge.py` to the pipeline root.
4. Installs `init_unreal.py` into `<ProjectPath>\Content\Python\` (auto-arm on launch).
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
| `-PipelineRoot <path>` | Where runtime scripts + watchdog land (default: parent-of-parent of ProjectPath). |
| `-EditorExe <path>` | UnrealEditorFortnite shipping exe for relaunch (default: standard Epic path). |
| `-RelayPort` / `-CuPort` | Override `:8765` / `:8766` (also set the matching env vars below). |
| `-SkipNpm` / `-SkipTask` | Skip node deps / the scheduled task. |
| `-WhatIf` | Dry run — prints every action, changes nothing. |

Default `EditorExe` (HYDRA / standard install):
`C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\UnrealEditorFortnite-Win64-Shipping.exe`

## Then: launch UEFN once → DONE
Open the project in UEFN. On Python startup `init_unreal.py` arms the relay (`:8765`) and
spawns the CU bridge (`:8766`); the editor hosts the Verse Workflow Server (`:1962`).

Verify without restarting anything:

```cmd
netstat -an | findstr "1962 8765 8766"
```

All three should be `LISTENING`.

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

Relay/bridge spawn overrides honored by `init_unreal.py`: `UEFN_PYRELAY`, `UEFN_CU_BRIDGE`,
`UEFN_CU_PYTHONW` (force a specific `pythonw.exe`).

## Manual fallback (if Python-at-startup is off)
Arm the relay by hand in the UEFN Python console:

```python
import runpy; runpy.run_path(r'A:\BrainDeadPipeline\uefn_pyrelay.py')
```

The CU bridge can also be launched manually:

```cmd
pythonw A:\BrainDeadPipeline\uefn_cu_bridge.py
```

## Verify the build channel (live)
Call `compile_project` → it should drive a real build and return
`{numErrors, numWarnings, message, logs}`; `push_verse_changes` hot-reloads.

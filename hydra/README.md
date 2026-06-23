# hydra/ — one-shot installer for the full uefn-mcp automation stack

Everything needed to bring a **fresh Windows UEFN box** online out of the box. Run
`setup.ps1` once (after the manual prereqs) and a single UEFN launch arms all three
automation channels, with a watchdog that self-heals crashes.

## Layout
| File | Role |
|------|------|
| `setup.ps1` | The installer. Idempotent, parameterized (`-ProjectPath`, `-PipelineRoot`, `-EditorExe`, `-RelayPort`, `-CuPort`, `-SkipNpm`, `-SkipTask`, `-WhatIf`). Deploys scripts, installs Python deps, enables Python-at-startup, `npm install`, registers the watchdog task. |
| `install.cmd` | Thin wrapper that calls `setup.ps1` with `-ExecutionPolicy Bypass`. Forwards all args. |
| `SETUP-HYDRA.md` | The new-system guide: manual prereqs → one command → DONE, plus env vars + verification. |
| `uefn_pyrelay.py` | In-editor Python relay (`:8765`) — game-thread `unreal` API for `run_editor_python`. Deployed to the pipeline root. |
| `uefn_cu_bridge.py` | Standalone Computer-Use desktop bridge (`:8766`) — pyautogui full-screen capture + OS input. Deployed to the pipeline root. |
| `init_unreal.py` | Auto-arm hook. UEFN runs it on Python startup; arms the relay and spawns the CU bridge (detached, idempotent). Installed into `<Project>\Content\Python\`. |
| `uefn-watchdog.cmd` | Crash-recovery template (`@@...@@` tokens rewritten by the installer with this box's project/exe/log paths). Relaunches UEFN if it's gone or `:1962` stops listening. |

## Quick start
```powershell
powershell -ExecutionPolicy Bypass -File hydra\setup.ps1 -ProjectPath A:\BrainDeadPipeline\Projects\PipelineBuild
```
See `SETUP-HYDRA.md` for prereqs and details.

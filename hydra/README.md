# hydra/ — one-shot installer for the full uefn-mcp automation stack

Everything needed to bring a **fresh Windows UEFN box** online out of the box. Run
`setup.ps1` once (after the manual prereqs) and a single UEFN launch arms all three
automation channels, with a watchdog that self-heals crashes.

## Layout
| File | Role |
|------|------|
| `setup.ps1` | The installer. Idempotent, parameterized (`-ProjectPath`, `-PipelineRoot`, `-SharedScripts`, `-EditorExe`, `-RelayPort`, `-CuPort`, `-SkipNpm`, `-SkipTask`, `-WhatIf`). Deploys scripts, installs Python deps, enables Python-at-startup, `npm install`, registers the watchdog task. |
| `doctor.ps1` | Read-only health check. Proves the stack is armed or names the exact fault; exits non-zero on any fault. Changes nothing. |
| `install.cmd` | Thin wrapper that calls `setup.ps1` with `-ExecutionPolicy Bypass`. Forwards all args. |
| `SETUP-HYDRA.md` | The new-system guide: manual prereqs → one command → DONE, plus env vars + verification. |
| `uefn_pyrelay.py` | In-editor Python relay (`:8765`) — game-thread `unreal` API for `run_editor_python`. Deployed into `<Project>\Content\Python\`. |
| `uefn_cu_bridge.py` | Standalone Computer-Use desktop bridge (`:8766`) — pyautogui full-screen capture + OS input. Deployed into `<Project>\Content\Python\`. |
| `init_unreal.py` | Auto-arm hook. UEFN runs it on Python startup; arms the relay and spawns the CU bridge (detached, idempotent). Deployed into `<Project>\Content\Python\`. |
| `uefn-watchdog.cmd` | Crash-recovery template (`@@...@@` tokens rewritten by the installer with this box's project/exe/log paths). Relaunches UEFN if it's gone or `:1962` stops listening. |

## Quick start
```powershell
# 1. dry run first - prints every action, changes nothing
npm run setup -- -ProjectPath C:\GameDev\UEFN\MyIsland -WhatIf

# 2. install
npm run setup -- -ProjectPath C:\GameDev\UEFN\MyIsland

# 3. launch UEFN once, then prove it armed
npm run doctor -- -ProjectPath C:\GameDev\UEFN\MyIsland
```

`doctor` is the supported verification. It checks port **ownership by PID**, not
just that something is listening — a port answering from the wrong process is the
exact class of false-green this tooling exists to catch.

See `SETUP-HYDRA.md` for prereqs and details.

## The project is self-contained
All three runtime scripts are deployed into `<Project>\Content\Python\`, which is
also the second entry in `init_unreal.py`'s search order:

```
env override (UEFN_PYRELAY / UEFN_CU_BRIDGE)  ->  in-project  ->  pipeline root
```

The installer therefore writes exactly the paths the hook reads. It previously
wrote the relay and bridge to `$PipelineRoot` while the hook read a hardcoded
`A:\BrainDeadPipeline`; the two agreed only by coincidence on one box, and
disagreed **silently** everywhere else. `-PipelineRoot` now only hosts the
watchdog and its log, plus an optional fleet-shared script copy under
`-SharedScripts` (point other projects at it with `UEFN_PIPELINE_ROOT`).

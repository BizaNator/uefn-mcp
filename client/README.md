# client/ — local compile farm

This directory is the **on-machine** UEFN automation + compile worker. It is
**not** a hosted MCP tool pack and **not** a Cloudflare Worker. The compile
**broker**, Vectorize, and site live in BiloxiStudios/VerseIsland. This repo is
canonical for the Windows worker (VISL-85/23).

Everything needed to bring a **fresh Windows UEFN box** online out of the box. Testers
should start with the repo-root one-liner (`irm https://uefnmcp.com/install.ps1 | iex`)
— the script is public; the checkout is the private `BizaNator/uefn-mcp` repo (`gh auth login`).
It clones to `%LOCALAPPDATA%\uefn-mcp` and writes `CONNECT.md` (paste-to-agent is one line). Then run
`setup.ps1` once (or pass `-ProjectPath` to the one-liner) and a single UEFN launch
arms all three automation channels. Scheduled crash-recovery is opt-in
(`-RegisterWatchdog`); default desktop installs create no ONSTART / reboot tasks.

**Compile worker (outbound-only):** `compile_worker.py` polls `BROKER_URL/work`
with `X-Broker-Key`, compiles locally via `scripts/compile-once.mjs`, POSTs the
result. Optional `DIGEST_DIR_WIN` uploads platform digests (`POST /digests`,
VISL-6). Provision a new box with `provision_worker.cmd` (does **not** install
the broker).

## Layout
| File | Role |
|------|------|
| `../install.ps1` | Workstation bootstrap (site one-liner). Clone/update `%LOCALAPPDATA%\uefn-mcp`, `npm install`, write `CONNECT.md` + one-line paste-to-agent. `-ProjectPath` calls `setup.ps1` then merge-writes island `.mcp.json` + `UEFN-MCP-CONNECT.md`. `-UpdateOnly` ff-pulls without arming. `-RegisterDailyUpdate` is opt-in (VISL-444, daily, never ONSTART). `-VerbosePaste` dumps the old full brief. |
| `setup.ps1` | Project arming. Idempotent (`-ProjectPath`, `-PipelineRoot`, `-SharedScripts`, `-EditorExe`, `-RelayPort`, `-CuPort`, `-EpicMcpUrl`, `-SkipNpm`, `-SkipTask`, `-RegisterWatchdog`, `-WhatIf`). Deploys scripts into `Content\Python`, enables Python + Epic toolsets, merge-writes `.mcp.json` + `.cursor/mcp.json`, merges Epic MCP Editor Preferences (`EditorPerProjectUserSettings.ini` ServerPortNumber/ServerUrlPath), `npm install`. Watchdog **task** is opt-in (VISL-440). |
| `remove_scheduled_tasks.cmd` | VISL-440/444: delete `UEFN-Watchdog` / `UEFN-Compile-Worker` / `UEFN-Compile-Worker-Watchdog` / `UEFN-MCP-Update` if present. |
| `doctor.ps1` | Read-only health check. Proves the stack is **armed** or names the exact fault; exits non-zero on any fault. Changes nothing. Also checks the editor's Windows session and compares the editor's resolved paths against this shell's. `-Canary` adds the check below. |
| `canary_verdict.py` | The canary **verdict core** — the single implementation, shared with the compile broker (hence Python). Pure function → `{identity_ok, compiled, packages, verdict, evidence_line}`, tri-state `PASS`/`FAIL`/`INDETERMINATE`. `doctor.ps1` and `canary.mjs` call it; neither reimplements it. |
| `test_canary_verdict.py` | Its tests (`npm run test:canary`), pinned to verbatim 41.30 log lines. |
| `../scripts/canary.mjs` | The **authoritative** check (`npm run canary`). Orchestration only: write known-bad → save → compile → ask the core. A PASS on the bogus half means the stack is rubber-stamping. |
| `install.cmd` | Thin wrapper that calls `setup.ps1` with `-ExecutionPolicy Bypass`. Forwards all args. |
| `SETUP.md` | The new-system guide: manual prereqs → one command → DONE, plus env vars + verification. |
| `uefn_pyrelay.py` | In-editor Python relay (`:8765`) — game-thread `unreal` API for `run_editor_python`. Deployed into `<Project>\Content\Python\`. |
| `uefn_cu_bridge.py` | Standalone Computer-Use desktop bridge (`:8766`) — screen capture + OS mouse/keyboard input through ctypes (standard library only, no pip packages). Deployed into `<Project>\Content\Python\`. |
| `init_unreal.py` | Auto-arm hook. UEFN runs it on Python startup; arms the relay and spawns the CU bridge (detached, idempotent). Deployed into `<Project>\Content\Python\`. |
| `uefn-watchdog.cmd` | Crash-recovery template (`@@...@@` tokens rewritten by the installer with this box's project/exe/log paths). Relaunches UEFN if it's gone or `:1962` stops listening. |
| `local_digest_db.py` | Local digest → SQLite (VISL-277). Built on the box; never packed. |
| `compile_worker.py` / `compile_worker.cmd` | Outbound broker poll + local compile (VISL-85). |
| `digest_publish.py` / `digest_publish.cmd` | HYDRA platform-digest publish. `poll` claims `GET /digest/refresh` outbound (no inbound port). `publish` runs once. Token: `DIGEST_PUBLISH_TOKEN` in `worker.env`. |
| `register_digest_refresh_task.cmd` | Opt-in `UEFN-Digest-Refresh` weekly Thursday. `/register` only. Never ONSTART. |
| `provision_worker.cmd` | Stamp worker.env + `run_worker.cmd` on a new build VM (VISL-23). ONSTART tasks only with `/registerstartup` or `/headless` (VISL-440). |

## Quick start
```powershell
# 0. workstation bootstrap (no clone-by-hand) — default: %LOCALAPPDATA%\uefn-mcp
irm https://uefnmcp.com/install.ps1 | iex
#    or with a project: iex "& { $(irm https://uefnmcp.com/install.ps1) } -ProjectPath C:\GameDev\UEFN\MyIsland"

# 1. dry run first - prints every action, changes nothing
npm run setup -- -ProjectPath C:\GameDev\UEFN\MyIsland -WhatIf

# 2. install
npm run setup -- -ProjectPath C:\GameDev\UEFN\MyIsland

# 3. launch UEFN once, then prove it armed
npm run doctor -- -ProjectPath C:\GameDev\UEFN\MyIsland

# 4. prove it actually WORKS (writes a .verse module + compiles twice)
npm run canary -- --project C:\GameDev\UEFN\MyIsland --run
```

`doctor` checks port **ownership by PID**, not just that something is listening — a
port answering from the wrong process is the exact class of false-green this tooling
exists to catch.

But **doctor tests arm-ness, not function**, and only the **canary** is authoritative.
A stack can pass every doctor check and still do no work: if the editor and the tooling
resolve different paths, nothing errors, the port stays open, the process stays alive,
and the job hangs to timeout with an empty log. The canary feeds the stack source whose
*correct* answer is a compile FAILURE — FAIL means honest, PASS means rubber stamp.

See `SETUP.md` for prereqs and details.

## The project is self-contained
All three runtime scripts are deployed into `<Project>\Content\Python\`, which is
also the second entry in `init_unreal.py`'s search order:

```
env override (UEFN_PYRELAY / UEFN_CU_BRIDGE)  ->  in-project  ->  pipeline root
```

The installer therefore writes exactly the paths the hook reads. It previously
wrote the relay and bridge to `$PipelineRoot` while the hook read a hardcoded
`A:\UEFNPipeline`; the two agreed only by coincidence on one box, and
disagreed **silently** everywhere else.

`-PipelineRoot` now hosts only the watchdog and its log. The shared script tier is
separate and defaults to `C:\UEFN\Shared` (override with `UEFN_PIPELINE_ROOT` or
`-SharedScriptsRoot`); `-SharedScripts` writes there, which is the same place the
hook searches. **Never a drive letter** — mapped and `subst` letters live in the
logon token of the session that created them, so they resolve for the editor
(session 1 here) and not for an agent shell (session 0 here).

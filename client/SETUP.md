# uefn-mcp — fresh Windows UEFN box setup (client pipeline)

Get the **entire** uefn-mcp automation stack working out of the box on a clean Windows
UEFN machine. The **first** command is the workstation bootstrap (no clone-by-hand).
Then `client\setup.ps1` arms the in-editor relay; one UEFN launch brings all three
channels online. Crash-recovery scheduled tasks are **opt-in** (VISL-440).

The reference setup is a dedicated Windows build/test workstation, but the
installer is parameterized — nothing is hardcoded to `PipelineBuild`.

## What you get after setup
A single UEFN launch auto-arms three loopback channels (no firewall rules, no file shares):

| Port | Channel | uefn-mcp tools |
|------|---------|----------------|
| `127.0.0.1:1962` | Verse Workflow Server (hosted by the editor) | `compile_project`, `push_verse_changes` |
| `127.0.0.1:8765` | In-editor Python relay (`uefn_pyrelay.py`, game-thread `unreal` API) | `run_editor_python` + editor/asset tools |
| `127.0.0.1:8766` | Computer-Use desktop bridge (`uefn_cu_bridge.py`, standard-library screen capture + input) | `cu_screenshot`, `cu_click`, `cu_type`, `cu_key`, `cu_hotkey`, `cu_scroll`, `cu_drag`, `cu_move` |

**Scheduled tasks are off by default.** A desktop install must not silently create
ONSTART, reboot, or minute-watchdog tasks. The optional **UEFN-Watchdog** task
(every 3 min) relaunches UEFN if it crashes or `:1962` stops listening; pass
`-RegisterWatchdog` (alias `-RegisterStartupTask` / `-HeadlessWorker`) or answer
**yes** at the interactive prompt. Recovery is ~60s and uses cached Epic Launcher
creds — only appropriate on a dedicated compile-farm box.

Headless compile-farm ONSTART worker tasks are a separate opt-in:
`client\provision_worker.cmd … /registerstartup` (alias `/headless`).

### Remove already-created tasks

```bat
schtasks /Delete /TN "UEFN-Watchdog" /F
schtasks /Delete /TN "UEFN-Compile-Worker" /F
schtasks /Delete /TN "UEFN-Compile-Worker-Watchdog" /F
schtasks /Delete /TN "UEFN-MCP-Update" /F
client\remove_scheduled_tasks.cmd
```

## Manual PREREQS (one-time, need the desktop / a human)
The installer can't do these — they require interactive sign-in, hardware, and the UEFN UI.

1. **Epic Games Launcher signed in to the dev account.** Sign in once so the auth token
   caches on disk. The watchdog's auto-relaunch relies on this cache (valid for days). If the
   launcher is signed out, a relaunch lands on the login screen and stalls until someone signs in.
2. **GPU present + drivers installed.** UEFN/Fortnite needs a real GPU; this is a workstation/
   build host, not a headless VM.
3. **Auto-login recommended** (`AutoAdminLogon=1`) so the box boots straight into the
   interactive desktop session — the CU bridge must run in that session (session 1) to see and
   drive the screen. On a dedicated build host this is already set.
4. **Node 18+**, **GitHub access to this private repo**, and a real Python (miniconda or
   python.org) installed. The one-liner script is public on uefnmcp.com; the checkout is
   `BizaNator/uefn-mcp` (private). Prefer GitHub CLI (`winget install GitHub.cli` then
   `gh auth login`). Git for Windows is enough only if credentials already work.
   `client\setup.ps1` locates Python from `%USERPROFILE%` and `PATH` and does **not**
   install Node/Python/Git/gh themselves. Override with `UEFN_CU_PYTHON` /
   `UEFN_CU_PYTHONW` if you need a specific interpreter.
5. **Create the UEFN project once.** Launch UEFN, sign in, create a project from any island
   template, and save it somewhere the **shell** can reach, e.g. `C:\GameDev\UEFN\MyIsland` —
   *not* on a session-scoped drive letter (see [the `A:` trap](#script-resolution-and-the-a-trap)).

## Run the installer

### 1. Workstation bootstrap (no clone-by-hand)

Default checkout: **`%LOCALAPPDATA%\uefn-mcp`**. The site serves this repo's
[`install.ps1`](../install.ps1) **publicly**. The git checkout is still the **private**
`BizaNator/uefn-mcp` repo — the box needs `gh auth login` (or working Git credentials):

```powershell
irm https://uefnmcp.com/install.ps1 | iex
```

Fetch order: `gh repo clone` for a first checkout; updates prefer
`git fetch origin` + `git merge --ff-only origin/main` (`npm run update` /
`install.ps1 -UpdateOnly`). Do **not** run `gh repo sync .` (destination must
be `owner/repo`; this repo is not a fork). If neither git nor `gh` can fetch, the
script exits with `gh auth login` steps and does **not** leave a partial install dir.

Hosted workers auto-deploy from VerseIsland (Workers Builds). This client does
not auto-deploy. Stdio boot ff-pulls when safe (default ON). Opt out with
`UEFN_MCP_AUTO_UPDATE=0`. If still stale, `client_status.update` carries the
site irm UpdateOnly cue. Optional daily task:
`install.ps1 -RegisterDailyUpdate` (never ONSTART).

If local `install.ps1` is hard-wrapped / fails to parse on Windows PowerShell 5.1,
recover with `iex "& { $(irm https://uefnmcp.com/install.ps1) } -UpdateOnly"`.

That fetches/updates the repo, runs `npm install`, and writes:

- `%LOCALAPPDATA%\uefn-mcp\CONNECT.md` — the self-contained **paste-to-agent** brief
  (mcpServers JSON with the **real** absolute path to `index.js` and
  `HOSTED_MCP_URL`). Console output is **one line** pointing at that file.
  Do **not** add a second remote `mcpServers` entry for uefnmcp.com
- with `-ProjectPath`: merge-written `<island>/.mcp.json` + `<island>/.cursor/mcp.json`
  (`uefn-mcp` stdio + `uefn-epic` HTTP) plus `<island>\UEFN-MCP-CONNECT.md`. The
  brief says **verify** those files (do not hand-author JSON from scratch)

`HOSTED_MCP_KEY` is not required. First hosted call opens the system browser (OAuth).

Bootstrap **and** arm a project in one go (calls `client\setup.ps1` after npm):

```powershell
iex "& { $(irm https://uefnmcp.com/install.ps1) } -ProjectPath C:\GameDev\UEFN\MyIsland"
```

From an existing checkout: `.\install.ps1` or `install.cmd` (optionally `-ProjectPath …`).
Re-write `CONNECT.md` any time with `npm run print-mcp-config` (add `-- --verbose` for the old full dump).

### 2. Project arming (`client\setup.ps1`)

When you already have the checkout and only need to arm a UEFN tree. **Dry-run first** —
it writes into the project:

```powershell
npm run setup -- -ProjectPath C:\GameDev\UEFN\MyIsland -WhatIf   # prints every action, changes nothing
npm run setup -- -ProjectPath C:\GameDev\UEFN\MyIsland
```

Equivalent direct invocations:

```powershell
powershell -ExecutionPolicy Bypass -File client\setup.ps1 -ProjectPath C:\GameDev\UEFN\MyIsland
```
```cmd
client\install.cmd -ProjectPath C:\GameDev\UEFN\MyIsland
```

There is deliberately **no `postinstall` hook**: installing into a project needs a project
path that `npm install` cannot know, and silently writing into a UEFN tree as a side effect
of installing dependencies would be wrong. The bootstrap one-liner therefore only writes
the MCP checkout; project files change only when you pass `-ProjectPath`.

The installer is **idempotent** (safe to re-run). It:

1. Resolves + validates the project, the `.uefnproject`, the pipeline root, and the editor exe.
2. Finds a standalone Python (+ `pythonw`). The Computer-Use bridge needs **no packages** (any
   Python 3 runs it); `pillow` is installed only because `capture_device_icons` uses it.
3. Deploys `uefn_pyrelay.py`, `uefn_cu_bridge.py`, `uefn_virtual_gamepad.py` and
   `init_unreal.py` into `<ProjectPath>\Content\Python\`. The project becomes
   self-contained: it carries everything needed to arm itself, and the scripts are visible
   to agent tooling. See [Script resolution](#script-resolution-and-the-a-trap).
4. With `-SharedScripts`, *additionally* mirrors the relay, bridge and gamepad adapter into the pipeline root
   for a fleet-shared copy. Purely additive — the in-project copies still win.
5. Sets `pythonExperimental.bEnablePythonForProject = true` **and**
   `toolsets.bEnableToolsetsForProject = true` in the `.uefnproject` (JSON edit,
   all other keys preserved; backs up to `*.uefnproject.bak` first). Python-at-startup
   runs `init_unreal.py`. Epic toolsets need a full editor relaunch.
6. Merge-writes `<ProjectPath>\.mcp.json` and `<ProjectPath>\.cursor\mcp.json`
   (`uefn-mcp` stdio + `uefn-epic` HTTP). Unrelated `mcpServers` keys are kept.
   `.mcp.json` is the Claude Code / shared file; `.cursor/mcp.json` is Cursor
   project MCP (same JSON). Override the Epic URL with `-EpicMcpUrl`
   (setup configures auto-start on `http://127.0.0.1:8010/mcp`; Epic's documented default is `http://127.0.0.1:8000/mcp`). Also merge-writes
   `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Config\WindowsEditor\EditorPerProjectUserSettings.ini`
   so Epic's Editor Preferences MCP bind matches that URL:
   `[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]`
   `ServerUrlPath=/mcp`, `ServerPortNumber=<from URL>`, `bAutoStartServer=True` (Epic's server starts with the editor),
   `bEnableToolSearch=True`. These settings are setup prerequisites; `launch_editor` /
   `relaunch_editor.ps1` do not rewrite them. The guarded lifecycle requires current
   operator intent, uses graceful close with known-clean state for a relaunch, preserves
   project/Verse content, and waits for functional relay and owned-listener readiness.
   It never force-kills or retries an uncertain outcome.
7. Runs `npm install` in the uefn-mcp repo.
8. Renders `uefn-watchdog.cmd` into the pipeline root with **this box's** project/exe/log paths.
   Does **not** register `UEFN-Watchdog` unless you passed `-RegisterWatchdog` /
   `-RegisterStartupTask` / `-HeadlessWorker`, or answered yes at the prompt (VISL-440).
9. Prints a "what's armed" summary.

### Useful flags

| Flag | Effect |
|------|--------|
| `-PipelineRoot <path>` | Where the watchdog + its log land (default: parent-of-parent of ProjectPath). Runtime scripts no longer depend on this. |
| `-SharedScripts` | Also drop the relay + bridge in `-PipelineRoot` for a fleet-shared copy. |
| `-EditorExe <path>` | UnrealEditorFortnite shipping exe for relaunch (default: standard Epic path). |
| `-RelayPort` / `-CuPort` | Override `:8765` / `:8766` (also set the matching env vars below). |
| `-EpicMcpUrl` | Loopback Epic HTTP URL written as `uefn-epic`. Valkyrie is the internal name for Epic's UEFN MCP toolsets (Toolset Registry). Setup default `http://127.0.0.1:8010/mcp` (Epic's documented default is `http://127.0.0.1:8000/mcp`). |
| `-SkipNpm` / `-SkipTask` | Skip node deps / the scheduled task (`-SkipTask` is the default after VISL-440). |
| `-RegisterWatchdog` / `-RegisterStartupTask` / `-HeadlessWorker` | Opt-in: register `UEFN-Watchdog` (every 3 min). |
| `-LanPort` / `-SkipLanFirewall` | LAN endpoint port (default `8767`) / skip its Windows firewall rule (Private profile, `RemoteAddress LocalSubnet,100.64.0.0/10`). |
| `-WhatIf` | Dry run — prints every action, changes nothing. |

Default `EditorExe` (standard install):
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

Doctor also reports:

| Check | Why |
|---|---|
| `editor-session` | Which Windows session hosts the editor. **Session 0 is a hard fault** — no GPU there, and a session-0 editor returns compile PASS without really compiling. |
| `both-sides` | What the **editor** resolved (from its `init_unreal: RESOLVED` log line) versus what resolves **from this shell**. Disagreement is the fault, not absence. |

## Doctor is not enough: `npm run canary`
**Doctor tests arm-ness, not function.** A stack can pass every check above and still do no
work. The failure mode that motivated this (the compile broker): the editor watches
one gate directory while the worker writes to another. Nothing errors. The port is open, the
process is alive, the job hangs to timeout with nothing in any log. Every liveness check
passes, because every component genuinely *is* alive. `editor-open ≠ worker-registered ≠
bridge-up` — three layers that fail independently.

The canary verifies **output** instead of plumbing. It feeds the stack a deliberately bogus
module whose *correct* answer is a compile **FAILURE**:

- returns **FAIL** → honest, it really is compiling → clear it
- returns **PASS** → **rubber stamp**, it is not actually compiling → quarantine, do no real
  work until it re-passes

```powershell
npm run canary -- --project C:\GameDev\UEFN\MyIsland          # dry run: shows the plan, touches nothing
npm run canary -- --project C:\GameDev\UEFN\MyIsland --run    # writes a .verse module + compiles twice
powershell -File client\doctor.ps1 -ProjectPath ... -Canary    # doctor + canary in one go
```

### How it is built
The verdict core is **`client/canary_verdict.py`** — Python, because it is **shared with
the compile broker**. `doctor.ps1` and `scripts/canary.mjs` both *call* it; neither
reimplements it. One implementation, no drift. `canary.mjs` only sequences
write → save → compile and asks the core for every verdict.

The core is a pure function: project root + log path → `{identity_ok, compiled, packages,
verdict, evidence_line}`. `identity_ok` and `compiled` stay **separate fields** so a caller
cannot collapse them — they are orthogonal.

Rules it enforces, all load-bearing:

1. **Tri-state, never boolean:** `PASS` / `FAIL` / `INDETERMINATE`. Unknown, unreadable,
   `not_ingested`, or unprovable identity are all `INDETERMINATE` and do **not** satisfy the
   gate. Absence of failure is not a pass.
2. **The known-good half asserts three things separately** — `identity_ok` **and**
   `packages >= 1` **and** `SUCCESS`. This is the trap most likely to be coded wrong:
   **`VerseBuild: SUCCESS` is emitted identically whether packages compiled or nothing was
   ingested at all**, so a known-good half that greps for `SUCCESS` passes on an editor that
   compiled nothing. Positive-pass gating does not save you when the positive signal is the
   ambiguous one.
3. **Save before reading.** UEFN only ingests a just-written `.verse` after a **save**. The
   canary calls `save_editor` before every compile; without it the log shows `No packages
   found requiring compilation`, which is "not yet", not a result. Treating it as either a
   pass or a fail produces a false verdict in *both* directions — hence `INDETERMINATE`.

Only the canary is authoritative. Doctor tells you a port is owned by the right PID; the
canary tells you the thing behind that port still does its job.

Run the core's own tests with `npm run test:canary` (and `npm run test:identity` for the
instance-identity logic). Both are pure — no editor, no ports, no network.

## Build verdicts: read the log, never the RPC
`get_build_status.errorCount` and `compile_project`'s reply are **advisory** and can carry the
*previous* build's numbers. The build **log** is the sole source of truth.

UEFN also numbers concurrent editor instances `UnrealEditorFortnite.log`, `_2.log`, `_3.log`,
and *newest by mtime is not the same question as whose build it is*. Observed here with three
editors running: `_2.log` held our project's digests and a real incremental `SUCCESS`, while
`.log` and `_3.log` held only `VerseProject/FortniteGame` — so a naive read reported success
from an instance that had never compiled this project.

`get_build_status`, `get_verse_errors` and `watch_build` now prove instance identity via the
`VerseProject/<ProjectName>` digest path, sweep sibling logs newest-first, and **raise** when
no log can be proven rather than reporting a stranger's verdict. Their replies carry
`logFile`, `projectName` and `identityProven`.

Set **`UEFN_PROJECT_PATH`** (or `UEFN_PROJECT_NAME`) so the project name can be derived —
without it identity cannot be judged and verdicts are flagged `identityProven: false`.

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
the env vars still let a deliberate shared install win. The shared tier is
`UEFN_PIPELINE_ROOT`, defaulting to **`C:\UEFN\Shared`** — a real local path, deliberately
**not a drive letter** (see below). `setup.ps1 -SharedScripts` writes to that same root, so
there is no path the installer writes but the hook does not read.

Three things were learned the hard way on 2026-07-30 and are worth not re-deriving:

**1. `A:` is session-scoped, and here is the mechanism.** From inside the editor,
`os.path.exists("A:\\UEFNPipeline")` returned `True`. From every agent shell — Git Bash
and PowerShell alike — it was `False`, and `A:` appeared in neither `net use`,
`HKCU:\Network`, nor the volume list, while `B:`/`H:`/`R:`/`S:`/`V:` all did.

The reason: **mapped and `subst`-style drive letters live in the logon token of the session
that created them.** Measured on this box — the UEFN editor runs in **session 1** (the
interactive desktop) while an agent shell runs in **session 0**. Different sessions, different
tokens, different drive mappings. A plain `ssh`/service logon token does not carry the
interactive session's letters at all.

**Consequence: agents cannot read or edit scripts stored there — including the scripts
driving their own bridge.** Never put anything load-bearing on a drive letter that is not a
real local or mapped volume; use a real local path or a UNC. `doctor.ps1` reports both session
IDs and flags the disagreement explicitly.

**2. Arm failure used to be silent.** The installer wrote the relay and bridge to
`$PipelineRoot` while the hook read the hardcoded `A:\UEFNPipeline` — paths that
matched only by coincidence on one box. When the path stopped resolving, the in-project
fallback did not exist either, and the `try/except` printed only on *exception*, never on
not-found. `:8765` was simply dead with nothing in the editor log to say why. Both scripts
now log **which path armed**, and warn loudly when none did — and `init_unreal.py` emits a
single `RESOLVED` line naming what it resolved and which session it is in, so `doctor.ps1`
can print the editor's view beside its own. A mismatch between the two presents as a silent
hang, not an error, so neither half alone would reveal it.

**3. A session-0 editor is a rubber stamp.** An editor running in session 0 has no GPU and can
return compile **PASS without actually compiling**. Implausibly clean verdicts should always
trigger a check of which session the editor is in — `doctor.ps1` treats session 0 as a hard
fault.

## uefn-mcp env vars
Register uefn-mcp as **one stdio** MCP server (`node <repo>\index.js`) on the **same box as UEFN**.
The bootstrap default `<repo>` is `%LOCALAPPDATA%\uefn-mcp`.
The same process also serves **LAN mode**: Streamable HTTP MCP at `http://<this-pc>:8767/mcp`,
authenticated with the caller's uefnmcp API key or OAuth token (owner + studio members only; see
below). Hosted KB is a Streamable HTTP *client* to `https://uefnmcp.com/mcp`. Off-LAN, use SSH
(`docs/REMOTE-EDITOR-OVER-SSH.md`).
Cloud grounding is included in this stdio process — do **not** add a second `mcpServers` remote
entry for uefnmcp.com. Defaults match this setup; override only for non-default ports/paths:

| Var | Default | Meaning |
|-----|---------|---------|
| `UEFN_PROJECT_PATH` | | Island folder that contains the `.uefnproject` |
| `UEFN_CONTENT_ROOT` | `<ProjectPath>\Content\` | **Epic-enforced authored / import root.** Never drop imported assets at the island root — imports outside Content can show in the editor but fail validation. |
| `UEFN_PROJECT_ROOT` | `<ProjectPath>\Content\Verse\` | This product’s Verse-source convention (or `...\Plugins\<Plugin>\Content\Verse\`). **Not an Epic requirement.** Do not treat Verse as the project root. Do not import assets into the Verse folder — props/UMG/uassets belong elsewhere under `Content`. |
| `HOSTED_MCP_URL` | `https://uefnmcp.com/mcp` | Hosted knowledge `/mcp`. Empty disables. |
| `HOSTED_MCP_KEY` | | Optional CI/override Bearer (`uefn_sk_*`) in **this same** env |
| `VERSE_WORKFLOW_HOST` / `VERSE_WORKFLOW_PORT` | `127.0.0.1` / `1962` | Verse build server |
| `UEFN_RELAY_HOST` / `UEFN_RELAY_PORT` | `127.0.0.1` / `8765` | in-editor Python relay |
| `CU_BRIDGE_HOST` / `CU_BRIDGE_PORT` | `127.0.0.1` / `8766` | Computer-Use bridge |
| `UEFN_LAN` / `UEFN_LAN_PORT` | `1` / `8767` | LAN HTTP MCP endpoint; `UEFN_LAN=0` = `127.0.0.1` only |
| `UEFN_MCP_HTTP` | `1` | `0` = no HTTP endpoint (stdio only) |
| `UEFN_LOG_DIR` / `FORTNITE_LOG_DIR` | `%LOCALAPPDATA%\…\Saved\Logs` | log scan roots |

**Sign in once** on the first hosted call — the system browser opens for Discord/OpenAuth.
Loopback redirect is `http://127.0.0.1:<ephemeral-port>/callback`. `HOSTED_MCP_KEY` is a
CI/override, not the default. Cloud-only (no UEFN, connect the client straight to
`https://uefnmcp.com/mcp`) is optional/advanced.

Overrides honored by `init_unreal.py` — all optional, the in-project copies are found without them:

| Var | Effect |
|-----|--------|
| `UEFN_PYRELAY` | Absolute path to `uefn_pyrelay.py`. Wins over the in-project copy. |
| `UEFN_CU_BRIDGE` | Absolute path to `uefn_cu_bridge.py`. Wins over the in-project copy. |
| `UEFN_PIPELINE_ROOT` | Directory searched **last** for both scripts (the `-SharedScripts` mirror). Defaults to the legacy `A:\UEFNPipeline`. |
| `UEFN_CU_PYTHONW` | Force a specific `pythonw.exe` for the bridge. |

### LAN mode: drive the editor from another machine

The stdio server also serves MCP over Streamable HTTP so agents on your LAN can drive the editor without SSH.

- **URL:** `http://<editor-pc>:8767/mcp` (bound to `0.0.0.0`, on by default).
- **Auth:** every request needs `Authorization: Bearer <token>`, where the token is the caller's own **uefnmcp API key** (`uefn_sk_…`, from the uefnmcp.com portal) or the **OAuth access token** it already uses for `https://uefnmcp.com/mcp`. The client checks it with `GET https://uefnmcp.com/mcp/whoami` and allows the caller if it is the account signed in on this client (`HOSTED_MCP_KEY` or the stored OAuth sign-in), or **any member of a uefnmcp studio that account belongs to, viewers included**. Everything else gets `401`. Allowed results are cached for 10 minutes, with a 1-hour grace if uefnmcp.com is unreachable.
- **Who is calling:** each new session and each denied request is logged to stderr as `[uefn-mcp lan] … <ip> uid=<uid>`. Tokens are never logged.
- **Ports:** only the authenticated MCP endpoint is on the LAN. The raw Python relays (`:8765`, `:8766`), the Verse Workflow Server (`:1962`) and Epic's MCP (setup uses `:8010`; Epic's documented default is `:8000`) stay on `127.0.0.1`. `call_epic_mcp` (UEFN) and `call_unreal_mcp` (Unreal Engine, `:8011`) are the loopback-only relays and run as part of that authenticated session (no unauthenticated path).
- **Firewall:** `client\setup.ps1` adds an inbound rule for TCP 8767 on the **Private** profile, `RemoteAddress LocalSubnet,100.64.0.0/10` (LAN plus Tailscale CGNAT peers; run it elevated, or it prints the command; `-SkipLanFirewall` to skip, `-LanPort` to change). When run elevated, setup widens an older LocalSubnet-only rule to that range. The rule only opens the port on networks Windows classes as **Private**; if a public Wi-Fi network is marked Private, the port is open there too, so check the network profile or set `UEFN_LAN=0` when travelling.
- **Cleartext:** the LAN endpoint is plain HTTP, so bearer tokens (uefnmcp keys / OAuth tokens) travel unencrypted on the LAN. Use it only on networks you trust.
- **Hosted calls run as the caller:** uefnmcp.com calls made in a LAN session (hosted KB, skills, compile_check, share_screenshot) use the caller's own token, never the editor owner's. Editor tools (Python relay, cu_*, compile) run locally on the editor PC.
- **DNS-rebinding guard:** requests must use a localhost / private-LAN IP, a dotless machine name or a `.local`/`.lan`/`.home.arpa`/`.internal`/`.ts.net` (Tailscale MagicDNS) Host; a browser Origin must match the same rule (no Origin is fine). Extra names: `UEFN_LAN_ALLOWED_HOSTS=name1,name2`.
- **Status:** `client_status.lanMode` and `npm run doctor` report the listen address, owner sign-in and active LAN sessions.
- **Opt out:** `UEFN_LAN=0` binds `127.0.0.1` only; `UEFN_MCP_HTTP=0` turns the HTTP endpoint off. `UEFN_LAN_PORT` changes the port. Only one stdio process can own the port; later ones log that the port is in use and stay stdio-only.
- **Requirement:** the editor PC's client must be signed in to uefnmcp (run any hosted tool once, or set `HOSTED_MCP_KEY`), so it knows whose studio to admit.

Connect from a LAN agent (Claude Code example):

```bash
claude mcp add --transport http uefn-lan http://<editor-pc>:8767/mcp \
  --header "Authorization: Bearer $UEFNMCP_KEY"
```

Generic `.mcp.json` / Cursor entry:

```json
{
  "mcpServers": {
    "uefn-lan": {
      "type": "http",
      "url": "http://<editor-pc>:8767/mcp",
      "headers": { "Authorization": "Bearer ${env:UEFNMCP_KEY}" }
    }
  }
}
```

## Manual fallback (if Python-at-startup is off)

> **Can't find the Python toggle?** You normally don't need it: running `client\setup.ps1 -ProjectPath <folder>`
> (or the agent setup step after install) turns on Python (`pythonExperimental.bEnablePythonForProject`) and
> Toolsets (`toolsets.bEnableToolsetsForProject`) under `dataSets.experimental` in the `.uefnproject`, and sets
> Epic's MCP server to auto-start (`bAutoStartServer=True` in `EditorPerProjectUserSettings.ini`). `install.ps1`
> does not run `setup.ps1` yet, so run it yourself once per project. Then fully close and relaunch the editor;
> project settings are only read at load.
>
> Manual fallback: in UEFN, open the **Project** menu and choose **Project Settings**, then scroll to
> **Beta Access** at the bottom (or search "Python") and turn on **Python Editor Scripting**, plus **UEFN MCP
> Toolsets** if you also use Epic's MCP server. It is not in **Editor Preferences**; the two windows look alike.
> Fully relaunch the editor afterwards. When Python is live, **Tools → Execute Python Script** appears.
> A startup `LogPython: Python disabled via CVar 'Engine.Python.IsEnabledByDefault'` line alone does not prove
> Python is still off: it can be enabled later in the same session. The guarded lifecycle discovers the actual
> `EnablePythonInUEFN` schema before one approved call and waits for the exact editor's owned relay listener
> and functional nonce/PID/project response. Check later initialization and current readiness before deciding
> on recovery; the initial disabled line or an `ARMED` log alone does not justify another launch.
> Editing `Engine.ini` does not override the project setting. If the Beta
> Access section is missing entirely, the build or account may not have the beta yet: update UEFN, and if it is
> still missing, ask on the Epic forums (setup's `.uefnproject` flags may have no effect until it appears).
> (Menu path from community reports on the Epic forums, Jun to Oct 2026; not an Epic doc.)

Arm the relay by hand in the UEFN Python console — the scripts live in the project now:

```python
import runpy; runpy.run_path(r'C:\GameDev\UEFN\MyIsland\Content\Python\uefn_pyrelay.py')
```

The CU bridge can also be launched manually (from the logged-on desktop — started from an SSH
shell or a service it is in session 0, has no desktop, and exits without binding the port):

```cmd
pythonw C:\GameDev\UEFN\MyIsland\Content\Python\uefn_cu_bridge.py
```

## Verify the build channel (live)
Call `compile_project` → it should drive a real build and return
`{numErrors, numWarnings, message, logs}`; `push_verse_changes` hot-reloads.

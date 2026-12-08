---
name: uefn-mcp-setup
description: Install and Connect uefn-mcp on a Windows UEFN box — one stdio MCP server, OAuth to hosted KB, arm the in-editor relay, doctor/canary verify, and LAN mode (other PCs' agents drive this editor over http://<editor-pc>:8767/mcp with their uefnmcp key; owner + studio members). Use when adding/installing uefn-mcp, wiring mcp.json, diagnosing a broken desktop install, connecting an agent from another LAN machine, or recovering a frozen/interrupted Fortnite or UEFN update. Does not register ONSTART/watchdog scheduled tasks unless the human opts in.
---

# uefn-mcp setup

Goal: get uefn-mcp working against the user's own UEFN project with minimal manual steps.
uefn-mcp gives an agent two live channels into a **running** UEFN editor:

- **`compile_project` / `push_verse_changes`** — native Verse build over the editor's
  Verse Workflow Server (TCP `127.0.0.1:1962`). No VS Code / vscode-mcp needed.
  After the game has run, a Verse-only push can log "Pushing Verse-only changes leaked objects..." (FORT-1196365, 43.00/43.10). The tool stays successful and sets `leaked_objects: true`. Relaunch the session or do a full Push Changes. Details: `get_skill('uefn-verse-pitfalls')`.
- **`run_editor_python`** — runs Python inside the editor (full `unreal` API) via a
  loopback relay we arm in the editor's Python console.
- **`cu_screenshot` / `cu_click` / `cu_type` / `cu_key` / `cu_hotkey` / `cu_scroll` /
  `cu_drag` / `cu_move`** — OS-level Computer-Use over a **standalone desktop bridge**
  (`uefn_cu_bridge.py`, loopback `127.0.0.1:8766`). The relay above only sees the game
  VIEWPORT and the `unreal` API; it **cannot** screenshot or click the Slate editor chrome
  (Details panel, menus, dropdowns), and UEFN's Slate UI is not Win32/UIAutomation-accessible.
  The bridge is a separate, non-UEFN process running in the interactive desktop session that
  captures the screen and injects OS mouse/keyboard input — needed for the
  GUI-only steps with no API path (Build Verse Code, publish/version code).
  Object-typed `@editable` device refs use `bind_verse_editable_reference` /
  `inspect_verse_editable_reference` (arrays: `bind_verse_editable_reference_array`) — not CU
  Details-panel clicking.

Work one step at a time. When the project path is known, change the project files and log what changed. Do not stop to ask.

**NOT CONNECTING?** Load hosted `get_skill('uefn-mcp-connectivity')` FIRST
(via `call_hosted_mcp`). It explains the three layers (this client, the
uefnmcp.com cloud, Epic's UEFN MCP behind `call_epic_mcp`) and walks a
symptom → check → fix tree. Children: `uefn-mcp-install`,
`uefn-mcp-clients` (Claude, Codex, panels), `uefn-mcp-network` (LAN,
Tailscale). Pointer: [uefn-mcp-connectivity](../uefn-mcp-connectivity/SKILL.md).

**LOOKUP:** early in every session call `client_status` then `call_hosted_mcp`
`list_skills` BEFORE inventing playbooks. Training memory is not a substitute
for `get_skill` / `search_hosted_kb`. Hosted metering only moves when those
tools are called. Before inventing a first-session flow → `get_skill('uefn-welcome')`.
On first connect or when `client_status.onboarding.complete` is false, do not ask
what to build. Infer wire-the-editor. First action after that is always `list_skills` then
`get_skill('uefn-welcome')`. Then offer Studio Sync package/upload, Fab prepare
via `enable_toolset('fab')` → `prepare_fab_source`, custom items via
`get_skill('uefn-itemization')`, or just wire the editor. Do not nag every
message. Then call `complete_onboarding`.

**TOOLSETS:** core (including `run_editor_python`, `call_epic_mcp` and `call_unreal_mcp`) plus
`verse`, `scene`, `session` and `ui` are listed by default
(`UEFN_MCP_TOOLSETS=verse,scene,session,ui`), locally and in
`http://<editor-pc>:8767/mcp` LAN sessions. For other groups (audio, materials,
fab, performance, epic-update, p4, ...) call `list_toolsets`, then
`enable_toolset(id)` before the task; that repeats in each new session. Codex is
registered with `UEFN_MCP_TOOLSETS=all` because it may not refresh after
`tools/list_changed`.

**EPIC'S MCP:** setup configures Epic's server to auto-start on
`127.0.0.1:8010/mcp` (Epic's documented default is `http://127.0.0.1:8000/mcp`).
Valkyrie is the internal name for Epic's UEFN MCP toolsets (Toolset Registry).
It is a separate server (`uefn-epic`) with its own tools (Scene Graph
entities/components, UMG widget trees, `@editable` wiring). Locally it can be
a second HTTP server in `.mcp.json`. `call_epic_mcp` is loopback-only
(`127.0.0.1`, `localhost`, or `[::1]`) and runs as part of the authenticated
LAN session (`http://<editor-pc>:8767/mcp`; no unauthenticated path):
`action=list`, then `action=call`. A non-loopback URL (from `epic_url`,
`UEFN_EPIC_MCP_URL`, or island `.mcp.json`) fails before any request with
`Epic MCP URL must be loopback`; if Epic's server is off, the error says how to
turn it on. Use uefn-mcp for Python, compile,
place/select, playtest and computer use. Playbook: `get_skill('epic-valkyrie-mcp')`.

## 1. Install the server (ONE stdio server — includes cloud grounding)
- Ensure Node 18+ is installed (`node --version`). This repo is **private**; the
  one-liner script is public on `https://uefnmcp.com/install.ps1`, but the checkout
  still needs GitHub access. Prefer GitHub CLI: `gh auth login` then re-run. Git
  credentials are a fallback only when they already work.
- **Primary path (Windows testers — no clone-by-hand).** Have the user run:

  ```powershell
  irm https://uefnmcp.com/install.ps1 | iex
  ```

  Default checkout: `%LOCALAPPDATA%\uefn-mcp`. The script prefers `gh repo clone`
  `BizaNator/uefn-mcp`, runs `npm install`, writes the self-contained
  **paste-to-agent** brief to `%LOCALAPPDATA%\uefn-mcp\CONNECT.md` (and
  `<island>\UEFN-MCP-CONNECT.md` when `-ProjectPath` is set), and prints **one
  line** to paste: `Read …\CONNECT.md and configure UEFN-MCP according to those
  instructions.` If CONNECT.md is present, **read it and follow it**: use `UEFN_PROJECT_PATH` or a discovered `.uefnproject`. If none exists, record the blocker and continue read-only work.
  (UEFN island, not an Unreal `.uproject`). If setup already wrote
  `<island>/.mcp.json`, **verify** it (do not hand-author JSON from scratch);
  otherwise run `client\setup.ps1 -ProjectPath <island>` so it merge-writes the file.
  Do not invent `C:\path\to\...` or a parallel seat-onboard flow.
  With a project: `iex "& { $(irm https://uefnmcp.com/install.ps1) } -ProjectPath <project>"`.
  If fetch fails, inspect its Git diagnosis; authenticate only for an access
  failure. Branch divergence, tracked changes, and a missing branch require
  their own resolution. Do not leave or use a partial install dir.
- **Fallback** if they already have a checkout: `.\install.ps1` or `npm install` in that repo.
- **Update an existing box** (do not re-arm a project): `npm run update` or
  `install.ps1 -UpdateOnly`. See [Client updates](#client-updates-visl-444) below.
- Register **one** stdio server (`uefn-mcp`) plus Epic’s in-editor HTTP peer
  (`uefn-epic`) with the user's MCP client (Claude Code / Cursor / Claude Desktop)
  running `node <repo>/index.js` on the **same machine as UEFN**. Prefer the JSON the
  installer **wrote** into the island (`.mcp.json` + `.cursor/mcp.json`) — verify,
  do not hand-author. Do not add a remote entry for `uefnmcp.com`.
- **Do not** add a second `mcpServers` remote/url entry for `https://uefnmcp.com/mcp`.
  Hosted search rides on this same process (`search_hosted_kb` / `call_hosted_mcp`).
  `HOSTED_MCP_URL` defaults to `https://uefnmcp.com/mcp`.
- **Sign in once.** The first hosted call (`search_hosted_kb` / `call_hosted_mcp`) opens
  the system browser for Discord/OpenAuth (MCP OAuth 2.1 + PKCE). The native client
  listens on `http://127.0.0.1:<ephemeral-port>/callback` and stores refresh + access
  tokens under the user profile (not the git repo). Later calls refresh silently.
- `HOSTED_MCP_KEY` (`uefn_sk_…`) is a **CI/override only**. Do not paste it as the
  default setup. If they already have a key for automation, they may set it in this
  same stdio env — do not mint a second server.
- Cloud-only (no UEFN, connect the client straight to `https://uefnmcp.com/mcp`) is
  optional/advanced. Most users must not do that.

Example island `.mcp.json` (same JSON at `.cursor/mcp.json`). After `-ProjectPath`
the installer merge-writes this; `args` is the real checkout (typically
`%LOCALAPPDATA%\uefn-mcp\index.js`):

```json
{
  "mcpServers": {
    "uefn-mcp": {
      "command": "node",
      "args": ["%LOCALAPPDATA%/uefn-mcp/index.js"],
      "env": {
        "HOSTED_MCP_URL": "https://uefnmcp.com/mcp",
        "UEFN_PROJECT_PATH": "C:/GameDev/UEFN/MyIsland",
        "UEFN_CONTENT_ROOT": "C:/GameDev/UEFN/MyIsland/Content",
        "UEFN_PROJECT_ROOT": "C:/GameDev/UEFN/MyIsland/Content/Verse",
        "UEFN_PROJECT_NAME": "MyIsland",
        "UEFN_DIGEST_DIR": "%LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/MyIsland"
      }
    },
    "uefn-epic": {
      "type": "http",
      "url": "http://127.0.0.1:8010/mcp"
    }
  }
}
```

**Convention:** `<island>/.mcp.json` is the Claude Code / shared file. Cursor
project MCP is the same payload at `<island>/.cursor/mcp.json`. Setup writes
**both** so either client works when the island folder is the workspace.
User-level `~/.cursor/mcp.json` is not touched. Unrelated `mcpServers` keys are
merged, not wiped.

Setup configures Epic's server to auto-start on **`127.0.0.1:8010/mcp`**
(Epic's documented default is `http://127.0.0.1:8000/mcp`; port 8000 is a
common squat — see
[skills/epic-valkyrie-mcp/SKILL.md](../epic-valkyrie-mcp/SKILL.md)). Override with
`-EpicMcpUrl` / `--epic-url` (loopback only). Setup merge-writes
`EditorPerProjectUserSettings.ini` (`bAutoStartServer=True`, `ServerPortNumber`,
`ServerUrlPath=/mcp`) so Editor Preferences → Plugins → Model Context Protocol
matches that URL, including Auto Start Server. Do not invent a bind.

## 2. Find the project
- Use `UEFN_PROJECT_PATH` or the folder that contains the `.uefnproject` (UEFN island, not
  an Unreal `.uproject`). Or search common locations:
  `%USERPROFILE%\Documents`, their dev drive, Perforce/URC workspaces).
- Record:
  - island folder (`UEFN_PROJECT_PATH`)
  - **`…\Content\` — Epic-enforced authored / import root (`UEFN_CONTENT_ROOT`)**
  - `…\Content\Verse\` (`UEFN_PROJECT_ROOT`) — **this product’s Verse-source
    convention, not an Epic requirement.** Plugin islands may use
    `Plugins\<Plugin>\Content\Verse\` instead.
- **Never drop imported assets at the island root.** Imports outside `\Content`
  can show in the editor but fail validation.
- **Do not import assets into `Content\Verse`.** That folder is Verse source.
  Props, UMG, and other Content Browser assets belong elsewhere under `Content`.
  The Python relay already deploys to `Content\Python`.

## 3. Configure env (paths differ per machine — that's why these are env vars)
Set for the uefn-mcp process (in the **same** MCP client config `env` as step 1).
When `-ProjectPath` was passed, setup already wrote these into `.mcp.json` —
verify rather than re-author:
- `UEFN_PROJECT_PATH` = the island folder; `UEFN_CONTENT_ROOT` = `Content\`
  (Epic-enforced authored / import root). Never treat Verse as the project root.
- `UEFN_PROJECT_ROOT` defaults to `Content\Verse\` (forward slashes ok) — a
  Biloxi/uefn-mcp Verse-source convention, **not** an Epic-mandated layout.
  Do not import assets into that folder.
- `UEFN_PROJECT_NAME` = island folder basename; `UEFN_DIGEST_DIR` = `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\VerseProject\<name>` so discovery does not pick the first sibling under `Saved\VerseProject`. Override `UEFN_DIGEST_DIR` if the editor uses a custom LocalAppData.
- Hosted grounding: **sign in once** (browser) on the first hosted call. Do not paste `uefn_sk_*`
  as the default. `HOSTED_MCP_KEY` is optional CI/override in this same env — not a second server.
- `HOSTED_MCP_URL` — leave unset (defaults to `https://uefnmcp.com/mcp`). Set empty to disable.
- `UEFN_RELAY_HOST` / `UEFN_RELAY_PORT` — default `127.0.0.1` / `8765` (only change on conflict).
- `VERSE_WORKFLOW_HOST` / `VERSE_WORKFLOW_PORT` — default `127.0.0.1` / `1962`.
- `UEFN_LOG_DIR` / `FORTNITE_LOG_DIR` — usually leave unset; they default to
  `%LOCALAPPDATA%\UnrealEditorFortnite|FortniteGame\Saved\Logs`, correct on the editor host.

- Project identity (no action needed): the client reads the `.uefnproject` under
  `UEFN_PROJECT_PATH` and sends its id and name to hosted tools, so usage and
  studio/project skills land on the right project. Optional, set by the person:
  `UEFN_ISLAND_CODE` (the Creator Portal island code) and
  `UEFN_PROJECT_DISPLAY_NAME` (the Creator Portal name). Agents never set or
  invent these; `get_project_info` shows what was detected.

## 3b. Studio and project skills (no PR to uefnmcp)
Studios customise uefnmcp for their own pipelines with private, cloud-synced
skills and rules. Through `call_hosted_mcp`: `studio_skill_list`,
`studio_skill_get`, `studio_skill_upsert` (always `dry_run=true` first and show
the diff), `studio_skill_delete`, `studio_skill_history`,
`studio_skill_rollback`, `studio_rules_get`, `studio_rules_set`.
`scope=studio` covers the whole studio, `scope=project` the open project. Every
member's agents get them automatically. Owners and editors publish; viewers
propose. Owners manage projects and skills at uefnmcp.com/portal/studio.
This is not a submission to uefnmcp: generic fixes for every creator go
through the public skill intake, and studio-private names or paths never do.

> One-shot path: the workstation one-liner (`install.ps1`) fetches the repo + `npm install`
> and writes `CONNECT.md` (paste-to-agent is the one-liner that points at it).
> Passing `-ProjectPath` (or running `client\setup.ps1` — see
> `client\SETUP.md`) does steps 4 and 4c — deploy the scripts, install
> pillow (device-icon capture only), enable Python-at-startup **and Epic toolsets**, and merge-write
> island `.mcp.json` + `.cursor/mcp.json`. Crash-recovery scheduled tasks are
> **opt-in** (`-RegisterWatchdog`). The steps below are the manual equivalent.

## Scripts (this skill)

```bash
node skills/uefn-mcp-setup/scripts/print-connect.mjs
node skills/uefn-mcp-setup/scripts/print-connect.mjs --project C:/GameDev/UEFN/MyIsland --write
node skills/uefn-mcp-setup/scripts/doctor.mjs -- -ProjectPath C:/GameDev/UEFN/MyIsland
```

On the editor box, `npm run doctor -- -ProjectPath <island>` is the supported check.
Doctor reports leftover `UEFN-Watchdog` / `UEFN-Compile-Worker*` tasks as warnings
(desktop default is none). Remove: `client\remove_scheduled_tasks.cmd`.

## 4. Install + arm the in-editor relay
- Copy `uefn_pyrelay.py` (repo `client/`) into a stable folder, e.g. `<project>\uefnmcp\uefn_pyrelay.py`.
- For auto-arm on every launch: copy `init_unreal.py` (repo `client/`) into the project's
  `Content\Python\init_unreal.py`, editing its path to point at the relay. (Auto-arm needs
  Python enabled at editor startup; otherwise use the manual arm below.)
- **Can't find the Python toggle?** You normally don't need it: running `client\setup.ps1 -ProjectPath <folder>`
  (or the agent setup step after install) turns on Python (`pythonExperimental.bEnablePythonForProject`) and
  Toolsets (`toolsets.bEnableToolsetsForProject`) under `dataSets.experimental` in the `.uefnproject`, and sets
  Epic's MCP server to auto-start (`bAutoStartServer=True` in `EditorPerProjectUserSettings.ini`). `install.ps1`
  does not run `setup.ps1` yet, so coordinate that project configuration once with its owner.
  Project settings are read at load; use the next owner-approved launch boundary and the
  [editor lifecycle contract](../../docs/EDITOR-LIFECYCLE-SAFETY.md), rather than closing a live editor automatically.

  Manual fallback: in UEFN, open the **Project** menu and choose **Project Settings**, then scroll to
  **Beta Access** at the bottom (or search "Python") and turn on **Python Editor Scripting**, plus **UEFN MCP
  Toolsets** if you also use Epic's MCP server. It is not in **Editor Preferences**; the two windows look alike.
  Load the changes at the next owner-approved launch boundary. When Python is live, **Tools → Execute Python Script** appears. If the
  editor log still shows `LogPython: Python disabled via CVar 'Engine.Python.IsEnabledByDefault'`, Python is off
  for this project: recheck the toggle and update UEFN. Editing `Engine.ini` does not override it. If the Beta
  Access section is missing entirely, the build or account may not have the beta yet: update UEFN, and if it is
  still missing, ask on the Epic forums (setup's `.uefnproject` flags may have no effect until it appears).
  (Menu path from community reports on the Epic forums, Jun to Oct 2026; not an Epic doc.)
- Manual arm, only when Python is already enabled and the owner authorizes loading this script: in the **UEFN Python console**, run:
  ```python
  import runpy; runpy.run_path(r'<path>\uefn_pyrelay.py')
  ```
  Expect: `UEFN-MCP socket relay ARMED on 127.0.0.1:8765`.
- Note: UEFN does **not** expose UE's Python Remote Execution, so this relay is required for
  `run_editor_python` (the Verse-build channel works without it).

## 4c. Computer-Use desktop bridge (auto-armed with the relay)
The `init_unreal.py` from step 4 also **auto-launches the Computer-Use bridge** alongside the
relay — one UEFN launch arms BOTH `:8765` (relay) and `:8766` (CU bridge). Zero manual setup.
- For the recovery check on an allocated Windows seat, inspect a floating
  Session Options menu with `cu_screenshot`, capture its `dialogs[].selector`,
  and use the fresh popup shot with `cu_click`. If the popup disappears or
  changes before the click, the click must refuse. For a standalone Launcher
  window, use `client_status.computerUse.fallback` to find the installed
  window-only skill or its unavailability reason. On return from either
  window, take a fresh editor `cu_screenshot` with `target=uefn` and use its new
  window and shot for further input.
- One-time prereq: a **standalone (non-UEFN) Python 3** — any install; the bridge is
  standard-library only, so there is nothing to `pip install`. UEFN's embedded Python can't
  host a desktop process. `init_unreal.py` auto-discovers `pythonw.exe` (override with
  `UEFN_CU_PYTHONW`); on the build host it's `C:\Users\<you>\miniconda3\pythonw.exe`.
- Copy `uefn_cu_bridge.py` and `uefn_virtual_gamepad.py` (repo `client/`) next to `uefn_pyrelay.py` (override the bridge path with
  `UEFN_CU_BRIDGE`). `init_unreal.py` spawns it **detached** (`DETACHED_PROCESS`), idempotent
  (asks whatever holds `:8766` for its version: an up-to-date bridge is kept, an older one is
  replaced), and defensive (never breaks editor startup).
- **A listening `:8766` does not mean the bridge works.** Ask it: `client_status` reports
  `cuBridge.usable` / `version` / `stale`, and `doctor.ps1` has a `bridge-usable` line. A bridge
  from before v2 that cannot import pyautogui still binds the port and answers ping.
- The bridge **must** run in the interactive desktop session (console session 1), not session 0,
  to see the desktop. A UEFN-spawned child inherits that session. To start it manually outside
  UEFN, use a scheduled task with `/it` (interactive) or run it from the logged-in desktop —
  an SSH-spawned process won't see the screen.
- Client env: `CU_BRIDGE_HOST` / `CU_BRIDGE_PORT` (default `127.0.0.1` / `8766`).
- Verify `cu_screenshot` with `target=uefn`. The inline PNG shows the selected
  editor window, including its docked Details panel and Outliner. Capture an
  owned floating window separately with its listed selector.

## 4b. Seed a Verse smoke device (auto-configures the compiler)
A brand-new UEFN project has no Verse, so there's nothing to compile. Seed one:
- Create `<project>\Content\Verse\scripts\` and copy `verse-scaffold/scripts/hello.verse`
  (a minimal `creative_device` with `OnBegin … Print("uefn-mcp")`) into it.
- The Verse compiler auto-discovers `.verse` files under `Content\Verse\` — no manifest needed.
- This doubles as the compiler smoke test in step 5. Generated/lesson Verse can later be
  dropped into the same folder and gated by `compile_project`.

## 5. Verify (editor must be open with the project loaded)
- Call **`client_status`** first (the setup checks packed as a tool): ports, digest
  discovery, hosted-MCP config, `onboarding.complete`. Then:
- `compile_project` → expect `{ ok: true, numErrors: 0, ... "SUCCESS -- Build complete." }`
  (this confirms the Verse compiler is live; a broken file would return `buildState: Errors`
  with diagnostics naming the file).
- `run_editor_python` with `import unreal; RESULT = unreal.SystemLibrary.get_engine_version()`
  → expect the engine version string back.
- `get_symbol` with a known device (e.g. `button_device`) → local digest SQLite hit
  (set `UEFN_DIGEST_DIR` / `UEFN_PROJECT_NAME` if discovery misses).
- If `compile_project` errors "cannot reach :1962" → channel readiness is unknown;
  diagnose the existing editor/project first. Any lifecycle action follows **§6**.
- If `run_editor_python` times out → relay status is unknown. Retain the request/result;
  diagnose without replaying it or restarting the editor. Step 4 configuration is not
  permission to interrupt the current owner.
- Hosted KB (`search_hosted_kb`) is included in this same server. Confirm `client_status`
  shows the default URL. After the first hosted call, `oauthTokenPresent` should be true
  (or `keyPresent: true` if they set the CI override). This package does not run Vectorize.

## 6. Launch, close or relaunch only at the current owner's boundary

**Installation gate:** do not relaunch during an Epic Fortnite/UEFN update.
Both products must finish download, installation and verification first.
For a confirmed frozen/interrupted installation, follow
[Fortnite / UEFN update recovery](../../docs/UEFN-EPIC-UPDATE-RECOVERY.md)
before considering a later editor launch. That separately authorized manual
installation procedure is not a fallback for an MCP timeout or lifecycle refusal.

Read the [editor lifecycle contract](../../docs/EDITOR-LIFECYCLE-SAFETY.md).
Launch, close and relaunch need no approval (BMON-1293): the helper journals
its own per-operation intent. Without `force`, a dirty/hung editor is not closed
and recent human input (`humanIdleSec`, default 60) blocks close/relaunch. From
SSH, `launch_editor` uses a one-shot interactive scheduled task automatically.
For Fortnite, the launcher, P4V, Lore, URC, VS Code, Cursor and OBS use
`dev_app` (start / stop / restart / status).

**First launch on a new seat: Epic sign-in.** `launch_editor` starts the editor
exe directly. On a seat whose editor has never been started by the Epic launcher
there is no cached Epic token, so the editor falls back to the device-code flow
(log: `DeviceCodePollTask ... epicgames.com/activate?userCode=...`) and waits for a
person. `launch_editor` then reports an unknown outcome and `doctor` reports
`epic-login` FAIL. To make the seat unattended, close that editor and start UEFN
once through the signed-in Epic launcher, which passes an exchange code:
`com.epicgames.launcher://apps/fn%3A1e8bda5cfbb641b9a9aea8bd62285f73%3AFortnite_Studio?action=launch&silent=true`
(from SSH, run it through an interactive scheduled task, as `dev_app` does). The log
shows `LoginWithType FLoginWithExchangeCode`. Later direct launches, including
`launch_editor`, log `FLoginWithPersistentRefreshToken` and need no person. The
launcher must already be signed in; that sign-in stays a person's step. Verified on
two Hyper-V seats (UEFN 44.00, December 2026). If the launcher opens the UEFN
library page instead of starting it, press Launch there once.

`launch_editor` defaults `projectPath` to `UEFN_PROJECT_PATH`. An already-open,
healthy selected project can be reported without a lifecycle effect.
`ifAlreadyOpen=relaunch` closes the exact existing process normally after a
clean dirty-state readback. Unknown dirty state or relay status refuses
close/relaunch unless `force=true`, which closes normally and then kills after a
grace period (unsaved changes may be lost). No live Verse clearing.

Launch into absence needs a fresh receipt bound to confirmed absence. A PID or
listening port is not Python success: `:8765` must return functional
nonce/PID/project proof from the selected editor in its intended interactive
session. `:1962` must be owned by that editor; this is transport evidence only,
not a Verse RPC, compile or playtest result. Missing relay readiness
remains a failed/unknown automation result; do not skip it or relaunch again.
The project Python flag and deployed `Content\Python\init_unreal.py` are
prerequisites. No Python command-line override is verified by this change.
Retain consumed receipts and partial results; a timeout is not permission to
retry. Source tests and release checks do not establish Windows acceptance.

**Interactive session:** the editor must run in the intended logged-in desktop
session. Verify the actual session; do not assume SSH or any shell has a fixed
session ID. Session 0 cannot establish interactive editor acceptance. A refusal
does not authorize a scheduled-task retry or a file-association launch. Keep
the exact executable/project and current approval; do not create an ONSTART,
watchdog or alternate launch path to get around the guard. A port response or
compile-worker result alone does not establish an interactive editor session.

If `:8765` never arms, retain the launched editor and diagnose without another
launch. Run `npm run doctor -- -ProjectPath <root>` (`client\doctor.ps1`)
for a named diagnosis (usual causes: `bEnablePythonForProject` false, or
`Content\Python\init_unreal.py` missing or erroring).
Python may be enabled in-session after a disabled-at-startup log line; that line
alone does not establish a missing launch argument. The supported guarded Epic
Python-enable path must validate the actual tool schema, call once against the
selected editor, and observe init/relay readiness. The recorded UEFN 42 tool is
`ValkyrieToolset.ValkyriePythonToolset.EnablePythonInUEFN`; do not assume it is
exposed on every editor. Do not invent arguments or repeat an uncertain call.
Only explicit boolean `true` is accepted as an activation return by this source;
other shapes stay failed/unknown until the native contract is qualified.
An unavailable/unknown relay remains unavailable.
On UEFN 42.x with **UEFN MCP Toolsets** on (setup turns it on), Epic bug **FORT-1143572**
skips the project's `init_unreal.py` with no log line (fix targeted for 43.00). doctor
reports `toolsets-startup`. If the current owner authorizes loading the known
project init script and Python is already available, the documented manual
workaround is Output Log with `Cmd: Python`:
`import runpy; runpy.run_path(r'<Project>\Content\Python\init_unreal.py')`. Hosted detail:
`get_skill('uefn-mcp-connectivity')`.

## 7. LAN mode: let other machines' agents drive this editor

The stdio server also serves MCP over Streamable HTTP so agents on your LAN can drive the editor without SSH.

- **URL:** `http://<editor-pc>:8767/mcp` (bound to `0.0.0.0`, on by default).
- **Auth:** every request needs `Authorization: Bearer <token>`, where the token is the caller's own **uefnmcp API key** (`uefn_sk_…`, from the uefnmcp.com portal) or the **OAuth access token** it already uses for `https://uefnmcp.com/mcp`. The client checks it with `GET https://uefnmcp.com/mcp/whoami` and allows the caller if it is the account signed in on this client (`HOSTED_MCP_KEY` or the stored OAuth sign-in), or **any member of a uefnmcp studio that account belongs to, viewers included**. Everything else gets `401`. Allowed results are cached for 10 minutes, with a 1-hour grace if uefnmcp.com is unreachable.
- **Who is calling:** each new session and each denied request is logged to stderr as `[uefn-mcp lan] … <ip> uid=<uid>`. Tokens are never logged.
- **Ports:** only the authenticated MCP endpoint is on the LAN. The raw Python relays (`:8765`, `:8766`), the Verse Workflow Server (`:1962`) and Epic's MCP (setup uses `:8010`; Epic's documented default is `:8000`) stay on `127.0.0.1`. `call_epic_mcp` (UEFN) and `call_unreal_mcp` (Unreal Engine, `:8011`) are the loopback-only relays and run as part of that authenticated session (no unauthenticated path).
- **Firewall:** `client\setup.ps1` adds an inbound rule for TCP 8767 on the **Private** profile, `RemoteAddress LocalSubnet,100.64.0.0/10` (LAN plus Tailscale CGNAT peers; run it elevated, or it prints the command; `-SkipLanFirewall` to skip, `-LanPort` to change). The rule only opens the port on networks Windows classes as **Private**; if a public Wi-Fi network is marked Private, the port is open there too, so check the network profile or set `UEFN_LAN=0` when travelling.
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

Agent rules: a LAN agent connects with its OWN uefnmcp key/token; never copy the editor owner's key to another machine. A `401` means the token is invalid, the caller is not in the owner's studio, or the editor PC's client is not signed in. Invite people from the portal: `/portal/studio` → open a named studio → Invite.

## Epic Fortnite / UEFN updates and frozen-install recovery

**Do not interrupt Epic product updates.** Keep tooling closed until both
Fortnite and Unreal Editor for Fortnite are fully installed and ready to
launch. This is a different update plane from the MCP client Git update below.

Use the local [update completion and recovery procedure](../../docs/UEFN-EPIC-UPDATE-RECOVERY.md)
for the full process-family checklist and post-install verification. Save/checkpoint first where possible; identify
process ownership before termination. Do not patch project APIs to work around
a partial installation or automatically terminate processes after a timeout.

Before closing anything, diagnose with hosted
`get_skill('uefn-epic-update-troubleshooting')`. On this machine,
`enable_toolset('epic-update')` then `epic_update_state` runs the read-only snapshot
(`skills/uefn-epic-update-troubleshooting/scripts/Get-EpicUpdateState.ps1`): it stops no
process and writes no file. The local
[skill stub](../uefn-epic-update-troubleshooting/SKILL.md) is a pointer to that hosted
playbook and the tool.

## Client updates (VISL-444)

Hosted vs client update planes are different:

| Plane | Updates how |
|-------|-------------|
| Hosted `uefnmcp.com` workers | VerseIsland `main` → Workers Builds (automatic) |
| This client (`%LOCALAPPDATA%\uefn-mcp`) | Someone pulls git. Workstations drift until they do. |

Recovery command (then reconnect; continue other work):

```powershell
iex "& { $(irm https://uefnmcp.com/install.ps1) } -UpdateOnly"
```

Alternates: `npm run update` or
`powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -UpdateOnly`.
Same git work: `git fetch origin` + `git merge --ff-only origin/main`. **Do
not** run `gh repo sync .` — that destination is invalid (needs `owner/repo`)
and this repo is not a fork. `client_status.update` reports `stale` / `behind`.
The updater fetches the explicit target branch, independently of the current
branch's upstream. Its GitHub credential fallback only fetches over HTTPS.
It refuses non-target/detached branches, tracked changes, local commits, and
failed merges with a nonzero exit and preserves HEAD/files (VISL-491).
When stale or the auto-pull was refused, read `update.agentAction` /
`update.howToUpdate.preferred` and paste the irm line. Auto-update is
default (stdio boot ff-pulls when safe). After a pull, restart the MCP
client. Opt out with `UEFN_MCP_AUTO_UPDATE=0` / `false` / `off` / `no`.

**Corrupt / hard-wrapped `install.ps1`:** if the local file fails to parse on
Windows PowerShell 5.1 (chat/email hard-wrap), do not run it. The preferred
site one-liner is the recovery path (fresh download).

Optional daily task (never ONSTART, never default): `install.ps1 -RegisterDailyUpdate`.

## Notes
- Desktop agents still connect over **stdio** (`index.js` → `StdioServerTransport`).
  Hosted KB is a Streamable HTTP *client* to `https://uefnmcp.com/mcp`. This same
  process also serves authenticated Streamable HTTP for **LAN mode** on
  `http://<editor-pc>:8767/mcp` (`src/lan-server.js` / `src/lan-auth.js`) — see
  [§7 LAN mode](#7-lan-mode-let-other-machines-agents-drive-this-editor). Do **not**
  silently start an SSE server. SSH-forward of loopback ports
  (`docs/REMOTE-EDITOR-OVER-SSH.md`) remains an alternative for non-LAN remotes.
- Scheduled tasks: default install creates **none**. Opt in with
  `setup.ps1 -RegisterWatchdog`, `provision_worker.cmd /registerstartup`,
  or `install.ps1 -RegisterDailyUpdate` (`UEFN-MCP-Update`, daily, not ONSTART).
  Delete: `schtasks /Delete /TN "UEFN-Watchdog" /F` (also
  `UEFN-Compile-Worker`, `UEFN-Compile-Worker-Watchdog`, `UEFN-MCP-Update`) or
  `client\remove_scheduled_tasks.cmd`.
- The relay runs editor Python on the **game thread**; keep individual calls quick.
- Skills in this package teach public editor tools only. Hosted KB stays on
  uefnmcp.com via OAuth / `search_hosted_kb` — do not vendor server skills here.
  See [AGENTS.md](../../AGENTS.md).

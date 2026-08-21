---
name: uefn-mcp-setup
description: Set up uefn-mcp on this machine for a user's UEFN project — find the project, configure env vars, install + arm the in-editor Python relay, and verify the Verse-build and editor-Python channels. Use when a user is adding/installing uefn-mcp.
---

# uefn-mcp setup

Goal: get uefn-mcp working against the user's own UEFN project with minimal manual steps.
uefn-mcp gives an agent two live channels into a **running** UEFN editor:

- **`compile_project` / `push_verse_changes`** — native Verse build over the editor's
  Verse Workflow Server (TCP `127.0.0.1:1962`). No VS Code / vscode-mcp needed.
- **`run_editor_python`** — runs Python inside the editor (full `unreal` API) via a
  loopback relay we arm in the editor's Python console.
- **`cu_screenshot` / `cu_click` / `cu_type` / `cu_key` / `cu_hotkey` / `cu_scroll` /
  `cu_drag` / `cu_move`** — OS-level Computer-Use over a **standalone desktop bridge**
  (`uefn_cu_bridge.py`, loopback `127.0.0.1:8766`). The relay above only sees the game
  VIEWPORT and the `unreal` API; it **cannot** screenshot or click the Slate editor chrome
  (Details panel, menus, dropdowns), and UEFN's Slate UI is not Win32/UIAutomation-accessible.
  The bridge is a separate, non-UEFN process running in the interactive desktop session that
  captures the full screen and injects OS mouse/keyboard via pyautogui — needed for the
  GUI-only steps with no API path (Build Verse Code, publish/version code, @editable
  device-ref wiring).

Work one step at a time; confirm with the user before changing their project files.

## 1. Install the server
- Ensure Node 18+ is installed (`node --version`).
- From the uefn-mcp repo: `npm install`.
- Register uefn-mcp with the user's MCP client (Claude Code / Cursor / Claude Desktop) as a
  **stdio** server running `node <repo>/index.js`. It must run on the **same machine as UEFN**.

## 2. Find the project (ask, then confirm)
- Ask the user for their `.uefnproject` (or search common locations:
  `%USERPROFILE%\Documents`, their dev drive, Perforce/URC workspaces).
- Record: the project folder and its `…\Content\Verse\` directory (may be under
  `Plugins\<Plugin>\Content\Verse\` for plugin-based projects).

## 3. Configure env (paths differ per machine — that's why these are env vars)
Set for the uefn-mcp process (in the MCP client config `env`, or a `.env`):
- `UEFN_PROJECT_ROOT` = the project's `Content\Verse\` path (forward slashes ok).
- `UEFN_RELAY_HOST` / `UEFN_RELAY_PORT` — default `127.0.0.1` / `8765` (only change on conflict).
- `VERSE_WORKFLOW_HOST` / `VERSE_WORKFLOW_PORT` — default `127.0.0.1` / `1962`.
- `UEFN_LOG_DIR` / `FORTNITE_LOG_DIR` — usually leave unset; they default to
  `%LOCALAPPDATA%\UnrealEditorFortnite|FortniteGame\Saved\Logs`, correct on the editor host.

> One-shot path: on a fresh Windows UEFN box, `hydra\setup.ps1` (see `hydra\SETUP-HYDRA.md`)
> does steps 4, 4c and the watchdog automatically — deploy the scripts, install pyautogui+pillow,
> enable Python-at-startup, `npm install`, and register the crash-recovery task. The steps below
> are the manual equivalent for non-HYDRA or partial setups.

## 4. Install + arm the in-editor relay
- Copy `uefn_pyrelay.py` (repo `hydra/`) into a stable folder, e.g. `<project>\uefnmcp\uefn_pyrelay.py`.
- For auto-arm on every launch: copy `init_unreal.py` (repo `hydra/`) into the project's
  `Content\Python\init_unreal.py`, editing its path to point at the relay. (Auto-arm needs
  Python enabled at editor startup; otherwise use the manual arm below.)
- Manual arm (always works): in the **UEFN Python console**, run:
  ```python
  import runpy; runpy.run_path(r'<path>\uefn_pyrelay.py')
  ```
  Expect: `UEFN-MCP socket relay ARMED on 127.0.0.1:8765`.
- Note: UEFN does **not** expose UE's Python Remote Execution, so this relay is required for
  `run_editor_python` (the Verse-build channel works without it).

## 4c. Computer-Use desktop bridge (auto-armed with the relay)
The `init_unreal.py` from step 4 also **auto-launches the Computer-Use bridge** alongside the
relay — one UEFN launch arms BOTH `:8765` (relay) and `:8766` (CU bridge). Zero manual setup.
- One-time prereq: a **standalone (non-UEFN) Python** with `pyautogui` + `pillow`
  (`pip install pyautogui pillow`). UEFN's embedded Python can't host a desktop process and
  doesn't have pyautogui. `init_unreal.py` auto-discovers `pythonw.exe` (override with
  `UEFN_CU_PYTHONW`); on HYDRA it's `C:\Users\Home\miniconda3\pythonw.exe`.
- Copy `uefn_cu_bridge.py` (repo `hydra/`) next to `uefn_pyrelay.py` (override path with
  `UEFN_CU_BRIDGE`). `init_unreal.py` spawns it **detached** (`DETACHED_PROCESS`), idempotent
  (skips if `:8766` is already bound), and defensive (never breaks editor startup if pyautogui
  is missing).
- The bridge **must** run in the interactive desktop session (console session 1), not session 0,
  to see the desktop. A UEFN-spawned child inherits that session. To start it manually outside
  UEFN, use a scheduled task with `/it` (interactive) or run it from the logged-in desktop —
  an SSH-spawned process won't see the screen.
- Client env: `CU_BRIDGE_HOST` / `CU_BRIDGE_PORT` (default `127.0.0.1` / `8766`).
- Verify: `cu_screenshot` → returns an inline PNG of the FULL editor desktop (you should see
  the Details panel / Outliner / menus, not just the viewport).

## 4b. Seed a Verse smoke device (auto-configures the compiler)
A brand-new UEFN project has no Verse, so there's nothing to compile. Seed one:
- Create `<project>\Content\Verse\scripts\` and copy `verse-scaffold/scripts/hello.verse`
  (a minimal `creative_device` with `OnBegin … Print("uefn-mcp")`) into it.
- The Verse compiler auto-discovers `.verse` files under `Content\Verse\` — no manifest needed.
- This doubles as the compiler smoke test in step 5. Generated/lesson Verse can later be
  dropped into the same folder and gated by `compile_project`.

## 5. Verify (editor must be open with the project loaded)
- `compile_project` → expect `{ ok: true, numErrors: 0, ... "SUCCESS -- Build complete." }`
  (this confirms the Verse compiler is live; a broken file would return `buildState: Errors`
  with diagnostics naming the file).
- `run_editor_python` with `import unreal; RESULT = unreal.SystemLibrary.get_engine_version()`
  → expect the engine version string back.
- If `compile_project` errors "cannot reach :1962" → editor isn't open / project not loaded → **§6**.
- If `run_editor_python` times out → relay isn't armed (re-run step 4).

## 6. Editor closed, or sitting at the Project Browser — launch it yourself

Do not wait for a human, and do not try to click it open. **The CU bridge that would do the
clicking is itself started by the project's `Content\Python\init_unreal.py`, which only runs
once a project is loaded** — you cannot bootstrap the editor with the editor. Use the launcher:

```
npm run relaunch -- -ProjectPath C:\GameDev\UEFN\<Project>          # from the uefn-mcp dir
pwsh hydra\relaunch_editor.ps1 -ProjectPath <dir-or-.uefnproject> -WhatIf   # dry run first
```

It resolves the `.uefnproject`, kills the editor **and its stragglers** (a surviving crash
reporter makes the next launch fail in ways that look like a bad project), clears live `.verse`
(a broken file blocks autolaunch), relaunches, and then **probes `:8765` and `:1962` until they
answer and are owned by the new PID**. Exit 0 means verified usable; exit 6 means the editor is
up but Python automation is not.

🔴 **The session rule — the whole reason this is a script and not a one-liner:**

- It is **not** the file association, and don't substitute one. The launcher runs
  `UnrealEditorFortnite-Win64-Shipping.exe "<path>.uefnproject"` directly. Shelling the
  association goes through UnrealVersionSelector and inherits your shell's session, which
  defeats the guard below. (Note UEFN uses `.uefnproject`, not `.uproject`.)
- **A child inherits its parent's logon session.** An agent shell (SSH, service, task runner)
  is **session 0**, which has no interactive desktop and **no GPU** — and a UEFN editor there
  reports Verse compiles as **PASS without actually compiling**. It rubber-stamps, and nothing
  about it looks broken.
- So from any non-interactive shell you **must** pass `-UseScheduledTask`. That registers a task
  with `LogonType Interactive` (the `schtasks /IT` equivalent) so the editor lands in the
  console session. It requires a user logged on at the desktop. The script refuses to
  `Start-Process` from session 0 rather than produce a rubber-stamping editor.
- **A port check cannot detect this.** Confirm the session explicitly:
  `Get-Process -Id <pid> | Select Id,SessionId` — **SessionId must not be 0.**
- Contrast: a compile *worker* should stay session 0 / SYSTEM. Same box, opposite answers —
  do not generalise one to the other.

If `:8765` never arms, run `pwsh hydra\doctor.ps1 -ProjectPath <root>` for a named diagnosis
(usual causes: `bEnablePythonForProject` false, or `Content\Python\init_unreal.py` missing or
erroring).

## Notes
- Remote clients: don't point them at the relay; expose **uefn-mcp itself** over the network
  (MCP SSE) and connect clients to that — the relay stays loopback-only on the editor host.
- The relay runs editor Python on the **game thread**; keep individual calls quick.

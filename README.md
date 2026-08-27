# uefn-mcp

A standalone [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for
Unreal Editor for Fortnite (UEFN) development. It parses UEFN editor logs for Verse compile
errors and runtime diagnostics, triggers native Verse builds (no VS Code required), drives the
live editor via a Python relay, and controls the desktop via a Computer-Use bridge.

Works with any MCP-compatible client: Claude Code, Claude Desktop, Cursor, etc.

---

## Requirements

- **Node.js** v18 or later (ES modules + top-level `await`)
- **UEFN** installed and having been run at least once (so the log file exists)
- For editor automation tools: HYDRA build machine with the relay stack armed — see
  [hydra/SETUP-HYDRA.md](hydra/SETUP-HYDRA.md) for installation and setup.

---

## Installation

```bash
cd C:/GameDev/tools/uefn-mcp
npm install
```

---

## Registration with Claude Code

```bash
claude mcp add uefn-mcp -- node "C:/GameDev/tools/uefn-mcp/index.js"
```

Restart your Claude Code session after registration. Verify:

```bash
claude mcp list
```

---

## Smoke Test

Verifies syntax, tool registration, and (optionally) connectivity to HYDRA services:

```bash
npm test                    # full check — pings :1962/:8765/:8766 (skips gracefully if offline)
npm run smoke:offline       # syntax + tool registration only, no pings
node scripts/smoke.js       # same as npm test
```

Expected output on a dev machine with HYDRA offline:

```
[1/3] Syntax check (node --check)
  [PASS] index.js
  [PASS] src/config.js
  ...

[2/3] Tool registration (spawn + list-tools)
  [PASS] get_verse_errors
  [PASS] compile_project
  ...

[3/3] Connectivity pings
  [SKIP] relay       127.0.0.1:8765 — ECONNREFUSED (HYDRA offline or not running — expected in CI)
  [SKIP] cu-bridge   127.0.0.1:8766 — ECONNREFUSED ...
  [SKIP] verse-wf    127.0.0.1:1962 — ECONNREFUSED ...

  Passed:  N
  Skipped: 3
  Failed:  0
```

Exit code 0 = all mandatory checks passed (connectivity skips are non-fatal).

---

## Epic's built-in UEFN MCP (complementary)

Fortnite Ecosystem v42.00 (2026-08-20) ships an MCP server **inside UEFN** — the Valkyrie
toolsets. It is complementary to uefn-mcp, not a replacement: it has no execute-Python tool,
so it cannot replace the relay, but it DOES provide things uefn-mcp cannot —
**wiring Verse `@editable` references**, **UMG widget-tree editing**, and
**starting/stopping playtests**.

See [skills/epic-valkyrie-mcp/SKILL.md](skills/epic-valkyrie-mcp/SKILL.md) for connecting it
(including the port trap that makes it return 500s while the editor log looks healthy) and a
table of which server to use for which job.

## MCP Tools Reference

### Log / Build tools

| Tool | Description |
|------|-------------|
| `get_verse_errors` | Compile errors + warnings from the most recent Verse build. |
| `get_build_status` | Pass/fail + counts — quick summary, no error details. |
| `watch_build` | Block until the next Verse build completes (tails newest log). |
| `get_runtime_errors` | `LogVerse` runtime errors from newest editor + client log, deduped with source attribution. |
| `get_session_diagnostics` | Multi-source playtest triage: Verse errors, crashes, disconnects, hitches + `likelyHang` flag. |

### Native build (no VS Code / vscode-mcp required)

| Tool | Description |
|------|-------------|
| `compile_project` | Trigger Verse compile via the editor's Verse Workflow Server (TCP `:1962`). Returns error/warning counts + log. |
| `push_verse_changes` | Push Verse changes (hot-reload) via the editor Verse Workflow Server. |

### Editor Python relay tools (require `uefn_pyrelay.py` armed + UEFN open)

| Tool | Mutating? | Description |
|------|-----------|-------------|
| `run_editor_python` | — | Run arbitrary Python in the live UEFN editor (`unreal` API). Set `RESULT = <value>` to return data. |
| `list_level_actors` | no | List actors in the open level; optional `filter`, `limit`. |
| `get_actor_details` | no | Full transform + components for one actor by label/path/name. |
| `list_device_classes` | no | Placeable UEFN creative device BP classes. Returns `load_path` for `place_device`. |
| `place_device` | yes | Spawn a device/actor by `classPath` at location/rotation. |
| `set_actor_transform` | yes | Move/rotate/scale an actor. Any of `location`/`rotation`/`scale` may be omitted. |
| `get_scene_graph` | no | UE 5.8 scene-graph summary: entity actors, prefab/level-instance actors, component histogram. |
| `delete_actor` | yes | Delete an actor by label/path/name. |
| `check_validation` | no | Run UEFN data validation over level actors — same validators as the GUI, no build/Play required. |
| `list_assets` | no | Search asset registry by `path`/`keyword`/`assetClass`. Returns `load_path` for `place_prop`. |
| `place_prop` | yes | Spawn a valid creative prop (`CP_*_C` blueprint) at location/rotation/scale. |
| `get_actor_properties` | no | Reflection dump of an actor's editor properties. Use to discover names for `set_actor_property`. |
| `set_actor_property` | yes | Set one editor property via UE reflection. Length-3 arrays coerce to Vector/Rotator. |
| `duplicate_actor` | yes | Duplicate an actor, optionally offset and relabeled. |
| `set_actor_folder` | yes | Move an actor into an outliner folder (e.g. `"Room/Props"`). |
| `save_editor` | yes | Save dirty map + content packages silently (avoids the blocking "Select Content to Save" modal). |
| `take_screenshot` | no | Capture the UEFN editor viewport as a PNG (returned inline). |

### Computer-Use bridge tools (require `uefn_cu_bridge.py` running in the interactive desktop session)

Drives the Slate editor chrome (Details panel, menus, dropdowns) that the in-editor relay cannot reach.

| Tool | Mutating? | Description |
|------|-----------|-------------|
| `cu_screenshot` | no | Full desktop screenshot (or region) — see editor chrome, Details panel, toolbars. |
| `cu_click` | yes | Click at absolute desktop coordinates. Supports left/right/middle + double-click. |
| `cu_move` | yes | Move cursor (hover to reveal state, position before drag). |
| `cu_type` | yes | Type text into the focused field. |
| `cu_key` | yes | Press a single named key (`"enter"`, `"esc"`, `"tab"`, `"f5"`, …). |
| `cu_hotkey` | yes | Press a key combo (`["ctrl","s"]`, `["ctrl","shift","b"]`, …). |
| `cu_scroll` | yes | Scroll the mouse wheel at an optional point. |
| `cu_drag` | yes | Drag from one point to another (slider widgets, reorder, drag-and-drop). |

---

## Environment Variables

All paths and host:port settings default to the standard HYDRA setup. Override for
non-default installs or remote machines:

| Variable | Default | Description |
|----------|---------|-------------|
| `UEFN_LOG_DIR` | `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Logs` | UEFN editor log directory |
| `FORTNITE_LOG_DIR` | `%LOCALAPPDATA%\FortniteGame\Saved\Logs` | Fortnite client log directory |
| `UEFN_PROJECT_ROOT` | `C:/GameDev/P4/.../Content/Verse/` | Verse source root (stripped from error file paths) |
| `VERSE_WORKFLOW_HOST` | `127.0.0.1` | Verse Workflow Server host (native build/push) |
| `VERSE_WORKFLOW_PORT` | `1962` | Verse Workflow Server port |
| `UEFN_RELAY_HOST` | `127.0.0.1` | In-editor Python relay host (`uefn_pyrelay.py`) |
| `UEFN_RELAY_PORT` | `8765` | In-editor Python relay port |
| `CU_BRIDGE_HOST` | `127.0.0.1` | Computer-Use desktop bridge host (`uefn_cu_bridge.py`) |
| `CU_BRIDGE_PORT` | `8766` | Computer-Use desktop bridge port |
| `UEFN_SHOTS_DIR` | `A:/BrainDeadPipeline/rexec/shots` | Screenshot output directory (shared with relay) |

All settings are centralized in `src/config.js`.

**Running against a REMOTE editor (agent on one host, UEFN on another):** all three channel hosts
are configurable above, and an SSH local-forward defeats UEFN's loopback-only `:1962`. Full recipe
— tunnel command, what works remotely (compile / editor-python / cu_* / playtest launch all do),
and the caveats — in **`docs/REMOTE-EDITOR-OVER-SSH.md`**. No code change needed; set the env / open
the tunnel and go.

---

## HYDRA Setup

The editor automation and Computer-Use tools require the HYDRA host stack. See
[hydra/SETUP-HYDRA.md](hydra/SETUP-HYDRA.md) for full installation instructions.

Quick start on HYDRA:

```cmd
cd C:\BrainDeadPipeline\uefn-mcp
hydra\install.cmd
```

---

## Build-Fix-Rebuild Workflow

1. **Write or modify Verse code** — edit `.verse` files.
2. **Trigger a build** — call `compile_project` (native, no VS Code) or press `Ctrl+Shift+B` in UEFN.
3. **Wait for results** — `watch_build` blocks until the build finishes, or call `get_verse_errors` / `get_build_status` after.
4. **Fix errors** — read source files at the reported locations, apply fixes.
5. **Repeat** until `get_build_status` returns `"status": "success"`.

---

## Log File Location

```
%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Logs\UnrealEditorFortnite.log
```

UEFN rotates logs (`…/UnrealEditorFortnite.log` → `_2.log` → backups). `src/config.js` always
resolves the **newest** matching file by mtime so parsing never goes stale.

---

## Troubleshooting

### "Log file not found"
UEFN has never been run on this machine, or is installed in a non-default location.
Set `UEFN_LOG_DIR` to the correct path.

### "No build found" / `buildFound: false`
No Verse build markers in the last 50,000 lines. Either UEFN was restarted (log rotated),
or the build happened too far back — increase `maxScanLines` in `src/config.js`.

### `watch_build` times out
Make sure UEFN is open and a build was triggered **after** calling `watch_build`. The
watcher starts from the file position at call time.

### Editor relay / CU bridge not reachable
Verify the HYDRA relay stack is running. See [hydra/SETUP-HYDRA.md](hydra/SETUP-HYDRA.md).
Use `cu_screenshot` / `run_editor_python` after confirming UEFN is open and `init_unreal.py` ran.

**If `compile_project` works but `run_editor_python` gives ECONNREFUSED**, the editor is
alive and the relay simply never armed — those are two different channels (Verse Workflow
Server `:1962` vs relay `:8765`). That split is the fastest triage signal there is.

The usual cause since Fortnite v42.00: enabling **Project Settings → Beta Access → UEFN MCP
Toolset** makes Python initialise LATE. The log shows:

```
LogPython: Python disabled via CVar 'Engine.Python.IsEnabledByDefault'
LogPython: Warning: Python enabled via IPythonScriptPlugin::ForceEnablePythonAtRuntime
```

Python is disabled at startup and force-enabled afterwards by the Toolsets plugin, and that
late path runs only Epic's own plugin scripts — the project's `Content/Python/init_unreal.py`
is never executed. Arm the relay by hand, once per launch, in the editor's Output Log with
the `Cmd:` dropdown switched to **Python**:

```python
import runpy; runpy.run_path(r'<Project>\Content\Python\uefn_pyrelay.py')
```

### A push "succeeded" but nothing changed in game
Two causes, both silent:

1. **Unsaved packages.** A shallow save can miss dirty packages, and Push Changes then cooks
   and reports success while uploading nothing new. Save with
   `EditorLoadingAndSavingUtils.save_dirty_packages(True, True)` and confirm
   `get_dirty_content_packages()` is empty before pushing.
2. **A server-side COOK FAILURE.** A green Verse compile and green actor validation do NOT
   mean pushable — Epic cooks the module afterwards, and a failure there blocks EVERY
   subsequent push until the offending asset or code is removed. Check the editor log:

```
grep -a -E "cook_failure|PlatformCook: Error|Uninitialized property" <editor log>
```

### Bulk mesh/asset operations look unsaved afterwards
Operations like `set_lods` start an **async build**. Saving inside the loop is not enough:
the builds finish AFTER those saves and re-dirty the packages, so an immediate dirty check is
a false all-clear and the editor prompts to save everything on exit. Verify by `.uasset`
mtimes on disk rather than by the dirty flag.

---

## Project Structure

```
uefn-mcp/
  index.js                    # MCP server entry point — registers all tools
  package.json                # Node.js package manifest (type: module)
  src/
    config.js                 # All paths, host:port, tuning constants — single source of truth
    error-parser.js           # Regex-based line parsers and deduplication
    log-parser.js             # Log reading, build block detection, error extraction
    build-watcher.js          # Filesystem watcher for live build tailing
    verse-workflow-client.js  # Native Verse Workflow Server client (compile/push)
    editor-python-client.js   # In-editor Python relay client (run_editor_python)
    editor-tools.js           # Editor automation snippet builders (scene/actor/device tools)
    asset-tools.js            # Asset/prop/property tools (place_prop, list_assets, …)
    computer-use.js           # Computer-Use tool implementations (cu_* tools)
    cu-bridge-client.js       # TCP client for the CU desktop bridge (uefn_cu_bridge.py)
    screenshot.js             # Viewport screenshot via take_high_res_screenshot
  scripts/
    smoke.js                  # Offline smoke test (syntax + tool registration + optional pings)
  hydra/
    SETUP-HYDRA.md            # Full HYDRA installation guide
    install.cmd               # One-shot installer for HYDRA
    setup.ps1                 # PowerShell setup helper
    init_unreal.py            # Auto-arm relay + CU bridge when UEFN opens
    uefn_pyrelay.py           # In-editor Python relay server
    uefn_cu_bridge.py         # Desktop Computer-Use bridge (pyautogui)
    uefn-watchdog.cmd         # Watchdog to restart relay if UEFN restarts
  docs/
    MCP-ECOSYSTEM.md          # How uefn-mcp, verse-cortex, verse-mcp, verse-gen, vscode-mcp relate
```

---

## License

Internal tool — not published.

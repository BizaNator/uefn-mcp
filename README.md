# uefn-mcp

**Client-side** [Model Context Protocol](https://modelcontextprotocol.io/) package for Unreal Editor for Fortnite. It runs **on the user's machine** (stdio MCP): Verse compile, editor inject, log triage, local digest SQLite verify, and a local compile worker that polls a broker **outbound**.

This repo is **not** a Cloudflare Worker and does **not** host Vectorize, metering, or the Verse Island corpus. Those live in **BiloxiStudios/VerseIsland** (`mcp-server`, `uefnmcp-connector`, `vi-site-worker`).

| This repo (UEFN MCP) | Verse Island (hosted) |
|---|---|
| On-machine **build / compile / editor** tool | **Knowledge / corpus** product |
| stdio MCP next to UEFN | Hosted `/mcp` (HTTP) |
| Local `*.digest.verse` → SQLite (exact existence) | Vectorize + workflows (semantic “how do I”) |
| `client/` = **local compile farm** (Windows worker) | Broker + site + connector |
| Outbound only (worker polls, digest upload POSTs) | Accepts jobs / digests / KB queries |

Works with any MCP-compatible client: Claude Code, Claude Desktop, Cursor, etc.

---

## Client vs server map

Every MCP tool, skill, and `client/` script is classified here. **CLIENT** stays in this package. **SERVER** must not be implemented here — this repo ships a thin stub or HTTP client that calls the hosted `/mcp`.

### MCP tools

| Tool | Side | Notes |
|------|------|--------|
| `get_verse_errors` | CLIENT | Newest editor-log Verse compile errors |
| `get_build_status` | CLIENT | Pass/fail + counts |
| `watch_build` | CLIENT | Tail until next compile finishes |
| `get_runtime_errors` | CLIENT | LogVerse from editor + Fortnite client |
| `get_session_diagnostics` | CLIENT | Multi-source playtest triage |
| `compile_project` | CLIENT | Native Verse Workflow Server `:1962` |
| `push_verse_changes` | CLIENT | Hot-reload via `:1962` |
| `run_editor_python` | CLIENT | In-editor `unreal` API via relay |
| `list_level_actors` `get_actor_details` `get_scene_graph` | CLIENT | Scene inspect |
| `list_device_classes` `place_device` `delete_actor` | CLIENT | Device place/remove |
| `set_actor_transform` `get_actor_properties` `set_actor_property` | CLIENT | Actor edit |
| `check_validation` `save_editor` | CLIENT | Validate / persist |
| `list_assets` `place_prop` `duplicate_actor` `set_actor_folder` | CLIENT | Props / outliner |
| `take_screenshot` | CLIENT | Viewport PNG |
| `cu_screenshot` `cu_click` `cu_move` `cu_type` `cu_key` `cu_hotkey` `cu_scroll` `cu_drag` | CLIENT | Desktop CU bridge `:8766` |
| `session_control` | CLIENT | Playtest lifecycle hotkeys |
| `render_device_thumbnail` `capture_device_details_panel` | CLIENT | Capture locally; NAS copy is optional outbound, not required |
| `search_digest` `get_symbol` `list_members` `list_modules` `validate_symbol` `list_devices` | CLIENT | **VISL-277** local SQLite from this install’s digests |
| `client_status` | CLIENT | Setup-skill verification packed as a tool |
| `search_hosted_kb` `call_hosted_mcp` | SERVER stub | **VISL-128** HTTP client to `HOSTED_MCP_URL` (`/mcp`). No Vectorize in-process. |

### Skills

| Skill | Side | Notes |
|-------|------|--------|
| `skills/uefn-mcp-setup` | CLIENT | Procedure. Verification is also `client_status`. |
| `skills/uefn-scene-building` | CLIENT workflow | Uses existing editor/CU tools. Corpus/article attach is Verse Island, not this package. |

### `client/` scripts (local compile farm — not a hosted tool pack)

| Script | Side | Notes |
|--------|------|--------|
| `setup.ps1` `install.cmd` `doctor.ps1` `new-project.ps1` | CLIENT | Provision / health this Windows UEFN box |
| `init_unreal.py` `uefn_pyrelay.py` `uefn_cu_bridge.py` `uefn-watchdog.cmd` `relaunch_editor.ps1` | CLIENT | Arm relay + CU + crash recovery |
| `canary_verdict.py` `test_canary_verdict.py` | CLIENT | Honest-compile canary (shared verdict core) |
| `local_digest_db.py` | CLIENT | **VISL-277** digest parse + SQLite (build on the box, never pack) |
| `compile_worker.py` `compile_worker.cmd` | CLIENT | **VISL-85** outbound poll `GET /work`, local compile, `POST` result |
| `provision_worker.cmd` | CLIENT | **VISL-23** stamp a new build VM as a worker (not the broker) |
| Digest `POST /digests` from the worker | CLIENT outbound | **VISL-6** — worker uploads; broker is Verse Island |
| Compile **broker**, Vectorize, `vi-site-worker`, metering | SERVER | Verse Island. Not shipped here. Duplicate `client/` copies on Verse Island are out of scope for this PR. |

---

## How this repo talks to the hosted MCP

```
  MCP client (Cursor / Claude)
           │  stdio
           ▼
     uefn-mcp (this repo, on the UEFN machine)
        │  compile / editor / logs / local digest SQL
        │
        │  optional HTTP  POST { tool, arguments }
        ▼
     HOSTED_MCP_URL  (default unset)
        e.g. https://verseisland.com/mcp
           │
           ▼
     BiloxiStudios/VerseIsland  — Vectorize, corpus, metering
```

Set `HOSTED_MCP_URL` (and optional `HOSTED_MCP_KEY`) to enable `search_hosted_kb` / `call_hosted_mcp`. If unset, those tools return a clear remote-only stub. **Local digest tools work offline** and are the authority for “does this symbol exist on *this* editor.”

`compile_project` may attach `hostedKb` hints on unknown-identifier errors when the URL is set. Failure of the remote call never fails the compile.

Do **not** point this process at `vi-site-worker` or import Vectorize.

---

## `client/` is a local compile farm

`client/` installs and runs **on a Windows UEFN box** (the internal build machine is called HYDRA; that is ops context, not this folder's name):

1. One-shot `setup.ps1` arms `:1962` / `:8765` / `:8766` + watchdog.
2. `compile_worker.py` (VISL-85) polls a **broker** outbound (`BROKER_URL` + `BROKER_SECRET`). Nothing connects into the build machine.
3. On a job it writes scratch Verse and runs `scripts/compile-once.mjs` against the **local** editor.
4. Optional `DIGEST_DIR_WIN` → outbound `POST /digests` (VISL-6).

The **broker service** (queue, auth, `/healthz`) is hosted with Verse Island. `provision_worker.cmd` only provisions **this** client worker. This is not a hosted MCP tool pack.

See [client/SETUP.md](client/SETUP.md) and [client/README.md](client/README.md).

---

## Requirements

- **Node.js** v18 or later (ES modules + top-level `await`)
- **Python 3** (local digest SQLite + compile worker / canary)
- **UEFN** installed and run at least once (log file + digest files)
- For editor automation: the `client/` relay stack — [client/SETUP.md](client/SETUP.md)

---

## Installation

```bash
cd C:/GameDev/tools/uefn-mcp
npm install
```

Register as a **stdio** server on the **same machine as UEFN**:

```bash
claude mcp add uefn-mcp -- node "C:/GameDev/tools/uefn-mcp/index.js"
```

---

## Local digest search (VISL-277)

Built on first use from the live install — **never packed** (a packed DB reintroduces 41.20-vs-41.30 staleness).

| Digest | Clock | Path |
|--------|--------|------|
| `Fortnite.digest.verse` `Verse.digest.verse` `UnrealEngine.digest.verse` | UEFN update (cold) | `UEFN_DIGEST_DIR` or under `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\VerseProject` |
| `Assets.digest.verse` | compile/import (hot, **per project**) | `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\VerseProject\<P>\<P>-Assets\Assets.digest.verse` |

**Never** read `<P>-Published-Assets` (permanent 316-byte blank). Hash-settle (blake2b, two samples) before parsing — Assets is written in-place.

Canon in every response: *the digest says what EXISTS; the compiler says how to SPELL it.* A miss is not proof of absence.

Env: `UEFN_DIGEST_DIR`, `UEFN_VERSE_PROJECT_DIR`, `UEFN_PROJECT_NAME`, `UEFN_DIGEST_DB`, `UEFN_DIGEST_PYTHON`.

---

## Smoke Test

```bash
npm test                    # syntax + real tool registration + optional pings
npm run test:unit           # digest / hosted-client / worker / screenshot tests
npm run smoke:offline       # syntax + tool registration only
```

---

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `UEFN_LOG_DIR` | `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Logs` | UEFN editor log directory |
| `FORTNITE_LOG_DIR` | `%LOCALAPPDATA%\FortniteGame\Saved\Logs` | Fortnite client log directory |
| `UEFN_PROJECT_ROOT` | (see `src/config.js`) | Verse source root (stripped from error paths) |
| `UEFN_PROJECT_PATH` | | Project root (client_status / setup) |
| `UEFN_PROJECT_NAME` | | Assets digest project key |
| `VERSE_WORKFLOW_HOST` / `PORT` | `127.0.0.1` / `1962` | Verse Workflow Server |
| `UEFN_RELAY_HOST` / `PORT` | `127.0.0.1` / `8765` | In-editor Python relay |
| `CU_BRIDGE_HOST` / `PORT` | `127.0.0.1` / `8766` | Computer-Use bridge |
| `UEFN_SHOTS_DIR` | `%LOCALAPPDATA%/uefn-mcp` related | Screenshot output |
| `HOSTED_MCP_URL` | *(unset)* | Remote Verse Island `/mcp` |
| `HOSTED_MCP_KEY` | | Optional bearer token |
| `BROKER_URL` / `BROKER_SECRET` | | Client compile worker outbound poll |
| `DIGEST_DIR_WIN` | | Worker digest upload root |
| `UEFN_DIGEST_DIR` | | Local digest discovery root |

Remote editor over SSH: **`docs/REMOTE-EDITOR-OVER-SSH.md`**.

---

## Build-Fix-Rebuild Workflow

1. **Exact API check (offline)** — `get_symbol` / `search_digest` against this install.
2. **Optional semantic help** — `search_hosted_kb` if `HOSTED_MCP_URL` is set.
3. **Write** Verse.
4. **`compile_project`** (or `Ctrl+Shift+B`).
5. **`watch_build` / `get_verse_errors` / `get_build_status`**.
6. Repeat until `"status": "success"`. Playtest: `get_runtime_errors` / `get_session_diagnostics`.

---

## Project Structure

```
uefn-mcp/
  index.js                    # stdio entry — createUeFnMcpServer()
  src/server.js               # All MCP tool registration
  src/digest-db.js            # Node wrapper → client/local_digest_db.py
  src/hosted-mcp-client.js    # Thin HTTP client to hosted /mcp (no Vectorize)
  src/client-status.js         # Setup verification tool
  client/
    local_digest_db.py        # VISL-277 SQLite index (client canonical)
    compile_worker.py         # VISL-85 outbound compile farm
    provision_worker.cmd      # VISL-23 worker-only provision
    SETUP.md
  skills/
    uefn-mcp-setup/
    uefn-scene-building/
```

---

## License

Internal tool — not published.

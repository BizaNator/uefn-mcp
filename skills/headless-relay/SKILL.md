---
name: headless-relay
description: Set up, run, check and extend the headless Blender and headless Unreal connectors on this machine, so a cloud agent can run Blender exports and stock Unreal jobs here through the hosted relay. Use when asked to connect Blender or Unreal to uefnmcp.com, when a connector refuses to start, or when adding a Blender or Unreal tool to the client.
---

# Headless Blender and Unreal connectors (local playbook)

Two opt-in connectors let an agent on uefnmcp.com run jobs on this machine with
no inbound port: `start_blender_relay` (toolset `UEFNMCP.Blender`) and
`start_unreal_headless_relay` (toolset `UEFNMCP.UnrealHeadless`). They are not the
editor relay: `start_editor_relay` drives a running UEFN or Unreal editor.

Reference: `docs/BLENDER-RELAY.md`, `docs/UNREAL-HEADLESS-RELAY.md`, and the
design and plan in `docs/HEADLESS-RELAY-PLAN.md`. Moving assets between Blender,
stock Unreal and UEFN is the hosted playbook `get_skill('unreal-uefn-migration')`.

## Before you start

- The machine owner decides. Start a connector only when the owner asked for it
  or set its variable. Never add a startup task for it.
- Every path is the owner's setting. Do not invent a default engine, project or
  folder, and do not copy one from another machine or studio.
- Windows is the normal case. Check `client_status` for the platform first.

## Blender

1. Blender must be installed. On Windows the connector finds the newest install
   under `Program Files\Blender Foundation` without `PATH`. On Linux it uses
   `PATH`, then `/usr/local/bin`, `/usr/bin`, `/snap/bin`, unpacked
   `blender-*` folders under `/opt` or the home folder (newest first),
   `~/.local/bin` and the flatpak launcher. On macOS, the app bundle.
   `UEFN_BLENDER_PATH` pins one on any platform.
2. Choose the folders the agent may read: the work folder
   (`UEFN_BLENDER_WORK_DIR`, default under the user's `.uefn-mcp`) and any
   extra ones in `UEFN_BLENDER_ROOTS` (`;` between folders on Windows).
3. Start: `start_blender_relay({ project_id })`. Read the answer: machine id,
   Blender version, tool count.
4. Check: `blender_relay_status({})` shows `running`.
5. From the hosted side the agent calls `editor_relay_capabilities` for that
   machine id, then `blender_info`.

Tools: `export_static_fbx`, `export_parts`, `verify_exports`, `audit_fbx_names`,
`export_character`, `inspect_fbx`, `inspect_character`, `check_logo_uv`,
`render_preview`, `blender_info`. A typical prop delivery is `export_parts`, then
`verify_exports` on its `EXPORTS.json`, then the UEFN import and readback.
`verify_exports` has two optional checks, `uv_channels` and `onehot_mask`: turn
them on only for kits whose materials need them.

## Unreal (stock engine, headless)

1. Set `UEFN_UNREAL_UPROJECT` to the source project. Required.
2. Engine. Windows: the connector reads the Epic launcher's install list. With
   one engine nothing else is needed. With several it stops with
   `unreal_version_required` and lists them: set `UEFN_UNREAL_VERSION` to the
   release whose packages the UEFN project loads. Linux and macOS: set
   `UEFN_UNREAL_CMD`. A wrapper script is fine there; then also set
   `UEFN_UNREAL_ENGINE_ROOT` so the version can be read.
3. Work folder with no spaces anywhere in its path, short:
   `UEFN_UNREAL_WORK_DIR`, for example `C:\uefn-work`. A user folder with a
   space in the name is refused at start with `work_dir_has_whitespace`.
4. Optional owner settings: `UEFN_UNREAL_REFERENCE_PACKAGE` (a `.uasset` the
   UEFN project loads, the default version reference), `UEFN_UNREAL_LOCK_FILE`
   (share one lock with other tools that open this project),
   `UEFN_UNREAL_DISABLE_PLUGINS`, `UEFN_UNREAL_EXTRA_ARGS`.
5. Start: `start_unreal_headless_relay({ project_id })`. Read `engine_version`.
   If it is `unknown`, fix step 2 before any migrate.
6. Close any editor that has the source project open before a job runs.

Tools: `unreal_info`, `check_package_headers`, `migrate_to_staging`. Migrate
re-saves packages with the engine that runs it, so the engine must be one the
UEFN project loads; the header check against the reference proves it.

## Reading a result

- `status: completed` with `isError: false` is a finished job. Read `proof`: it
  says whether this is source evidence or a header read, never an import.
- A refusal (`input_outside_allowed_roots`, `job_folder_exists`,
  `script_path_has_whitespace`, `unsupported_*_tool`) keeps the connector up.
  Report the code; do not retry with another path.
- `note` on an Unreal job means the commandlet exited non-zero or crashed after
  the script finished. Read the log in the job folder before trusting outputs.
- `marker_found: false` means the script did not finish, whatever the exit code.
- Paths in results are relative to the work folder: `jobs/<call id>/out`.
- Connector status `recovering` with a `fault` means the hosted side is
  unreachable and the connector is backing off. Wait; it resumes by itself.
  `failed` with `hosted_unreachable` means the window ran out: report the fault and
  ask the machine owner to start the connector again.
- `reconciliations` above 0 means a command was lost in transit and marked
  `uncertain` by the server. Never repeat it without asking: it may have been
  claimed, and the connector did not run it.
- Several Unreal engines on one machine are separate machine ids
  (`<host>:unreal-headless-<version>`). Call each by its own id.

## When a connector will not start

| Message | Fix |
|---|---|
| `blender_not_found` | Install Blender, or set `UEFN_BLENDER_PATH` to `blender.exe` |
| `*_must_be_exe` | Point at the `.exe`, not a `.cmd` or `.bat` |
| `unreal_cmd_required` | No engine found: install one or set `UEFN_UNREAL_CMD` |
| `unreal_version_required` | Set `UEFN_UNREAL_VERSION` to one of the listed releases |
| `unreal_uproject_required` / `_not_found` | Set `UEFN_UNREAL_UPROJECT` to an existing `.uproject` |
| `unreal-headless_work_dir_has_whitespace` | Work folder with no spaces |
| `*_root_not_found` | A folder in the roots setting does not exist |
| `unreal_reference_package_not_found` | Fix or unset `UEFN_UNREAL_REFERENCE_PACKAGE` |
| `*_relay_already_running` | Stop it first, or read its status |

## Adding a tool

1. Script: Blender under `skills/blender-to-uefn/scripts/`, Unreal under
   `client/unreal_headless/`. Read arguments (Blender) or the job file named by
   `UEFNMCP_JOB_JSON` (Unreal). Write only into the job's output folder. Write a
   JSON report. Print a marker line last. Exit non-zero on a failed check.
2. Catalog entry in `src/blender-hosted-relay.js` or
   `src/unreal-headless-relay.js`: a schema built with `obj(...)`, input paths
   through `c.input(path, [extensions])`, outputs under `c.out`, `report` naming
   the JSON file.
3. Tests: a stubbed-process unit test, and for Blender a step in the gated real
   Blender test (`UEFN_TEST_BLENDER=1`, run by the Windows workflow).
4. Docs: the engine doc's tool table, the tool description in
   `src/playtest-tools.js`, and section 3 of `docs/HEADLESS-RELAY-PLAN.md`.
5. Rules: no code from the hosted side; refuse before any effect; success from
   the job's own evidence; no studio names or paths anywhere; studio-only checks
   are options, off by default; Windows first.

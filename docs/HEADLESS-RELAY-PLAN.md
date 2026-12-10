# Headless Blender and Unreal on the hosted relay: plan, design and handoff

This is the working plan for letting a cloud agent drive Blender and stock Unreal
Engine on a studio's own machine through uefnmcp.com, and for moving assets
between Blender, stock Unreal and UEFN without validation errors. It is written
for the next person or agent who extends it. Setup details live in
[BLENDER-RELAY.md](BLENDER-RELAY.md) and
[UNREAL-HEADLESS-RELAY.md](UNREAL-HEADLESS-RELAY.md).

Everything here is generic. A studio supplies its own engine, project and folder
paths as settings on its own machine. No path, machine, project or person from any
one studio belongs in this repository, in a hosted skill, or in a plugin copy.

## 1. What was asked

Let UEFNMCP control headless Blender and headless (or GUI) stock Unreal through
the relay, as it already does for UEFN and for a running Unreal editor's own MCP,
and add migration tools between stock Unreal and UEFN that do not cause
validation errors. Most users run Windows, so Windows comes first.

## 2. How it works

```
cloud agent ──editor_relay_call──▶ uefnmcp.com relay ◀──poll / complete── connector on the studio PC
                                                                          │
                                                   one process per job:   ├─ blender -b ... --python <bundled script>
                                                                          └─ UnrealEditor-Cmd <uproject> -run=pythonscript
```

- **Outbound only.** The connector polls the hosted relay. No inbound port.
- **One machine id per connector.** `<hostname>:blender` and
  `<hostname>:unreal-headless-<version>` register beside any UEFN or Unreal editor
  connector on the same PC. Each Unreal engine on a machine is its own
  connector, with its own status. The hosted relay stores any catalog a machine
  registers, so a new toolset needs no Worker change.
- **Fixed catalogs.** Toolsets `UEFNMCP.Blender` and `UEFNMCP.UnrealHeadless`.
  Each tool maps to a bundled script with validated arguments. There is no tool
  that runs code sent from the hosted side. `run_owner_script` lists only
  scripts the machine owner placed in an opt-in folder, chosen by name.
- **Shared core.** `src/headless-job-relay.js` holds the loop, input checks,
  job folders, path scrubbing and process runner. Each engine file
  (`src/blender-hosted-relay.js`, `src/unreal-headless-relay.js`) supplies
  detection, a catalog and a runner.
- **Package headers without an editor.** `src/uasset-header.js` reads a
  `.uasset` / `.umap` summary: object versions, named custom versions, package
  name, Private flag. It backs `check_package_headers` locally and on the relay.

## 3. What exists (uefn-mcp)

| Area | Tools | Files |
|---|---|---|
| Blender connector | `start_blender_relay`, `blender_relay_status`, `stop_blender_relay` | `src/blender-hosted-relay.js` |
| Blender catalog | `blender_info`, `export_static_fbx`, `export_parts`, `verify_exports`, `audit_fbx_names`, `export_character`, `inspect_fbx`, `inspect_character`, `check_logo_uv`, `render_preview`, opt-in `run_owner_script` | `skills/blender-to-uefn/scripts/` |
| Unreal connector | `start_unreal_headless_relay`, `unreal_headless_relay_status`, `stop_unreal_headless_relay` | `src/unreal-headless-relay.js` |
| Unreal catalog | `unreal_info`, `check_package_headers`, `migrate_to_staging`, opt-in `run_owner_script` | `client/unreal_headless/migrate_to_staging.py` |
| Local header check | `check_package_headers` | `src/uasset-header.js` |
| Tests | 10 Blender, 13 Unreal (one real Blender run, gated) | `test/blender-hosted-relay.test.js`, `test/unreal-headless-relay.test.js` |
| Windows CI | Connector tests on `windows-latest` with Blender installed | `.github/workflows/headless-relay-windows.yml` |

Hosted playbook: `get_skill('unreal-uefn-migration')` (VerseIsland
`packages/cloudflare-worker/uefnmcp-worker/skills/unreal-uefn-migration.md`).
Client pointer: `skills/unreal-uefn-migration/SKILL.md`. Local operator
playbook: `skills/headless-relay/SKILL.md`.

## 4. What a studio sets on its machine

Every machine-specific value is a setting. None has a studio default in code.

| Need | Blender | Unreal |
|---|---|---|
| Engine | found under `Program Files\Blender Foundation` (newest), or `UEFN_BLENDER_PATH` | found from the Epic launcher list on Windows; `UEFN_UNREAL_VERSION` when several; or `UEFN_UNREAL_CMD` |
| Engine root, when the command is a wrapper | not needed | `UEFN_UNREAL_ENGINE_ROOT` or `UEFN_UNREAL_ENGINE_VERSION` |
| Source project | the `.blend` per call | `UEFN_UNREAL_UPROJECT` |
| Work and log folder | `UEFN_BLENDER_WORK_DIR` | `UEFN_UNREAL_WORK_DIR` (no spaces) |
| Extra readable folders | `UEFN_BLENDER_ROOTS` | `UEFN_UNREAL_ROOTS` |
| Owner scripts | `UEFN_BLENDER_SCRIPT_DIR` | `UEFN_UNREAL_SCRIPT_DIR` (no spaces) |
| Shared lock with other tools | not needed | `UEFN_UNREAL_LOCK_FILE` |
| Reference package the UEFN project loads | not needed | `UEFN_UNREAL_REFERENCE_PACKAGE` |
| Plugins to turn off | not needed | `UEFN_UNREAL_DISABLE_PLUGINS` |
| Cache and other engine flags | not needed | `UEFN_UNREAL_EXTRA_ARGS` |
| Start with the client | `UEFN_HOSTED_BLENDER_RELAY=1` | `UEFN_HOSTED_UNREAL_HEADLESS_RELAY=1` |
| Project and machine id | `UEFN_HOSTED_PROJECT_ID`, `UEFN_HOSTED_BLENDER_MACHINE_ID` | `UEFN_HOSTED_PROJECT_ID`, `UEFN_HOSTED_UNREAL_HEADLESS_MACHINE_ID` |

A studio that already has its own runner (memory check, one-writer lock across
agents) may point `UEFN_UNREAL_CMD` at it on Linux or macOS, as long as it takes
the same arguments. On Windows the command must be the `.exe`, because the
connector never starts a shell.

## 5. Design rules for every addition

1. **No code from the hosted side.** A new capability is a bundled script plus a
   catalog entry with a JSON schema, or an owner script chosen by name.
2. **Refuse before any effect.** Validate arguments, check the input root on the
   path as written, then again after links resolve. A refusal keeps the
   connector running and returns a code.
3. **Success is proven by the job, not the exit code.** Unreal: the marker line
   the script prints last, read from this run's log. A non-zero exit after the
   marker is reported. Blender scripts write a report file and exit non-zero on
   a failed check.
4. **Source evidence is not import proof.** A Blender round trip or a header
   pass removes known causes. The proof is the UEFN readback and Launch Session.
   Results say which one they are (`proof`).
5. **Results never name the machine.** Paths are relative to the work folder;
   anything else is scrubbed in every Windows spelling.
6. **One job at a time per connector, never replayed.** A call id that was seen
   is refused.
7. **Windows first.** Find installs where Windows puts them. No shell. No spaces
   in paths handed to the Unreal commandlet. Short work folders (260 characters).
   Test on `windows-latest`.
8. **Generic.** No studio's paths, names or project ids in code, docs, skills or
   tests. Studio rules that differ (2 UV channels, a mask material) are
   optional checks, off by default.
9. **Write nothing into another project.** Migrate goes to a staging folder in
   the job. Landing it is a separate, reviewed step.
10. **Opt-in.** No connector starts unless the owner asks or sets its variable.

### Connection faults

- A transport failure on any hosted call (`fetch failed`, a reset or timed-out
  connection, HTTP 404 for an expired session, 408, 425, 429 or 5xx) is retried
  with backoff: 2 s doubling to 60 s, with jitter, for up to
  `<PREFIX>_RECOVERY_SECONDS` (default 900). Status shows `state: recovering` and a
  `fault` (call kind, attempts, cleaned error, next retry). After recovery the
  fault moves to `last_fault` and `recoveries` counts it.
- A refusal from the server (session mismatch, scope, sign-in) still stops the
  connector. So does an outage longer than the window, with the fault kept in
  status.
- A job is never run twice. Only the completion report is re-sent, unchanged:
  the server keeps the first one and answers a copy as a replay.
- A lost poll reply: the server claimed a command, the connector never saw it, and
  every later poll answers `busy`. The connector re-registers under a new session.
  The server then marks that command `uncertain`; it is not run and not replayed.
  Status shows `reconciliations` and `last_reconciliation`.
- A heartbeat that fails in transit during a job is counted (`heartbeat_faults`),
  not fatal.

## 6. How to add a tool

1. Write the script under `skills/blender-to-uefn/scripts/` (Blender) or
   `client/unreal_headless/` (Unreal). It reads only its arguments (Blender) or
   the job file named by `UEFNMCP_JOB_JSON` (Unreal), writes into the job's
   `out` folder, writes a JSON report, and prints a marker line last.
2. Add the catalog entry: `inputSchema` with `obj(...)`, paths through
   `c.input(path, [extensions])`, outputs under `c.out`, `report` naming the
   JSON file.
3. Add a unit test with a stubbed process, and extend the gated real-Blender
   test when the script runs in Blender.
4. Add the tool to the table in the engine's doc, to the tool description in
   `src/playtest-tools.js`, and to section 3 above.
5. If an agent needs to know when to use it, add a line to the hosted
   `unreal-uefn-migration` skill or `blender-to-uefn` (VerseIsland), never a
   copy of the playbook here.
6. Check that nothing names a studio, then push. The Windows workflow runs on
   any change to these files.

## 7. Proven and not proven

| | State |
|---|---|
| Blender connector through uefnmcp.com on a Linux host | Proven: `blender_info` completed through the live relay |
| Blender export and FBX inspection | Proven on real Blender 5.1.2 (Linux, stand-in client) and Blender 5.3 (Windows CI) |
| `export_parts`, `verify_exports`, `audit_fbx_names` | Real-Blender run in the Windows workflow; not yet on a studio machine |
| Unreal connector through uefnmcp.com on a Linux host | Proven: `unreal_info` and `check_package_headers` completed through the live relay |
| Header reader on real packages | Proven: version streams named correctly, Private read correctly, against a reference the UEFN project loads |
| Recovery from a lost connection while idle | Unit tests only (stand-in hosted side). A crew Blender connector stopped on one `fetch failed` at an earlier head |
| Two Unreal engines on one host | Unit tests only. Needs a live check: two labelled connectors, each reading the same reference |
| `migrate_to_staging` | Not run live. The missing project file and the exit code rule found in a local test are fixed; needs a rerun |
| Headless Unreal on Windows | Not run. Install discovery is tested against a simulated launcher list |
| Landing staged packages in a UEFN project | No tool yet |
| UEFN to Blender or stock Unreal (reverse) | No tool yet |

## 8. Plan, in order

1. **Rerun on a studio host:** `migrate_to_staging` with a small package, a
   reference package and `require_private`, on the engine version the UEFN
   project loads. Then the three new Blender tools on a real kit.
2. **Headless Unreal on a Windows PC** with a launcher install. Owner's window,
   owner's approval.
3. **Land staged packages.** A UEFN editor relay step that imports or moves the
   staged files with the destination editor closed, then reads them back
   (loads, references inside the destination root, Private). Until then, an
   owner script does it.
4. **UEFN readback after an FBX import:** triangles, bounds, collision counts,
   slots and material against `EXPORTS.json`, through the UEFN editor relay.
   That closes the loop the Blender record starts.
5. **Reverse route.** Export from a running UEFN editor (FBX/OBJ) through the
   editor relay into a job folder, then `inspect_fbx` on the Blender machine.
   Reference only, never a source of truth.
6. **Hosted wrappers.** First-class hosted tools (for example
   `blender_export_parts`) that pick a registered machine and call the relay,
   so an agent does not build `_relay` arguments by hand.
7. **Machines view.** Blender and headless Unreal rows in the Portal Machines
   view, from the relay's registration and last contact.
8. **Outputs off the machine.** Optional upload of job outputs to private
   project storage, size-capped, for agents that cannot read the studio disk.
9. **Character route.** Body, cloth and animation ports (skeleton match, bind
   pose match, retarget) as owner scripts first, then bundled tools once a
   second studio needs the same steps.

## 9. Handoff

**Pull requests.** uefn-mcp PR 252 (client: connectors, tools, docs, Windows CI,
the client pointer skill). VerseIsland PR 1575 (hosted `unreal-uefn-migration`
skill). Merge 252 first: the hosted skill names tools only 252 adds. Merging to
VerseIsland `main` deploys the Worker.

**For a studio testing it.**

1. Check out the PR branch or update the client after it merges.
2. Set the values in section 4 for your machine. On Windows, set a work folder
   with no spaces for Unreal, for example `C:\uefn-work`.
3. Start the connectors with your hosted project id. Check
   `blender_relay_status` and `unreal_headless_relay_status`.
4. From the hosted side, call `editor_relay_capabilities` for each machine id,
   then `blender_info` and `unreal_info`.
5. Run the list in section 8 step 1 and report each call's status, `proof`,
   `note` and any refusal code. Say which engine version ran.

**Open decisions for the project owner.**

- Whether connectors should start at machine boot (a scheduled task), or only
  when an agent asks. Today: only when asked or set.
- Whether job outputs may be uploaded to hosted storage (plan step 8).
- Which studio rules become default checks rather than options.

**Rules carried from studios that already do this daily** (in the hosted skill):
ports are built in the engine release UEFN loads; every new package is saved
Private; nothing is copied into a project by hand; a rejected package is moved
out of Content, not left there or deleted; one editor operation per relay call
with a readback between; restart the editor every few dozen saves; set LOD For
Collision back to 0 after a LOD pass; check for absence (zero triangles, empty
lists) before calling anything done.

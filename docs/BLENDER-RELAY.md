# Headless Blender relay

`start_blender_relay` connects Blender on this machine to a hosted project. It
uses the same outbound poll as the editor relay, so there is no inbound port. A
cloud agent with write access to the project can then run Blender jobs here with
hosted `editor_relay_call`.

The connector registers under its own machine id (default `<hostname>:blender`),
so a UEFN or Unreal connector on the same PC keeps running beside it.

## Start

```
start_blender_relay({ project_id, org_id?, machine_id?, blender_path?, work_dir? })
blender_relay_status({})
stop_blender_relay({})
```

| Variable | Effect |
|---|---|
| `UEFN_HOSTED_BLENDER_RELAY=1` | Start the connector with the stdio process. Off by default. |
| `UEFN_HOSTED_BLENDER_PROJECT_ID` | Project for autostart. Falls back to `UEFN_HOSTED_PROJECT_ID`. |
| `UEFN_HOSTED_BLENDER_MACHINE_ID` | Machine id. Default `<hostname>:blender`. |
| `UEFN_BLENDER_PATH` | Blender executable. Then `BLENDER_PATH`, then `PATH`, then the usual install folder. |
| `UEFN_BLENDER_WORK_DIR` | Work folder. Default `%USERPROFILE%\.uefn-mcp\blender-work` (`~/.uefn-mcp/blender-work` elsewhere). Jobs go in `jobs/<call id>/out`. |
| `UEFN_BLENDER_ROOTS` | Extra folders inputs may be read from, separated like `PATH` (`;` on Windows, `:` elsewhere). |
| `UEFN_BLENDER_SCRIPT_DIR` | Folder of your own `.py` scripts to expose as `run_owner_script`. |

### Linux and macOS

When `blender` is not on the `PATH` the connector sees (a service or scheduled
job often has a short one), it looks in `/usr/local/bin`, `/usr/bin`,
`/snap/bin`, unpacked tarball folders such as `/opt/blender-5.1.2-linux-x64` or
`~/blender-5.1.2-linux-x64` (newest first), `~/.local/bin`, and last the flatpak
launcher `org.blender.Blender` (its sandbox must be able to read the work folder).
On macOS it looks in `/Applications/Blender.app` and `~/Applications/Blender.app`.
Set `UEFN_BLENDER_PATH` to pin one.

### Windows

The Blender installer does not put `blender.exe` on `PATH`. The connector looks
in `C:\Program Files\Blender Foundation\Blender <version>\` and takes the
newest, then the Steam install folder. Set `UEFN_BLENDER_PATH` only to pin a
different one. It must be the `.exe`: a `.cmd` or `.bat` wrapper is refused,
because the connector never starts a shell.

In the client's `mcpServers` entry:

```json
"env": {
  "UEFN_HOSTED_BLENDER_RELAY": "1",
  "UEFN_HOSTED_PROJECT_ID": "<project id>",
  "UEFN_BLENDER_ROOTS": "D:\\Art\\Exports;D:\\Art\\Source"
}
```

Paths in results are scrubbed in every Windows spelling (either slash, doubled
backslashes, any letter case).

## Tools (toolset `UEFNMCP.Blender`)

| Tool | Runs |
|---|---|
| `blender_info` | Version, tool list, owner script names. Starts no process. |
| `export_static_fbx` | `export_uefn_fbx.py` on a `.blend`. |
| `export_character` | `export_character.py`: bound parts or one action. |
| `inspect_fbx` | `inspect_fbx.py` on one or more FBX files. |
| `inspect_character` | `inspect_character.py`; `face_map: "arkit"` uses the bundled table. |
| `check_logo_uv` | `check_logo_uv.py` template against candidate. |
| `export_parts` | `export_parts.py`: one FBX per named part with ordered slots and its `UCX_` hulls, triangulated, names read back from the FBX bytes. Writes `EXPORTS.json` and `MANIFEST.sha256`. |
| `verify_exports` | `verify_exports.py`: cold re-import of every row in an `EXPORTS.json`. Bounds, triangles, slots, triangles per slot, hull names. `uv_channels` and `onehot_mask` are optional checks for kits that need them. |
| `audit_fbx_names` | `audit_fbx_names.py`: Geometry name equals Model name and the Model is unparented, read from the FBX bytes without importing. |
| `render_preview` | `render_preview.py` view sheet, optional MP4. |
| `run_owner_script` | Listed only when `UEFN_BLENDER_SCRIPT_DIR` has scripts. |

Call from hosted MCP:

```
editor_relay_call({ _relay: { project_id, machine_id, request_id },
  toolset: "UEFNMCP.Blender", tool: "export_static_fbx",
  arguments: { blend: "props/crate.blend", strict: true } })
```

A job can run longer than the hosted wait. Read it later with
`editor_relay_result`.

## Connection faults

A lost connection while the connector waits for work no longer stops it. It backs
off (2 s doubling to 60 s) for up to `UEFN_BLENDER_RECOVERY_SECONDS` (default 900)
and shows `state: recovering` with a `fault` in `blender_relay_status`. A job is
never run twice. Details: `docs/HEADLESS-RELAY-PLAN.md`, "Connection faults".

## Limits

- There is no tool that runs Python sent from the hosted side. A caller picks a
  bundled script, or a script name from your opt-in folder.
- Inputs must resolve inside the work folder or `UEFN_BLENDER_ROOTS`. The root
  is checked before the file is looked up, and again after symlinks resolve, so
  a caller cannot learn which outside paths exist.
- Results name paths relative to the work folder (`jobs/<call id>/out`). This
  machine's folders are replaced in logs and reports before they are sent.
- Each job is one `blender -b --factory-startup --disable-autoexec` process with
  its own profile and temp folder, and a deadline (`timeout_s`, default 600).
- One job at a time per connector. A job is never replayed.
- The result lists output files with size and SHA-256, the report JSON when
  the script writes one, and the end of the log. The files stay on this machine.
  A clean exit is not an import or validation result in an editor.

The connector loop is shared with the headless Unreal relay: see
[UNREAL-HEADLESS-RELAY.md](UNREAL-HEADLESS-RELAY.md).

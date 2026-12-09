# Headless Unreal relay and package header check

Two things for moving work between stock Unreal Engine and UEFN:

- `check_package_headers`: read `.uasset` / `.umap` summaries with no editor.
- `start_unreal_headless_relay`: let a cloud agent run headless stock Unreal jobs
  on this machine through the hosted relay.

This is not the editor MCP relay. `start_editor_relay` with `engine: "unreal"`
forwards to a running editor's own MCP. The headless relay starts
`UnrealEditor-Cmd -run=pythonscript` for one job and exits.

## check_package_headers

```
check_package_headers({ files, reference?, max_versions?, require_private?, expect_root? })
```

For each file it reports the object versions, the named custom versions
(FortniteMain, UE5MainStream and the two release streams), the package name, and
whether the package is saved Private.

- `reference` is a package the destination project already loads. A file saved
  with any higher version than the reference fails with `saved_by_newer_engine`.
  Use a reference of the same kind of asset where you can.
- `max_versions` sets limits by hand, for example `{ "FortniteMain": 271 }`. It
  overrides the reference. No limit is built in: the numbers move with each
  release.
- `require_private` fails a package without `PKG_NotExternallyReferenceable`.
- `expect_root` fails a package whose name does not start with that mount root.

It reads summary bytes only. A pass is not a load, cook or validation result.
A layout newer than the ones this reader was checked against (object version
1012 to 1018) is reported as a warning.

## Headless relay

```
start_unreal_headless_relay({ project_id, org_id?, machine_id?, unreal_cmd?, uproject?, work_dir? })
unreal_headless_relay_status({})
stop_unreal_headless_relay({})
```

| Variable | Effect |
|---|---|
| `UEFN_UNREAL_CMD` | `UnrealEditor-Cmd` to run. Required. Point it at the engine version the destination loads, or at your own wrapper that takes the same arguments. |
| `UEFN_UNREAL_UPROJECT` | The source `.uproject`. Required. |
| `UEFN_UNREAL_EXTRA_ARGS` | Extra `-flags` for every run (DDC, disabled plugins). |
| `UEFN_UNREAL_WORK_DIR` | Work folder. Default `~/.uefn-mcp/unreal-headless-work`. |
| `UEFN_UNREAL_ROOTS` | Extra folders inputs may be read from, separated like `PATH`. |
| `UEFN_UNREAL_SCRIPT_DIR` | Folder of your own `.py` scripts to expose as `run_owner_script`. |
| `UEFN_UNREAL_ALLOW_SAVE_ALL=1` | Allow owner scripts that call `save_directory(..., only_if_is_dirty=False)`. |
| `UEFN_HOSTED_UNREAL_HEADLESS_RELAY=1` | Start the connector with the stdio process. Off by default. |
| `UEFN_HOSTED_UNREAL_HEADLESS_PROJECT_ID` | Project for autostart. Falls back to `UEFN_HOSTED_PROJECT_ID`. |
| `UEFN_HOSTED_UNREAL_HEADLESS_MACHINE_ID` | Machine id. Default `<hostname>:unreal-headless`. |

### Tools (toolset `UEFNMCP.UnrealHeadless`)

| Tool | Does |
|---|---|
| `unreal_info` | Engine version, tool list, owner script names. Starts no process. |
| `check_package_headers` | The check above, on files inside the allowed roots. |
| `migrate_to_staging` | Runs the editor's Migrate (`AssetTools.migrate_packages`) for the named packages into an empty folder inside the job, then checks every staged package header. |
| `run_owner_script` | Listed only when `UEFN_UNREAL_SCRIPT_DIR` has scripts. The caller names the script and the marker it prints on success. Arguments reach the script as `args` in the JSON file named by `UEFNMCP_JOB_JSON`. |

`migrate_to_staging` never writes into another project. Landing the staged files
in a UEFN project is a separate step: an owner script, or an import through the
editor relay. Do not copy `.uasset` files into a project by hand.

### How a job is judged

- A job passes only when its marker line is in that run's log. The editor can
  exit zero without running the script, and can crash on exit after the work is
  saved, so the exit code alone is not used.
- `migrate_to_staging` also needs at least one staged package and a clean header
  check.
- One Unreal process per work folder, one job at a time, never replayed.
- A script path with a space is refused (the commandlet splits it).
- Results name paths relative to the work folder.

Not checked by the connector: another Unreal process started outside it on the
same project, and free memory. Use your own wrapper as `UEFN_UNREAL_CMD` if you
need those guards.

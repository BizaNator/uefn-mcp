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
start_unreal_headless_relay({ project_id, org_id?, machine_id?, unreal_cmd?, unreal_version?, uproject?, work_dir? })
unreal_headless_relay_status({})
stop_unreal_headless_relay({})
```

| Variable | Effect |
|---|---|
| `UEFN_UNREAL_CMD` | `UnrealEditor-Cmd` to run. Required on Linux and macOS. On Windows it is optional: see below. Point it at the engine version the destination loads. Elsewhere it may be your own wrapper that takes the same arguments. |
| `UEFN_UNREAL_VERSION` | Windows: which installed engine to use, for example `5.8`. Needed when more than one is installed. |
| `UEFN_UNREAL_UPROJECT` | The source `.uproject`. Required. |
| `UEFN_UNREAL_ENGINE_ROOT` | Engine install root. Needed only when `UEFN_UNREAL_CMD` is a wrapper script, so the engine version can be read from `Build.version`. |
| `UEFN_UNREAL_ENGINE_VERSION` | Engine version to report, when it cannot be read from the install. |
| `UEFN_UNREAL_EXTRA_ARGS` | Extra `-flags` for every run, for example a shared derived data cache. |
| `UEFN_UNREAL_DISABLE_PLUGINS` | Plugins to turn off for every run, separated by commas. Becomes `-DisablePlugins=`. |
| `UEFN_UNREAL_REFERENCE_PACKAGE` | A `.uasset` the destination UEFN project loads. Used as the version reference when a call names none. |
| `UEFN_UNREAL_LOCK_FILE` | Lock file to share with other tools that start Unreal on the same project. Default: `unreal.lock` in the work folder. |
| `UEFN_UNREAL_WORK_DIR` | Work folder. Default `%USERPROFILE%\.uefn-mcp\unreal-headless-work` (`~/.uefn-mcp/unreal-headless-work` elsewhere). No spaces anywhere in the path. |
| `UEFN_UNREAL_ROOTS` | Extra folders inputs may be read from, separated like `PATH` (`;` on Windows, `:` elsewhere). |
| `UEFN_UNREAL_SCRIPT_DIR` | Folder of your own `.py` scripts to expose as `run_owner_script`. |
| `UEFN_UNREAL_ALLOW_SAVE_ALL=1` | Allow owner scripts that call `save_directory(..., only_if_is_dirty=False)`. |
| `UEFN_HOSTED_UNREAL_HEADLESS_RELAY=1` | Start the connector with the stdio process. Off by default. |
| `UEFN_HOSTED_UNREAL_HEADLESS_PROJECT_ID` | Project for autostart. Falls back to `UEFN_HOSTED_PROJECT_ID`. |
| `UEFN_HOSTED_UNREAL_HEADLESS_MACHINE_ID` | Machine id. Default `<hostname>:unreal-headless`. |

### Windows

- **Engine.** With no `UEFN_UNREAL_CMD`, the connector reads the Epic launcher's
  install list and `C:\Program Files\Epic Games\UE_<version>`. One install is
  used as found. With several, start fails with `unreal_version_required` and
  the versions it found: pass `unreal_version` or set `UEFN_UNREAL_VERSION`. It
  never guesses, because a package saved by the wrong engine is the failure
  this tool exists to stop.
- **Spaces.** The commandlet cuts `-script=` and `-abslog=` at a space. A Windows
  user folder often has one (`C:\Users\First Last`). Start then fails with
  `unreal-headless_work_dir_has_whitespace`. Set a short folder with no spaces,
  for example `C:\uefn-work`. The owner script folder has the same rule. The
  engine and the `.uproject` may have spaces.
- **Short paths.** Keep the work folder short. Migrated packages keep their
  content path under it, and Windows tools still fail past 260 characters.
- **Executable.** `UEFN_UNREAL_CMD` must be `UnrealEditor-Cmd.exe`. A `.cmd` or
  `.bat` wrapper is refused, because the connector never starts a shell. Put
  extra flags in `UEFN_UNREAL_EXTRA_ARGS` instead.

In the client's `mcpServers` entry:

```json
"env": {
  "UEFN_HOSTED_UNREAL_HEADLESS_RELAY": "1",
  "UEFN_HOSTED_PROJECT_ID": "<project id>",
  "UEFN_UNREAL_UPROJECT": "D:\\Projects\\Source\\Source.uproject",
  "UEFN_UNREAL_VERSION": "5.8",
  "UEFN_UNREAL_WORK_DIR": "C:\\uefn-work"
}
```

### Tools (toolset `UEFNMCP.UnrealHeadless`)

| Tool | Does |
|---|---|
| `unreal_info` | Engine version, tool list, owner script names. Starts no process. |
| `check_package_headers` | The check above, on files inside the allowed roots. |
| `migrate_to_staging` | Runs the editor's Migrate (`AssetTools.migrate_packages`) for the named packages into an empty folder inside the job, then checks every staged package header. |
| `run_owner_script` | Listed only when `UEFN_UNREAL_SCRIPT_DIR` has scripts. The caller names the script and the marker it prints on success. Arguments reach the script as `args` in the JSON file named by `UEFNMCP_JOB_JSON`. |

The job's staging folder is `Staging/Content` with a stub `Staging.uproject` beside it, because Unreal migrates only into a Content folder that belongs to a project. Migrate re-saves every package with the engine that runs it: for UEFN that engine must be one whose packages the destination loads. Pin it with `UEFN_UNREAL_VERSION` or `UEFN_UNREAL_CMD`, and pass a reference package so the header check proves it.

`migrate_to_staging` never writes into another project. Landing the staged files
in a UEFN project is a separate step: an owner script, or an import through the
editor relay. Do not copy `.uasset` files into a project by hand.

### How a job is judged

- A job passes only when its marker line is in that run's log. The editor can
  exit zero without running the script, exit 1 after the script finished because
  of an unrelated logged error, and crash on exit after the work is saved, so the
  exit code alone is not used. A non-zero exit after the marker is reported as a note.
- `migrate_to_staging` also needs at least one staged package and a clean header
  check.
- One Unreal process per work folder, one job at a time, never replayed.
- A script path with a space is refused (the commandlet splits it). The bundled migrate script is copied into the work folder for each run, so the client itself may be installed anywhere.
- Results name paths relative to the work folder.

Not checked by the connector: another Unreal process started outside it on the
same project, and free memory. Use your own wrapper as `UEFN_UNREAL_CMD` if you
need those guards.

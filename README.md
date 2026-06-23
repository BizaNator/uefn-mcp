# uefn-mcp

A standalone [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that parses Unreal Editor for Fortnite (UEFN) editor logs for Verse compile errors, warnings, and runtime errors. It works independently of any IDE -- any MCP-compatible client (Claude Code, Claude Desktop, Cursor, etc.) can use it to read UEFN build diagnostics directly from the editor log file.

## How It Works

UEFN writes all build output to a single log file on disk. This MCP server reads and parses that log file on demand, extracting structured error and warning information from Verse build output. It understands UEFN's build lifecycle markers (start, success, failure) and can either return results from the most recent build or actively watch the log for the next build to complete.

## Requirements

- **Node.js** v18 or later (uses ES modules and top-level `await`)
- **UEFN** installed and having been run at least once (so the log file exists)

## Installation

```bash
cd C:/GameDev/tools/uefn-mcp
npm install
```

This installs the single dependency: `@modelcontextprotocol/sdk`.

## Registration with Claude Code

Register the server so Claude Code can invoke its tools:

```bash
claude mcp add uefn-mcp -- node "C:/GameDev/tools/uefn-mcp/index.js"
```

After registration, **restart your Claude Code session** for the new MCP server to become available. You can verify it is registered by running:

```bash
claude mcp list
```

You should see `uefn-mcp` in the output.

## MCP Tools Reference

The server exposes four tools:

### `get_verse_errors`

Parse all compile errors and warnings from the most recent Verse build in the log.

**Parameters:** None

**Returns:**

```json
{
  "errors": [
    {
      "severity": "error",
      "file": "Scripts/VhsSystem/vhs_controller.verse",
      "fullPath": "C:/GameDev/P4/.../Content/Verse/Scripts/VhsSystem/vhs_controller.verse",
      "line": 55,
      "col": 43,
      "endLine": 55,
      "endCol": 60,
      "code": 3506,
      "message": "Unknown member `UW_CamcorderPower` in `VhsSystem`."
    }
  ],
  "warnings": [
    {
      "severity": "warning",
      "file": "Scripts/TagSystem/interactive_objects_controller.verse",
      "fullPath": "C:/GameDev/P4/.../Content/Verse/Scripts/TagSystem/interactive_objects_controller.verse",
      "line": 12,
      "col": 1,
      "endLine": 12,
      "endCol": 45,
      "code": 3100,
      "message": "Unused import `SomeModule`."
    }
  ],
  "buildFound": true,
  "buildStatus": "failed"
}
```

If no build is found in the scanned portion of the log:

```json
{
  "errors": [],
  "warnings": [],
  "buildFound": false
}
```

**Notes:**
- File paths under the configured `projectRoot` are shortened to relative paths in the `file` field. The full absolute path is always available in `fullPath`.
- UEFN often emits duplicate error lines with slightly different formatting. These are automatically deduplicated.

---

### `get_build_status`

Quick summary of the most recent build -- status and counts only, no error details.

**Parameters:** None

**Returns (build found):**

```json
{
  "status": "success",
  "errorCount": 0,
  "warningCount": 0
}
```

**Returns (build failed):**

```json
{
  "status": "failed",
  "errorCount": 3,
  "warningCount": 1
}
```

**Returns (no build in log):**

```json
{
  "status": "no_build_found",
  "errorCount": 0,
  "warningCount": 0
}
```

---

### `watch_build`

Tail the UEFN log file and **block** until the next Verse build completes or the timeout expires. Use this after triggering a build in UEFN to wait for results without polling.

**Parameters:**

| Parameter | Type   | Default | Description                              |
|-----------|--------|---------|------------------------------------------|
| `timeout` | number | `120`   | Timeout in seconds before giving up      |

**Returns (build completes):**

```json
{
  "status": "failed",
  "errors": [
    {
      "severity": "error",
      "file": "Games/ZombieGame/Devices/pregame_school_device.verse",
      "fullPath": "C:/GameDev/P4/.../Content/Verse/Games/ZombieGame/Devices/pregame_school_device.verse",
      "line": 102,
      "col": 9,
      "endLine": 102,
      "endCol": 30,
      "code": 3506,
      "message": "Unknown member `OnBeginPlay` in `pregame_school_device`."
    }
  ],
  "warnings": [],
  "errorCount": 1,
  "warningCount": 0
}
```

**Returns (timeout):**

```json
"Error: Timed out waiting for build after 120s"
```

**How it works internally:**
1. Records the current file size of the log at invocation time.
2. Sets up a filesystem watcher on the log file.
3. When the file changes, reads only the newly appended content.
4. Looks for the build start marker (`GatherAllVersePackages() took`), collects errors/warnings, and resolves when a build end marker is found.
5. If UEFN has the file locked, it silently retries on the next file change event.

---

### `get_runtime_errors`

Parse `LogVerse` runtime errors and warnings from the log. These are errors that occur during gameplay, not during compilation.

**Parameters:** None

**Returns:**

```json
[
  {
    "severity": "error",
    "message": "Verse-Scripts-ResourceSystem-log_resources: (Rolling Back) DUPLICATE RESOURCE NAME found: wood_plank"
  },
  {
    "severity": "warning",
    "message": "Verse-Scripts-NpcSystem-log_npc: NPC guard_01 failed to find spawn point"
  }
]
```

Runtime errors are deduplicated by message content.

## Editor Automation Tools

These tools drive the **live UEFN editor** by running validated `unreal` Python
through the in-editor relay (`run_editor_python` / `uefn_pyrelay.py`). They are
modeled on UE 5.8's official SceneTools / ActorTools / ObjectTools. Requires the
relay armed and UEFN open with a project loaded. Read-only tools are safe to call
freely; mutating tools change the open level.

| Tool | Mutating? | Description |
|------|-----------|-------------|
| `list_level_actors` | no | List actors (label/class/path) in the open level; optional substring `filter`, `limit`. |
| `get_actor_details` | no | Full details for one actor by `identifier` (label/path/name): transform + all components. |
| `list_device_classes` | no | Placeable creative device blueprint classes from `/Game/Creative/Devices`; returns the `load_path` for `place_device`. Optional `filter`, `limit`. |
| `place_device` | yes | Spawn a device/actor by `classPath` at `location`/`rotation`, optional `label`. Use a `load_path` from `list_device_classes`. |
| `set_actor_transform` | yes | Move/rotate/scale an actor by `identifier`; any of `location`/`rotation`/`scale` may be omitted. |
| `get_scene_graph` | no | UE 5.8 scene-graph summary: entity-carrying actors, prefab/level-instance actors, component histogram. |
| `delete_actor` | yes | Delete an actor by `identifier` (cleanup companion to `place_device`). |
| `list_assets` | no | Search the asset registry by `path`/`keyword`/`assetClass` (default `StaticMesh` under `/Game`); returns name, package `path`, class, `load_path` for `place_prop`. |
| `place_prop` | yes | Spawn a `StaticMesh` asset (Fortnite prop/gallery/environment mesh) as a `FortStaticMeshActor` at `location`/`rotation`/`scale`, optional `label`. Use a `path` from `list_assets`. |
| `get_actor_properties` | no | Reflection dump of an actor's editor properties (probes `get_editor_property` over `dir(actor)`); optional name `filter`. Use to discover property names. |
| `set_actor_property` | yes | Set one editor property by name via `set_editor_property`; length-3 arrays coerce to `Vector`/`Rotator`. Returns before/after. |
| `duplicate_actor` | yes | Duplicate an actor by `identifier`, optional `offset` + `label`. |
| `set_actor_folder` | yes | Move an actor into an outliner `folder` (e.g. `"Room/Props"`) for scene grouping. |
| `save_editor` | yes | Save dirty map+content packages silently (avoids the blocking "Select Content to Save" modal). **Persists the open level** — opt-in; do not use during a shared/corpus session. |

**Device placement (verified):** UEFN creative devices are
`BlueprintGeneratedClass` assets under `/Game/Creative/Devices/...`. Load with
`unreal.load_class(None, "<package>.<name>_C")` and place with
`EditorActorSubsystem.spawn_actor_from_class`. Example `load_path`:
`/Game/Creative/Devices/Button/BP_Creative_Button.BP_Creative_Button_C`.

**Static-mesh / prop placement (verified, UEFN-246):** Fortnite content lives in
the asset registry as `StaticMesh` assets. Load with
`unreal.load_object(None, "<package>")` and place with
`EditorActorSubsystem.spawn_actor_from_object(mesh, loc, rot)` → a
`FortStaticMeshActor`. Useful content roots discovered on UE 5.8:
`/Game/Creative/Sets` (galleries / prop sets — `GrayBox` floors+walls+stairs,
`PropSets/Primitives` basic shapes), `/Game/Environments` (13k+ meshes),
`/Game/Athena` (props). Example floor:
`/Game/Creative/Sets/GrayBox/Meshes/S_SetName_Floor` (512×512, top at +Z 16);
wall: `.../S_SetName_Wall_01` (512 wide × 384 tall).

## Log Format

The server parses the UEFN editor log file. Here are the key patterns it recognizes:

### Log File Location

```
%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Logs\UnrealEditorFortnite.log
```

Typically resolves to:

```
C:\Users\<username>\AppData\Local\UnrealEditorFortnite\Saved\Logs\UnrealEditorFortnite.log
```

### Build Lifecycle Markers

| Marker | Regex | Meaning |
|--------|-------|---------|
| Build start | `GatherAllVersePackages() took` | A new Verse compilation has begun |
| Build success | `VerseBuild: SUCCESS -- Build complete` | The build finished without errors |
| Build failure | `Global Verse compile ... finished: FAILED.` | The build finished with errors |

### Compile Error/Warning Format

```
VerseBuild: Error: C:/path/to/file.verse(55,43, 55,60): Script error 3506: Unknown member `Foo` in `Bar`.
VerseBuild: Warning: C:/path/to/file.verse(12,1, 12,45): Script error 3100: Unused import `Baz`.
```

Captured fields: severity, file path, start line/column, end line/column, error code, message.

### Runtime Error Format

```
LogVerse: Error: Verse-Scripts-ModuleName-log_channel: Error message here
LogVerse: Warning: Verse-Scripts-ModuleName-log_channel: Warning message here
```

## Build-Fix-Rebuild Workflow

The typical usage pattern with Claude Code:

1. **Write or modify Verse code** -- Claude Code edits `.verse` files.
2. **Trigger a build** -- The user presses `Ctrl+Shift+B` in UEFN (or uses Build > Build Verse Code).
3. **Wait for results** -- Claude Code calls `watch_build` to block until the build finishes, or calls `get_verse_errors` / `get_build_status` after the build completes.
4. **If errors are found** -- Claude Code reads the source files at the reported locations, fixes the errors, and the user rebuilds.
5. **Repeat** until `get_build_status` returns `"status": "success"`.

Example conversation flow:

```
User:   Fix the compile errors in my Verse project.
Claude: [calls get_verse_errors]
        Found 2 errors in vhs_controller.verse. Let me read that file and fix them.
        [reads file, makes edits]
        I've fixed both errors. Please rebuild in UEFN (Ctrl+Shift+B).
User:   Building now.
Claude: [calls watch_build with timeout 120]
        Build succeeded with 0 errors and 0 warnings.
```

## Configuration

Edit `src/config.js` to change settings:

```javascript
export const CONFIG = {
  // Path to the UEFN editor log file
  logPath: join(homedir(), 'AppData', 'Local', 'UnrealEditorFortnite',
                'Saved', 'Logs', 'UnrealEditorFortnite.log'),

  // Project root used to shorten file paths in error output.
  // Error paths that start with this prefix will have it stripped
  // to produce shorter relative paths in the "file" field.
  projectRoot: 'C:/GameDev/P4/bizanator_Eros_Dev_2540/UEFN/CityOfBrains/Plugins/CityOfBrains/Content/Verse/',

  // Default timeout for watch_build in milliseconds
  watchTimeout: 120_000,

  // Maximum number of lines to scan from the end of the log file.
  // UEFN log files can grow to 74K+ lines. Only the last N lines
  // are scanned to keep parsing fast.
  maxScanLines: 50_000,
};
```

| Setting | Default | Description |
|---------|---------|-------------|
| `logPath` | `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Logs\UnrealEditorFortnite.log` | Absolute path to the UEFN editor log |
| `projectRoot` | *(project-specific)* | Prefix stripped from error file paths to produce relative paths |
| `watchTimeout` | `120000` (120s) | Default timeout for `watch_build` in milliseconds |
| `maxScanLines` | `50000` | Number of lines from end of log to scan. Increase if builds are missed in very long sessions |

## Project Structure

```
uefn-mcp/
  index.js              # MCP server entry point -- registers all tools
  package.json          # Node.js package manifest (type: module)
  src/
    config.js               # Log path, project root, and tuning constants
    error-parser.js         # Regex-based line parsers and deduplication
    log-parser.js           # Log file reading, build block detection, error extraction
    build-watcher.js        # Filesystem watcher for live build tailing
    verse-workflow-client.js # Native Verse Workflow Server client (compile/push)
    editor-python-client.js  # In-editor Python relay client (run_editor_python)
    editor-tools.js          # Editor automation snippet builders (scene/actor/device tools)
```

## Troubleshooting

### "Log file not found"

The UEFN editor log does not exist at the configured path. This means either:
- UEFN has never been run on this machine.
- UEFN is installed in a non-default location. Update `logPath` in `src/config.js`.

### "No build found" / `buildFound: false`

No Verse build markers were found in the last 50,000 lines of the log. Possible causes:
- UEFN was restarted and the log was rotated (UEFN overwrites the log on each launch).
- The build happened too far back in the log. Increase `maxScanLines` in `src/config.js`.
- No Verse build has been triggered yet in the current UEFN session.

### `watch_build` times out

- Make sure UEFN is open and a build was actually triggered after calling `watch_build`.
- The watcher starts from the file position at the time of the call. If the build completed before `watch_build` was invoked, it will not detect it. Use `get_verse_errors` instead.
- Increase the `timeout` parameter if builds take longer than 120 seconds.

### Errors appear duplicated

UEFN sometimes emits the same error twice with slightly different formatting (e.g., an extra space before the colon). The server deduplicates by `file:line:col:code:message`, but if the message text differs even slightly, both will appear. This is a known UEFN editor behavior.

### File paths show full absolute paths instead of relative

The `file` field only shows a relative path when the error's file path starts with the configured `projectRoot`. If you see full paths, update `projectRoot` in `src/config.js` to match your project's Verse content directory (with trailing slash, using forward slashes).

### Server not appearing in Claude Code

After running `claude mcp add`, you must restart the Claude Code session. The MCP server list is loaded at session start.

## License

Internal tool -- not published.

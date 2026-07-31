import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getVerseErrors, getBuildStatus, getRuntimeErrors, getSessionDiagnostics } from "./src/log-parser.js";
import { watchBuild } from "./src/build-watcher.js";
import { VerseWorkflowClient } from "./src/verse-workflow-client.js";
import { runEditorPython, getEditorJobStatus } from "./src/editor-python-client.js";
import { takeScreenshot } from "./src/screenshot.js";
import {
  cuScreenshot,
  cuClick,
  cuMove,
  cuType,
  cuKey,
  cuHotkey,
  cuScroll,
  cuDrag,
} from "./src/computer-use.js";
import {
  buildListLevelActors,
  buildGetActorDetails,
  buildListDeviceClasses,
  buildPlaceDevice,
  buildSetActorTransform,
  buildGetSceneGraph,
  buildDeleteActor,
  buildCheckValidation,
} from "./src/editor-tools.js";
import {
  buildListAssets,
  buildPlaceProp,
  buildGetActorProperties,
  buildSetActorProperty,
  buildDuplicateActor,
  buildSetActorFolder,
  buildSaveEditor,
} from "./src/asset-tools.js";
import { CONFIG } from "./src/config.js";

// Shared helper for the editor-automation tools: run a Python snippet in the
// live editor and surface its JSON `result` (or the relay error) to the caller.
async function runEditorTool(code, timeoutSec = 40) {
  try {
    const out = await runEditorPython(code, { timeoutMs: timeoutSec * 1000 });
    if (!out.ok) {
      return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], isError: true };
    }
    return { content: [{ type: "text", text: JSON.stringify(out.result ?? out, null, 2) }] };
  } catch (err) {
    return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
  }
}

const server = new McpServer({
  name: "uefn-mcp",
  version: "1.0.0",
});

// Tool: get_verse_errors
server.tool(
  "get_verse_errors",
  "Parse most recent Verse build compile errors from UEFN editor log",
  {},
  async () => {
    try {
      const result = getVerseErrors();
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: "text", text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Tool: get_build_status
server.tool(
  "get_build_status",
  "Check if the last Verse build succeeded or failed",
  {},
  async () => {
    try {
      const result = getBuildStatus();
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: "text", text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Tool: watch_build
server.tool(
  "watch_build",
  "Tail the UEFN log file and block until the next Verse build completes (timeout 120s). Returns build result with all diagnostics.",
  {
    timeout: z.number().optional().describe("Timeout in seconds (default 120)"),
  },
  async ({ timeout }) => {
    try {
      const timeoutMs = (timeout || 120) * 1000;
      const result = await watchBuild(timeoutMs);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: "text", text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Tool: get_runtime_errors
server.tool(
  "get_runtime_errors",
  "Parse LogVerse runtime errors from the newest UEFN editor log AND the Fortnite client log (server Verse output relays to one or the other), deduped with source attribution.",
  {},
  async () => {
    try {
      const result = getRuntimeErrors();
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: "text", text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Tool: get_session_diagnostics
server.tool(
  "get_session_diagnostics",
  `Concurrent multi-source playtest triage. Reads the NEWEST file of every log source (UEFN editor incl. rotated _2.log, Fortnite client, launcher, revision control, VSCode plugin) and returns categorized findings: Verse runtime errors, hard crashes, server/beacon disconnects, and GameThread hitches — plus a likelyHang flag (bad hitches + disconnects with no Verse error = probable server hang). Use to diagnose "passed validation but the playtest won"t load".`,
  {
    tailLines: z.number().optional().describe("Lines to scan from the end of each log (default 20000)"),
    perCategory: z.number().optional().describe("Max matches returned per category per source (default 8)"),
  },
  async ({ tailLines, perCategory }) => {
    try {
      const result = await getSessionDiagnostics({ tailLines, perCategory });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: "text", text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Tool: compile_project (NATIVE build — replaces vscode-mcp pushVerseChanges)
server.tool(
  "compile_project",
  "Trigger a Verse compile in the RUNNING UEFN editor via its Verse Workflow Server (TCP 127.0.0.1:1962) and wait for the result. Native — needs no VS Code and no third-party vscode-mcp. Returns error/warning counts, the build log, and collected log messages. Requires UEFN to be open with the project loaded.",
  {
    timeout: z.number().optional().describe("Build timeout in seconds (default 180)"),
  },
  async ({ timeout }) => {
    const client = new VerseWorkflowClient(CONFIG.verseWorkflow);
    try {
      await client.connect();
      const result = await client.compileProject({ timeoutMs: (timeout || 180) * 1000 });
      const numErrors = result.numErrors || 0;
      const out = {
        ok: numErrors === 0,
        numErrors,
        numWarnings: result.numWarnings || 0,
        message: result.message,
        buildState: client.buildState,
        logs: client.logs,
      };
      return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    } finally {
      client.close();
    }
  }
);

// Tool: push_verse_changes (NATIVE \"Push Verse Changes\" hot-reload)
server.tool(
  "push_verse_changes",
  "Push Verse changes into the running UEFN session (the \"Push Verse Changes\" hot-reload) via the editor Verse Workflow Server — natively, no vscode-mcp. Requires UEFN open with the project loaded.",
  {
    verseOnly: z.boolean().optional().describe("Push only Verse changes (default true)"),
  },
  async ({ verseOnly }) => {
    const client = new VerseWorkflowClient(CONFIG.verseWorkflow);
    try {
      await client.connect();
      const result = await client.pushChanges(verseOnly !== false);
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, result, logs: client.logs }, null, 2) }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    } finally {
      client.close();
    }
  }
);

// Tool: run_editor_python (NATIVE editor automation via the in-editor relay)
server.tool(
  "run_editor_python",
  "Run Python INSIDE the live UEFN editor (full `unreal` API, executed on the game thread) via the file-drop relay. UEFN does not expose UE Python Remote Execution, so this bridges through a watched folder. Requires the relay armed (uefn_pyrelay.py in the editor Python console) and UEFN open. Set `RESULT = <value>` in your code to return a JSON value. Returns {ok, stdout, result, error}. Use for editor automation: inspect/place/configure devices, scene graph, project state.",
  {
    code: z.string().describe("Python source to run in the editor (unreal module available)"),
    timeout: z.number().optional().describe("Timeout in seconds (default 30)"),
    async: z.boolean().optional().describe("If true, return immediately after the job is queued (default false)"),
  },
  async ({ code, timeout, async }) => {
    try {
      const out = await runEditorPython(code, { timeoutMs: (timeout || 30) * 1000, async });
      return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], isError: !out.ok };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

// Tool: get_editor_job_status
server.tool(
  "get_editor_job_status",
  "Check the status of an asynchronous editor Python job by its job_id. Returns status (queued, running, succeeded, failed) and the result if finished.",
  {
    jobId: z.string().describe("The UUID job_id returned by an async run_editor_python call"),
  },
  async ({ jobId }) => {
    try {
      const result = await getEditorJobStatus(jobId);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: "text", text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// ===========================================================================
// Editor automation toolset (run_editor_python wrappers)
// Modeled on UE 5.8 SceneTools / ActorTools / ObjectTools. Each tool runs a
// validated `unreal` Python snippet inside the live UEFN editor via the relay.
// Requires the relay armed (uefn_pyrelay.py) and UEFN open with a project loaded.
// ===========================================================================

// Tool: list_level_actors (read-only)
server.tool(
  "list_level_actors",
  "List actors in the currently open UEFN level (labels, classes, paths). Read-only. Optionally filter by a case-insensitive substring matched against label or class. Use to inventory the scene before inspecting or modifying it.",
  {
    filter: z.string().optional().describe("Case-insensitive substring to match against actor label or class name"),
    limit: z.number().optional().describe("Max actors to return (default 500)"),
  },
  async ({ filter, limit }) => runEditorTool(buildListLevelActors({ filter, limit }))
);

// Tool: get_actor_details (read-only)
server.tool(
  "get_actor_details",
  "Get full details for one actor in the open UEFN level by label, full path, or internal name: transform (location/rotation/scale), class, and all components. Read-only. Resolves by label first, then path/name.",
  {
    identifier: z.string().describe("Actor label, full object path, or internal name"),
  },
  async ({ identifier }) => runEditorTool(buildGetActorDetails({ identifier }))
);

// Tool: list_device_classes (read-only)
server.tool(
  "list_device_classes",
  "List placeable UEFN creative device blueprint classes discovered from the asset registry under /Game/Creative/Devices. Read-only. Returns each device name, package, and the load_path to pass to place_device. Optionally filter by a case-insensitive substring.",
  {
    filter: z.string().optional().describe("Case-insensitive substring to match against device name or package"),
    limit: z.number().optional().describe("Max devices to return (default 300)"),
  },
  async ({ filter, limit }) => runEditorTool(buildListDeviceClasses({ filter, limit }), 90)
);

// Tool: place_device (MUTATING)
server.tool(
  "place_device",
  "Spawn a creative device or actor by class path into the open UEFN level at a location/rotation, returning the new actor (label/path/transform). MUTATING — modifies the level. Use a load_path from list_device_classes (object class path like \"/Game/.../Foo.Foo_C\"); a plain package path is also accepted and \"_C\" is appended. Remove placements with delete_actor.",
  {
    classPath: z.string().describe("Device/actor class path. Object path (\".../Foo.Foo_C\") or package path (\".../Foo\")."),
    location: z.array(z.number()).length(3).optional().describe("World location [x, y, z] (default [0,0,0])"),
    rotation: z.array(z.number()).length(3).optional().describe("Rotation [pitch, yaw, roll] in degrees (default [0,0,0])"),
    label: z.string().optional().describe("Optional actor label to assign to the spawned actor"),
  },
  async ({ classPath, location, rotation, label }) =>
    runEditorTool(buildPlaceDevice({ classPath, location, rotation, label }), 60)
);

// Tool: set_actor_transform (MUTATING)
server.tool(
  "set_actor_transform",
  "Move, rotate, and/or scale an actor in the open UEFN level by label/path/name. MUTATING. Any of location/rotation/scale may be omitted to leave that component unchanged. Returns the updated actor details.",
  {
    identifier: z.string().describe("Actor label, full object path, or internal name"),
    location: z.array(z.number()).length(3).optional().describe("New world location [x, y, z]"),
    rotation: z.array(z.number()).length(3).optional().describe("New rotation [pitch, yaw, roll] in degrees"),
    scale: z.array(z.number()).length(3).optional().describe("New 3D scale [x, y, z]"),
  },
  async ({ identifier, location, rotation, scale }) =>
    runEditorTool(buildSetActorTransform({ identifier, location, rotation, scale }))
);

// Tool: get_scene_graph (read-only)
server.tool(
  "get_scene_graph",
  "Summarize the open UEFN level as a UE 5.8 scene graph: actors carrying Entity components, prefab/level-instance actors, and a component-class histogram. Read-only. Empty entity/prefab sections mean the level is not using the new entity/prefab authoring.",
  {
    limit: z.number().optional().describe("Max entries per section (default 200)"),
  },
  async ({ limit }) => runEditorTool(buildGetSceneGraph({ limit }))
);

// Tool: delete_actor (MUTATING)
server.tool(
  "delete_actor",
  "Delete an actor from the open UEFN level by label/path/name. MUTATING. Companion to place_device for cleaning up spawned actors. Returns whether the deletion succeeded.",
  {
    identifier: z.string().describe("Actor label, full object path, or internal name"),
  },
  async ({ identifier }) => runEditorTool(buildDeleteActor({ identifier }))
);

// Tool: check_validation (read-only)
server.tool(
  "check_validation",
  "Run UEFN data validation over the open level\"s actors and report pass/fail + per-actor messages WITHOUT a GUI build/Play. Read-only. Uses FortEditorValidatorSubsystem.is_object_valid (same validators the GUI runs, incl. asset-reference restrictions) with no message-log side effects. Returns {passed, valid_count, invalid_count, invalid:[{label,class,errors,warnings}]}. The build loop should call this to self-check: passed==true / invalid_count==0 means the level is clean. The usual failure is a FortStaticMeshActor referencing a disallowed raw mesh — re-place that content as a CP_*_C prop via place_prop.",
  {
    filter: z.string().optional().describe("Case-insensitive substring to limit which actors are validated (matched on label or class)"),
    includeValid: z.boolean().optional().describe("Also list the actors that passed (default false; only invalid actors are detailed)"),
    limit: z.number().optional().describe("Max actors to detail per bucket (default 200)"),
  },
  async ({ filter, includeValid, limit }) =>
    runEditorTool(buildCheckValidation({ filter, includeValid, limit }), 120)
);

// ===========================================================================
// Asset / prop / property toolset (UEFN-246) — run_editor_python wrappers.
// Place Fortnite static-mesh content (galleries, prop sets, environment meshes)
// and read/write arbitrary actor properties via UE reflection. Companion to the
// device toolset above. Validated against live HYDRA editor (UE 5.8) 2026-06-22.
// ===========================================================================

// Tool: list_assets (read-only)
server.tool(
  "list_assets",
  "Search the UEFN asset registry for placeable creative-prop blueprints by path, keyword, and class. Read-only. Defaults to BlueprintGeneratedClass under /Game/Creative/Sets — these are the VALID props place_prop spawns (CP_*_C, themed-set BPs). Returns name, package path, class, and a place-ready load_path (the CP_*_C class path). Useful prop roots: /Game/Creative/Sets/PropSets/Primitives (basic shapes: cube/cone/cylinder/pyramid/sphere), /Game/Creative/Sets/Glass | GrayBox | ArtDeco_Bank | PrincessCastle | MilitaryBase (themed sets). Pass assetClass=\"StaticMesh\" to inspect raw meshes (NOT directly placeable — they fail validation), or another class (\"Material\", \"SkeletalMesh\") to widen.",
  {
    path: z.string().optional().describe("Asset registry package path to search under (default \"/Game/Creative/Sets\")"),
    keyword: z.string().optional().describe("Case-insensitive substring matched against asset name or path"),
    assetClass: z.string().optional().describe("Asset class to filter by (default \"BlueprintGeneratedClass\" = placeable props; e.g. \"StaticMesh\", \"Material\", \"SkeletalMesh\"). Empty string = any class."),
    limit: z.number().optional().describe("Max assets to return (default 50)"),
  },
  async ({ path, keyword, assetClass, limit }) =>
    runEditorTool(buildListAssets({ path, keyword, assetClass, limit }), 90)
);

// Tool: place_prop (MUTATING)
server.tool(
  "place_prop",
  "Spawn a VALID creative prop (a CP_*_C blueprint class) into the open UEFN level at a location/rotation/scale, returning the new actor. MUTATING. Use a load_path from list_assets (a prop blueprint class path like \"/Game/Creative/Sets/.../CP_Foo.CP_Foo_C\"; a plain package path \".../CP_Foo\" is also accepted and \".<obj>_C\" is appended). Spawned via spawn_actor_from_class so the placement passes UEFN validation. NOTE: a raw StaticMesh path is REFUSED — placing a bare mesh creates a FortStaticMeshActor that fails validation (disallowed direct mesh reference); pick the CP_*_C prop that wraps the mesh instead. Remove placements with delete_actor; verify with check_validation.",
  {
    assetPath: z.string().describe("Creative-prop blueprint class path (object \".../CP_Foo.CP_Foo_C\" or package \".../CP_Foo\")"),
    location: z.array(z.number()).length(3).optional().describe("World location [x, y, z] (default [0,0,0])"),
    rotation: z.array(z.number()).length(3).optional().describe("Rotation [pitch, yaw, roll] in degrees (default [0,0,0])"),
    scale: z.array(z.number()).length(3).optional().describe("3D scale [x, y, z] (default unchanged)"),
    label: z.string().optional().describe("Optional actor label to assign"),
  },
  async ({ assetPath, location, rotation, scale, label }) =>
    runEditorTool(buildPlaceProp({ assetPath, location, rotation, scale, label }), 60)
);

// Tool: get_actor_properties (read-only)
server.tool(
  "get_actor_properties",
  "Reflection-based dump of an actor\"s editor properties (by label/path/name). Read-only. Probes every property exposed via get_editor_property and returns those that serialize cleanly (scalars, vectors, names, object refs). Use to discover settable property names for set_actor_property. Optionally filter property names by substring.",
  {
    identifier: z.string().describe("Actor label, full object path, or internal name"),
    filter: z.string().optional().describe("Case-insensitive substring to filter property names"),
  },
  async ({ identifier, filter }) => runEditorTool(buildGetActorProperties({ identifier, filter }))
);

// Tool: set_actor_property (MUTATING)
server.tool(
  "set_actor_property",
  "Set one editor property on an actor via UE reflection (by label/path/name). MUTATING. Generalizes set_actor_transform to any property exposed via get/set_editor_property. Arrays of length 3 are coerced to Vector/Rotator to match the property type. Returns before/after value.",
  {
    identifier: z.string().describe("Actor label, full object path, or internal name"),
    property: z.string().describe("Property name to set"),
    value: z.any().describe("Value to set (JSON primitive or [x,y,z] array for Vector/Rotator)"),
  },
  async ({ identifier, property, value }) =>
    runEditorTool(buildSetActorProperty({ identifier, property, value }))
);

// Tool: duplicate_actor (MUTATING)
server.tool(
  "duplicate_actor",
  "Copy an existing actor in the open UEFN level, optionally offset and relabeled. MUTATING. Useful for laying out repeated elements. Returns the new actor details.",
  {
    identifier: z.string().describe("Source actor label, full object path, or internal name"),
    offset: z.array(z.number()).length(3).optional().describe("Offset [x, y, z] from original location (default [0,0,0])"),
    label: z.string().optional().describe("Optional actor label for the duplicate"),
  },
  async ({ identifier, offset, label }) =>
    runEditorTool(buildDuplicateActor({ identifier, offset, label }))
);

// Tool: set_actor_folder (MUTATING)
server.tool(
  "set_actor_folder",
  "Place an actor under an outliner folder for grouping (by label/path/name). MUTATING. Folder paths use \"/\" separators (e.g. \"ButtonRoom/Props\").",
  {
    identifier: z.string().describe("Actor label, full object path, or internal name"),
    folder: z.string().describe("Outliner folder path"),
  },
  async ({ identifier, folder }) =>
    runEditorTool(buildSetActorFolder({ identifier, folder }))
);

// Tool: save_editor (MUTATING)
server.tool(
  "save_editor",
  "Persist dirty map and content packages programmatically. Placements/edits dirty packages; if left dirty, a later save might pop a MODAL that freezes the relay. This saves silently with no dialog. OPT-IN ONLY — saves the open LEVEL. Returns success flag.",
  {
    saveMapPackages: z.boolean().optional().describe("Save dirty map packages (default true)"),
    saveContentPackages: z.boolean().optional().describe("Save dirty content packages (default true)"),
  },
  async ({ saveMapPackages, saveContentPackages }) =>
    runEditorTool(buildSaveEditor({ saveMapPackages, saveContentPackages }))
);

// Tool: take_screenshot
server.tool(
  "take_screenshot",
  "Capture a PNG screenshot of the UEFN editor VIEWPORT and return it as a base64 string. Note: only shows the 3D viewport, not the full editor UI (use cu_screenshot for that).",
  {
    width: z.number().optional().describe("Image width (default 1280)"),
    height: z.number().optional().describe("Image height (default 720)"),
  },
  async ({ width, height }) => {
    try {
      const base64 = await takeScreenshot({ width, height });
      return {
        content: [{ type: "image", data: base64, mimeType: "image/png" }],
      };
    } catch (err) {
      return {
        content: [{ type: "text", text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Computer-Use (CU) tools — drive the FULL editor desktop via the CU bridge.
// Requires uefn_cu_bridge.py running in the interactive desktop session.

server.tool(
  "cu_screenshot",
  "Capture a PNG of the FULL UEFN desktop (or a region) and return it as a base64 string. Use this to see the editor chrome: Details panel, Content Browser, menus, toolbars, and modal dialogs that the viewport-only take_screenshot cannot show.",
  {
    region: z.array(z.number()).length(4).optional().describe("Optional [left, top, width, height] region to capture"),
  },
  async ({ region }) => {
    try {
      const base64 = await cuScreenshot(region);
      return {
        content: [{ type: "image", data: base64, mimeType: "image/png" }],
      };
    } catch (err) {
      return {
        content: [{ type: "text", text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "cu_click",
  "Click at [x, y] coordinates on the editor desktop. Coordinates are global to the desktop (find them via cu_screenshot).",
  {
    x: z.number().describe("X coordinate"),
    y: z.number().describe("Y coordinate"),
    button: z.enum(["left", "middle", "right"]).optional().describe("Mouse button (default left)"),
    clicks: z.number().optional().describe("Number of clicks (default 1)"),
  },
  async ({ x, y, button, clicks }) => {
    try {
      await cuClick(x, y, { button, clicks });
      return { content: [{ type: "text", text: `Clicked ${button || "left"} at [${x}, ${y}]` }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

server.tool(
  "cu_move",
  "Move the mouse to [x, y] coordinates on the editor desktop.",
  {
    x: z.number().describe("X coordinate"),
    y: z.number().describe("Y coordinate"),
  },
  async ({ x, y }) => {
    try {
      await cuMove(x, y);
      return { content: [{ type: "text", text: `Moved mouse to [${x}, ${y}]` }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

server.tool(
  "cu_type",
  "Type a string of text at the current focus location on the editor desktop.",
  {
    text: z.string().describe("Text to type"),
  },
  async ({ text }) => {
    try {
      await cuType(text);
      return { content: [{ type: "text", text: `Typed: ${text}` }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

server.tool(
  "cu_key",
  "Press a single key (e.g. \"enter\", \"tab\", \"esc\", \"backspace\") at the current focus location.",
  {
    key: z.string().describe("Key name (pyautogui name)"),
  },
  async ({ key }) => {
    try {
      await cuKey(key);
      return { content: [{ type: "text", text: `Pressed key: ${key}` }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

server.tool(
  "cu_hotkey",
  "Press a combination of keys (e.g. [\"ctrl\", \"s\"], [\"alt\", \"f4\"]).",
  {
    keys: z.array(z.string()).describe("List of key names to press together"),
  },
  async ({ keys }) => {
    try {
      await cuHotkey(keys);
      return { content: [{ type: "text", text: `Pressed hotkey: ${keys.join("+")}` }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

server.tool(
  "cu_scroll",
  "Scroll the mouse wheel up or down at the current location.",
  {
    clicks: z.number().describe("Positive for up, negative for down"),
  },
  async ({ clicks }) => {
    try {
      await cuScroll(clicks);
      return { content: [{ type: "text", text: `Scrolled ${clicks} clicks` }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

server.tool(
  "cu_drag",
  "Drag the mouse from the current location to [x, y] coordinates.",
  {
    x: z.number().describe("Destination X coordinate"),
    y: z.number().describe("Destination Y coordinate"),
    button: z.enum(["left", "middle", "right"]).optional().describe("Mouse button (default left)"),
  },
  async ({ x, y, button }) => {
    try {
      await cuDrag(x, y, { button });
      return { content: [{ type: "text", text: `Dragged to [${x}, ${y}]` }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("uefn-mcp server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});

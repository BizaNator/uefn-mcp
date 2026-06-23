import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { getVerseErrors, getBuildStatus, getRuntimeErrors, getSessionDiagnostics } from './src/log-parser.js';
import { watchBuild } from './src/build-watcher.js';
import { VerseWorkflowClient } from './src/verse-workflow-client.js';
import { runEditorPython } from './src/editor-python-client.js';
import { takeScreenshot } from './src/screenshot.js';
import {
  buildListLevelActors,
  buildGetActorDetails,
  buildListDeviceClasses,
  buildPlaceDevice,
  buildSetActorTransform,
  buildGetSceneGraph,
  buildDeleteActor,
} from './src/editor-tools.js';
import { CONFIG } from './src/config.js';

// Shared helper for the editor-automation tools: run a Python snippet in the
// live editor and surface its JSON `result` (or the relay error) to the caller.
async function runEditorTool(code, timeoutSec = 40) {
  try {
    const out = await runEditorPython(code, { timeoutMs: timeoutSec * 1000 });
    if (!out.ok) {
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError: true };
    }
    return { content: [{ type: 'text', text: JSON.stringify(out.result ?? out, null, 2) }] };
  } catch (err) {
    return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
  }
}

const server = new McpServer({
  name: 'uefn-mcp',
  version: '1.0.0',
});

// Tool: get_verse_errors
server.tool(
  'get_verse_errors',
  'Parse most recent Verse build compile errors from UEFN editor log',
  {},
  async () => {
    try {
      const result = getVerseErrors();
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Tool: get_build_status
server.tool(
  'get_build_status',
  'Check if the last Verse build succeeded or failed',
  {},
  async () => {
    try {
      const result = getBuildStatus();
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Tool: watch_build
server.tool(
  'watch_build',
  'Tail the UEFN log file and block until the next Verse build completes (timeout 120s). Returns build result with all diagnostics.',
  {
    timeout: z.number().optional().describe('Timeout in seconds (default 120)'),
  },
  async ({ timeout }) => {
    try {
      const timeoutMs = (timeout || 120) * 1000;
      const result = await watchBuild(timeoutMs);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Tool: get_runtime_errors
server.tool(
  'get_runtime_errors',
  'Parse LogVerse runtime errors from the newest UEFN editor log AND the Fortnite client log (server Verse output relays to one or the other), deduped with source attribution.',
  {},
  async () => {
    try {
      const result = getRuntimeErrors();
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Tool: get_session_diagnostics
server.tool(
  'get_session_diagnostics',
  'Concurrent multi-source playtest triage. Reads the NEWEST file of every log source (UEFN editor incl. rotated _2.log, Fortnite client, launcher, revision control, VSCode plugin) and returns categorized findings: Verse runtime errors, hard crashes, server/beacon disconnects, and GameThread hitches — plus a likelyHang flag (bad hitches + disconnects with no Verse error = probable server hang). Use to diagnose "passed validation but the playtest won\'t load".',
  {
    tailLines: z.number().optional().describe('Lines to scan from the end of each log (default 20000)'),
    perCategory: z.number().optional().describe('Max matches returned per category per source (default 8)'),
  },
  async ({ tailLines, perCategory }) => {
    try {
      const result = await getSessionDiagnostics({ tailLines, perCategory });
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  }
);

// Tool: compile_project (NATIVE build — replaces vscode-mcp pushVerseChanges)
server.tool(
  'compile_project',
  'Trigger a Verse compile in the RUNNING UEFN editor via its Verse Workflow Server (TCP 127.0.0.1:1962) and wait for the result. Native — needs no VS Code and no third-party vscode-mcp. Returns error/warning counts, the build log, and collected log messages. Requires UEFN to be open with the project loaded.',
  {
    timeout: z.number().optional().describe('Build timeout in seconds (default 180)'),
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
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
    } catch (err) {
      return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
    } finally {
      client.close();
    }
  }
);

// Tool: push_verse_changes (NATIVE "Push Verse Changes" hot-reload)
server.tool(
  'push_verse_changes',
  'Push Verse changes into the running UEFN session (the "Push Verse Changes" hot-reload) via the editor Verse Workflow Server — natively, no vscode-mcp. Requires UEFN open with the project loaded.',
  {
    verseOnly: z.boolean().optional().describe('Push only Verse changes (default true)'),
  },
  async ({ verseOnly }) => {
    const client = new VerseWorkflowClient(CONFIG.verseWorkflow);
    try {
      await client.connect();
      const result = await client.pushChanges(verseOnly !== false);
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, result, logs: client.logs }, null, 2) }] };
    } catch (err) {
      return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
    } finally {
      client.close();
    }
  }
);

// Tool: run_editor_python (NATIVE editor automation via the in-editor relay)
server.tool(
  'run_editor_python',
  'Run Python INSIDE the live UEFN editor (full `unreal` API, executed on the game thread) via the file-drop relay. UEFN does not expose UE Python Remote Execution, so this bridges through a watched folder. Requires the relay armed (uefn_pyrelay.py in the editor Python console) and UEFN open. Set `RESULT = <value>` in your code to return a JSON value. Returns {ok, stdout, result, error}. Use for editor automation: inspect/place/configure devices, scene graph, project state.',
  {
    code: z.string().describe('Python source to run in the editor (unreal module available)'),
    timeout: z.number().optional().describe('Timeout in seconds (default 30)'),
  },
  async ({ code, timeout }) => {
    try {
      const out = await runEditorPython(code, { timeoutMs: (timeout || 30) * 1000 });
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError: !out.ok };
    } catch (err) {
      return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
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
  'list_level_actors',
  'List actors in the currently open UEFN level (labels, classes, paths). Read-only. Optionally filter by a case-insensitive substring matched against label or class. Use to inventory the scene before inspecting or modifying it.',
  {
    filter: z.string().optional().describe('Case-insensitive substring to match against actor label or class name'),
    limit: z.number().optional().describe('Max actors to return (default 500)'),
  },
  async ({ filter, limit }) => runEditorTool(buildListLevelActors({ filter, limit }))
);

// Tool: get_actor_details (read-only)
server.tool(
  'get_actor_details',
  "Get full details for one actor in the open UEFN level by label, full path, or internal name: transform (location/rotation/scale), class, and all components. Read-only. Resolves by label first, then path/name.",
  {
    identifier: z.string().describe('Actor label, full object path, or internal name'),
  },
  async ({ identifier }) => runEditorTool(buildGetActorDetails({ identifier }))
);

// Tool: list_device_classes (read-only)
server.tool(
  'list_device_classes',
  'List placeable UEFN creative device blueprint classes discovered from the asset registry under /Game/Creative/Devices. Read-only. Returns each device name, package, and the load_path to pass to place_device. Optionally filter by a case-insensitive substring.',
  {
    filter: z.string().optional().describe('Case-insensitive substring to match against device name or package'),
    limit: z.number().optional().describe('Max devices to return (default 300)'),
  },
  async ({ filter, limit }) => runEditorTool(buildListDeviceClasses({ filter, limit }), 90)
);

// Tool: place_device (MUTATING)
server.tool(
  'place_device',
  'Spawn a creative device or actor by class path into the open UEFN level at a location/rotation, returning the new actor (label/path/transform). MUTATING — modifies the level. Use a load_path from list_device_classes (object class path like "/Game/.../Foo.Foo_C"); a plain package path is also accepted and "_C" is appended. Remove placements with delete_actor.',
  {
    classPath: z.string().describe('Device/actor class path. Object path (".../Foo.Foo_C") or package path (".../Foo").'),
    location: z.array(z.number()).length(3).optional().describe('World location [x, y, z] (default [0,0,0])'),
    rotation: z.array(z.number()).length(3).optional().describe('Rotation [pitch, yaw, roll] in degrees (default [0,0,0])'),
    label: z.string().optional().describe('Optional actor label to assign to the spawned actor'),
  },
  async ({ classPath, location, rotation, label }) =>
    runEditorTool(buildPlaceDevice({ classPath, location, rotation, label }), 60)
);

// Tool: set_actor_transform (MUTATING)
server.tool(
  'set_actor_transform',
  'Move, rotate, and/or scale an actor in the open UEFN level by label/path/name. MUTATING. Any of location/rotation/scale may be omitted to leave that component unchanged. Returns the updated actor details.',
  {
    identifier: z.string().describe('Actor label, full object path, or internal name'),
    location: z.array(z.number()).length(3).optional().describe('New world location [x, y, z]'),
    rotation: z.array(z.number()).length(3).optional().describe('New rotation [pitch, yaw, roll] in degrees'),
    scale: z.array(z.number()).length(3).optional().describe('New 3D scale [x, y, z]'),
  },
  async ({ identifier, location, rotation, scale }) =>
    runEditorTool(buildSetActorTransform({ identifier, location, rotation, scale }))
);

// Tool: get_scene_graph (read-only)
server.tool(
  'get_scene_graph',
  'Summarize the open UEFN level as a UE 5.8 scene graph: actors carrying Entity components, prefab/level-instance actors, and a component-class histogram. Read-only. Empty entity/prefab sections mean the level is not using the new entity/prefab authoring.',
  {
    limit: z.number().optional().describe('Max entries per section (default 200)'),
  },
  async ({ limit }) => runEditorTool(buildGetSceneGraph({ limit }))
);

// Tool: delete_actor (MUTATING)
server.tool(
  'delete_actor',
  'Delete an actor from the open UEFN level by label/path/name. MUTATING. Companion to place_device for cleaning up spawned actors. Returns whether the deletion succeeded.',
  {
    identifier: z.string().describe('Actor label, full object path, or internal name'),
  },
  async ({ identifier }) => runEditorTool(buildDeleteActor({ identifier }))
);

// Tool: take_screenshot (viewport capture so an agent can SEE the level)
server.tool(
  'take_screenshot',
  'Capture the live UEFN editor viewport as a high-res PNG so you can SEE the current level/content (placed devices, layout). Requires UEFN open + the relay armed. Returns the image inline.',
  {
    width: z.number().optional().describe('Width px (default 1280)'),
    height: z.number().optional().describe('Height px (default 720)'),
    timeout: z.number().optional().describe('Seconds to wait for the render (default 20)'),
  },
  async ({ width, height, timeout }) => {
    try {
      const s = await takeScreenshot({
        width: width || 1280,
        height: height || 720,
        timeoutMs: (timeout || 20) * 1000,
      });
      return {
        content: [
          { type: 'text', text: `Viewport screenshot ${s.width}x${s.height} (${s.bytes} bytes): ${s.path}` },
          { type: 'image', data: s.base64, mimeType: 'image/png' },
        ],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
    }
  }
);

// Start the server
const transport = new StdioServerTransport();
await server.connect(transport);

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { getVerseErrors, getBuildStatus, getRuntimeErrors, getSessionDiagnostics } from './src/log-parser.js';
import { watchBuild } from './src/build-watcher.js';
import { VerseWorkflowClient } from './src/verse-workflow-client.js';
import { runEditorPython } from './src/editor-python-client.js';
import { CONFIG } from './src/config.js';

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

// Start the server
const transport = new StdioServerTransport();
await server.connect(transport);

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { getVerseErrors, getBuildStatus, getRuntimeErrors, getSessionDiagnostics } from './src/log-parser.js';
import { watchBuild } from './src/build-watcher.js';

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

// Start the server
const transport = new StdioServerTransport();
await server.connect(transport);

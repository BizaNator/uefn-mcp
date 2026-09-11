import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createUeFnMcpServer } from './src/server.js';
import { runBootUpdateCheck } from './src/client-update.js';

const server = createUeFnMcpServer();
const transport = new StdioServerTransport();
await server.connect(transport);

// VISL-458: debounced behind-check after the stdio handshake. Default is
// auto ff-pull when safe; hint an MCP client restart after a pull. Opt out
// with UEFN_MCP_AUTO_UPDATE=0. When stale and not pulled, stderr +
// client_status.update carry the site irm UpdateOnly cue. Never write to stdout.
void runBootUpdateCheck().catch((err) => {
  try { process.stderr.write(`[uefn-mcp update] check failed: ${err.message}\n`); } catch { /* ignore */ }
});

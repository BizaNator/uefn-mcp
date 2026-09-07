import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createUeFnMcpServer } from './src/server.js';
import { runBootUpdateCheck } from './src/client-update.js';

const server = createUeFnMcpServer();
const transport = new StdioServerTransport();
await server.connect(transport);

// VISL-444: debounced behind-check after the stdio handshake. Default is
// notify-only (stderr + client_status.update). UEFN_MCP_AUTO_UPDATE=1 may
// fast-forward when safe and hint an MCP client restart. Never write to stdout.
void runBootUpdateCheck().catch((err) => {
  try { process.stderr.write(`[uefn-mcp update] check failed: ${err.message}\n`); } catch { /* ignore */ }
});

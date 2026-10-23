import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createUeFnMcpServer } from './src/server.js';
import { runBootUpdateCheck } from './src/client-update.js';
import { startLanServer } from './src/lan-server.js';
import { callHostedMcp, hostedMcpKeyPresent } from './src/hosted-mcp-client.js';
import { defaultTokenStorePath, oauthTokenPresent } from './src/hosted-mcp-oauth.js';
import { startupStudioSkillSync } from './src/studio-skill-sync.js';

const server = createUeFnMcpServer();
const transport = new StdioServerTransport();
await server.connect(transport);

// LAN mode: authenticated Streamable HTTP endpoint (default 0.0.0.0:8767/mcp).
// UEFN_LAN=0 keeps it on 127.0.0.1; UEFN_MCP_HTTP=0 disables it. stderr only.
void startLanServer({ createServer: () => createUeFnMcpServer() }).catch((err) => {
  try { process.stderr.write(`[uefn-mcp lan] ${err.message}\n`); } catch { /* ignore */ }
});

// VISL-458: debounced behind-check after the stdio handshake. Default is
// auto ff-pull when safe; hint an MCP client restart after a pull. Opt out
// with UEFN_MCP_AUTO_UPDATE=0. When stale and not pulled, stderr +
// client_status.update carry the site irm UpdateOnly cue. Never write to stdout.
void runBootUpdateCheck().catch((err) => {
  try { process.stderr.write(`[uefn-mcp update] check failed: ${err.message}\n`); } catch { /* ignore */ }
});

// Studio skills: mirror this account's studio + project skills into the
// Claude Code / Codex skill folders after the handshake. Signed-in only (never
// opens a browser). UEFNMCP_STUDIO_SKILL_SYNC=0 disables. stderr only.
setTimeout(() => {
  void startupStudioSkillSync({
    signedIn: () => hostedMcpKeyPresent() || oauthTokenPresent(defaultTokenStorePath()),
    callHosted: (tool, args) => callHostedMcp(tool, args, { timeoutMs: 30_000 }),
  }).catch(() => {});
}, 4000).unref();

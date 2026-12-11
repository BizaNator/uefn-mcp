import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createUeFnMcpServer } from './src/server.js';
import { runBootUpdateCheck } from './src/client-update.js';
import { autoStartEditorRelay } from './src/editor-hosted-relay.js';
import { startMachinePresence } from './src/machine-presence.js';
import { autoStartBlenderRelay } from './src/blender-hosted-relay.js';
import { autoStartUnrealHeadlessRelay } from './src/unreal-headless-relay.js';
import { startLanServer } from './src/lan-server.js';
import { syncProjectBrief } from './src/project-brief.js';

const server = createUeFnMcpServer({ localClipInspection: true });
const transport = new StdioServerTransport();
await server.connect(transport);
// The local brief cache is refreshed independently of MCP startup.
void syncProjectBrief().catch(() => {});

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

// Hands-off presence: this PC on every Studio's Machines page, and the project-scoped
// outbound editor relay kept up (connects when a project opens, reconnects after UEFN
// restarts). When a background presence process already runs for this user, this stdio
// client leaves presence to it. Opt out: UEFN_MACHINE_PRESENCE=0.
void startMachinePresence().then(stop => {
  if (stop || process.env.UEFN_MACHINE_PRESENCE !== '0') return;
  // Presence off: keep the old one-shot editor relay start.
  return autoStartEditorRelay();
}).catch(err => {
  try { process.stderr.write(`[uefn-mcp presence] ${err.message}\n`); } catch {}
});

// Headless Blender connector: opt-in only (UEFN_HOSTED_BLENDER_RELAY=1).
void autoStartBlenderRelay().catch(err => {
  try { process.stderr.write(`[uefn-mcp blender relay] ${err.message}\n`); } catch {}
});

// Headless stock Unreal connector: opt-in only (UEFN_HOSTED_UNREAL_HEADLESS_RELAY=1).
void autoStartUnrealHeadlessRelay().catch(err => {
  try { process.stderr.write(`[uefn-mcp unreal headless relay] ${err.message}\n`); } catch {}
});

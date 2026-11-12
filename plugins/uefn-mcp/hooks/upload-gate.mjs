#!/usr/bin/env node
// Plugin hook shim: run the installed uefn-mcp upload gate (scripts/upload-gate-hook.mjs) so an
// upload sent through Epic's UEFN MCP is checked against moderation_gate in every project.
// The install is UEFN_MCP_HOME, else the folder of the plugin's index_js setting, else
// %LOCALAPPDATA%/uefn-mcp (install.ps1). No install found: nothing to judge with, so the call
// passes and one line goes to stderr.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const expand = (s) => String(s || '').replace(/%([^%]+)%/g, (m, k) => process.env[k] ?? m).replace(/^\$\{?LOCALAPPDATA\}?/, process.env.LOCALAPPDATA || '$LOCALAPPDATA');
const indexJs = expand(process.env.CLAUDE_PLUGIN_OPTION_INDEX_JS);
const homes = [
  process.env.UEFN_MCP_HOME,
  indexJs && path.dirname(indexJs),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'uefn-mcp'),
].filter(Boolean);
const home = homes.find((d) => existsSync(path.join(d, 'scripts', 'upload-gate-hook.mjs')));
if (!home) {
  process.stderr.write('[uefn-mcp upload gate] uefn-mcp install not found (set UEFN_MCP_HOME); this call was not checked.\n');
  process.exit(0);
}
const { runHook } = await import(pathToFileURL(path.join(home, 'scripts', 'upload-gate-hook.mjs')).href);
await runHook();
process.exit(0);

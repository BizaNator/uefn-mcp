#!/usr/bin/env node
// Print the one-stdio mcpServers JSON + paste-to-agent brief (Connect step).
// Forwards to scripts/print-mcp-config.mjs — do not duplicate the printer.
//
//   node skills/uefn-mcp-setup/scripts/print-connect.mjs
//   node skills/uefn-mcp-setup/scripts/print-connect.mjs --project C:/GameDev/UEFN/MyIsland

import { spawnSync } from 'child_process';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const printer = join(ROOT, 'scripts', 'print-mcp-config.mjs');
const r = spawnSync(process.execPath, [printer, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);

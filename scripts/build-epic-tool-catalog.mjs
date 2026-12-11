#!/usr/bin/env node
// Pure filesystem generator: no MCP/editor/network calls.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, basename } from 'node:path';
import { normalizeEpicCatalog, renderEpicCatalogMarkdown, publicEpicRegistryReceipt, publicEpicToolsListReceipt } from '../src/epic-tool-catalog.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const allowed = new Set(['--registry', '--top-level', '--output', '--markdown']);
const opts = {};
for (let i = 0; i < args.length; i += 2) {
  if (!allowed.has(args[i]) || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Usage: build-epic-tool-catalog.mjs [--registry file --top-level file --output file --markdown file]');
  opts[args[i]] = resolve(args[i + 1]);
}
const registry = opts['--registry'] ?? resolve(root, 'data/epic-mcp/registry.json');
const topLevel = opts['--top-level'] ?? resolve(root, 'data/epic-mcp/tools-list.json');
// Strip private project/world/dirty-package envelopes before any public output.
const publicRegistryBytes = Buffer.from(`${JSON.stringify(publicEpicRegistryReceipt(readFileSync(registry)), null, 2)}\n`);
const publicToolsBytes = Buffer.from(`${JSON.stringify(publicEpicToolsListReceipt(readFileSync(topLevel)), null, 2)}\n`);
writeFileSync(resolve(root, 'data/epic-mcp/registry.json'), publicRegistryBytes);
writeFileSync(resolve(root, 'data/epic-mcp/tools-list.json'), publicToolsBytes);
const catalog = normalizeEpicCatalog(publicRegistryBytes, publicToolsBytes, { registry: 'registry.json', topLevel: 'tools-list.json' });
writeFileSync(opts['--output'] ?? resolve(root, 'data/epic-mcp/catalog.json'), `${JSON.stringify(catalog, null, 2)}\n`);
writeFileSync(opts['--markdown'] ?? resolve(root, 'docs/EPIC-TOOL-CATALOG.md'), renderEpicCatalogMarkdown(catalog));
console.log(JSON.stringify({ toolsets: catalog.counts.toolsets, tools: catalog.counts.tools, access_modes: catalog.counts.access_modes }));

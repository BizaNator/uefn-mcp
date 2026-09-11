#!/usr/bin/env node
// Print the files an agent must touch to add a CLIENT MCP tool.
//   node skills/uefn-extend-tools/scripts/new-tool-checklist.mjs
//   node skills/uefn-extend-tools/scripts/new-tool-checklist.mjs --check query_digest_sql

import { readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const argv = process.argv.slice(2);
const checkIdx = argv.indexOf('--check');
const tool = checkIdx >= 0 ? argv[checkIdx + 1] : '';

const files = [
  'src/<tool-file>.js          — implementation',
  'src/server.js               — server.tool(...) registration',
  'src/toolsets.js             — CORE_TOOLS or a named group (VISL-450)',
  'scripts/smoke.js            — EXPECTED_TOOLS entry',
  'test/<tool>.test.js         — unit test when logic is non-trivial',
  'README.md                   — MCP tools table (CLIENT vs SERVER)',
  'skills/                     — only if a procedure is needed; no hosted skills',
  'index.js                    — leave StdioServerTransport unless a ticket adds HTTP',
];

process.stdout.write('Add a CLIENT tool — touch:\n');
for (const line of files) process.stdout.write(`  ${line}\n`);
process.stdout.write(
  '\nDo not implement Vectorize, metering, or an HTTP/SSE listen path here.\n'
  + 'Hosted behavior = search_hosted_kb / call_hosted_mcp after OAuth.\n',
);

if (!tool) process.exit(0);

const server = readFileSync(join(ROOT, 'src', 'server.js'), 'utf8');
const smoke = readFileSync(join(ROOT, 'scripts', 'smoke.js'), 'utf8');
const toolsets = readFileSync(join(ROOT, 'src', 'toolsets.js'), 'utf8');
const inServer = new RegExp(`server\\.tool\\(\\s*'${tool}'`).test(server);
const inSmoke = new RegExp(`'${tool}'`).test(smoke);
const inToolsets = new RegExp(`'${tool}'`).test(toolsets);
if (!inServer) {
  console.error(`MISSING: server.tool('${tool}') in src/server.js`);
  process.exit(1);
}
if (!inSmoke) {
  console.error(`MISSING: '${tool}' in scripts/smoke.js EXPECTED_TOOLS`);
  process.exit(1);
}
if (!inToolsets) {
  console.error(`MISSING: '${tool}' in src/toolsets.js (CORE_TOOLS or a named group)`);
  process.exit(1);
}
process.stdout.write(`OK: ${tool} is registered, classified, and listed in smoke.\n`);

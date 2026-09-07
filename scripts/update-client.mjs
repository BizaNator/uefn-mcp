#!/usr/bin/env node
// VISL-444 -- update this uefn-mcp checkout to origin/main.
//
//   npm run update
//   node scripts/update-client.mjs
//   node scripts/update-client.mjs --dry-run
//   node scripts/update-client.mjs --json --dir <checkout>
//
// Prefer git fetch + ff-only. Do not run `gh repo sync .` (invalid dest).
// Does not arm a UEFN project. Does not create scheduled tasks.

import { runUpdateCli } from '../src/client-update.js';

const { args, payload } = runUpdateCli(process.argv.slice(2));

if (args.json) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
} else {
  const lines = [
    payload.dryRun ? 'uefn-mcp update (dry run)' : 'uefn-mcp update',
    `HEAD: ${payload.oldSha || '?'} -> ${payload.newSha || '?'}`,
    payload.note,
    payload.restartHint,
    payload.error && payload.ok === false ? `ERROR: ${payload.error}` : '',
    payload.inspect?.stale ? 'Checkout is behind origin/main.' : '',
    'Do not use: gh repo sync .   (needs owner/repo; this repo is not a fork)',
    'Prefer:     git fetch origin && git merge --ff-only origin/main',
  ].filter(Boolean);
  process.stdout.write(`${lines.join('\n')}\n`);
}

if (!payload.ok) process.exit(1);

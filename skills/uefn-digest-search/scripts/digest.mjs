#!/usr/bin/env node
// Thin wrapper around client/local_digest_db.py — same DB the MCP tools use.
// Usage (from repo root or any cwd):
//   node skills/uefn-digest-search/scripts/digest.mjs search button_device
//   node skills/uefn-digest-search/scripts/digest.mjs sql "SELECT name FROM members LIMIT 5"

import { spawnSync } from 'child_process';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const PY = join(ROOT, 'client', 'local_digest_db.py');
const exe = process.env.UEFN_DIGEST_PYTHON
  || process.env.UEFN_CU_PYTHON
  || (process.platform === 'win32' ? 'python' : 'python3');

const args = process.argv.slice(2);
if (args.length === 0 || args[0] === '-h' || args[0] === '--help') {
  process.stdout.write(
    'digest.mjs <search|get|members|modules|validate|devices|index|discover|sql> [args…]\n'
    + 'Forwards to client/local_digest_db.py. Read-only sql is SELECT/WITH only.\n'
    + 'No embeddings in this DB — use search_hosted_kb for semantic search.\n',
  );
  process.exit(args.length === 0 ? 2 : 0);
}

const r = spawnSync(exe, [PY, ...args], { stdio: 'inherit', windowsHide: true });
if (r.error) {
  console.error(`Cannot run ${exe}: ${r.error.message}. Set UEFN_DIGEST_PYTHON.`);
  process.exit(1);
}
process.exit(r.status ?? 1);

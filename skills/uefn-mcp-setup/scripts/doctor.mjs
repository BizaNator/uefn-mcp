#!/usr/bin/env node
// Remind / run the supported health check. On Windows this execs client/doctor.ps1.
// Elsewhere it prints the command (doctor is a Windows UEFN-box script).
//
//   node skills/uefn-mcp-setup/scripts/doctor.mjs -- -ProjectPath C:/GameDev/UEFN/MyIsland

import { spawnSync } from 'child_process';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const extra = process.argv.slice(2);
const dash = extra[0] === '--' ? extra.slice(1) : extra;

if (process.platform !== 'win32') {
  process.stdout.write(
    'doctor.ps1 is the Windows UEFN-box check. On this OS run tests instead:\n'
    + '  npm run smoke:offline\n'
    + '  npm run test:unit\n'
    + 'On the editor box:\n'
    + `  npm run doctor -- ${dash.join(' ')}\n`,
  );
  process.exit(0);
}

const ps1 = join(ROOT, 'client', 'doctor.ps1');
const r = spawnSync(
  'powershell',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, ...dash],
  { stdio: 'inherit' },
);
process.exit(r.status ?? 1);

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const directory = join(process.env.LOCALAPPDATA, 'uefn-mcp', 'machine-privacy-tray');
mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, `tray-${process.pid}.json`), JSON.stringify({
  scope: 'disposable-fixture', status: 'ok',
  privacy: { remote_commands: true, stills: true, paused_until: null },
}));
// The parent owns this inert process. There are no hosted calls.
process.stdin.resume();
process.stdin.once('end', () => process.exit());

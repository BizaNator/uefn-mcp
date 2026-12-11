import { readFileSync } from 'node:fs';

// The release job verifies that its tag and lockfile describe this version.
export const CLIENT_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

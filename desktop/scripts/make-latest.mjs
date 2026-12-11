#!/usr/bin/env node
// Write the updater feed (latest.json) for a signed Windows build.
//   node desktop/scripts/make-latest.mjs <bundle dir> <out dir>
// The feed and the installer are served from https://uefnmcp.com/download/desktop/.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DOWNLOAD_BASE = 'https://uefnmcp.com/download/desktop/';

export function latestJson({ version, installer, signature, notes, now = new Date() }) {
  if (!/^\d+\.\d+\.\d+(?:-(?:alpha|beta)\.\d+)?$/.test(version)) throw new Error('version must be x.y.z, x.y.z-alpha.N or x.y.z-beta.N');
  if (!/^[A-Za-z0-9._-]+-setup\.exe$/.test(installer)) throw new Error('unexpected installer name');
  if (!signature.trim()) throw new Error('the installer is not signed');
  return {
    version,
    ...(notes ? { notes } : {}),
    pub_date: now.toISOString(),
    platforms: { 'windows-x86_64': { signature: signature.trim(), url: DOWNLOAD_BASE + encodeURIComponent(installer) } },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [bundle, out] = process.argv.slice(2);
  const nsis = join(bundle, 'nsis');
  const installer = readdirSync(nsis).find(name => name.endsWith('-setup.exe'));
  if (!installer) throw new Error('no installer in ' + nsis);
  // A channel build overrides the version at build time; the feed has to carry the same one.
  const version = process.env.DESKTOP_VERSION || JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).version;
  const feed = latestJson({ version, installer, signature: readFileSync(join(nsis, installer + '.sig'), 'utf8'),
    notes: process.env.UEFNMCP_RELEASE_NOTES });
  mkdirSync(out, { recursive: true });
  copyFileSync(join(nsis, installer), join(out, installer));
  copyFileSync(join(nsis, installer + '.sig'), join(out, installer + '.sig'));
  // A stable name for the download page; the versioned name is what the feed points at.
  copyFileSync(join(nsis, installer), join(out, 'UEFNMCP-setup.exe'));
  writeFileSync(join(out, 'latest.json'), JSON.stringify(feed, null, 2) + '\n');
  console.log(`latest.json for ${version}: ${installer}`);
}

#!/usr/bin/env node
// Fill desktop/src-tauri/resources/ for a build:
//   client/  the tracked client files (no tests, CI, or this desktop project) plus production node_modules
//   node/    node.exe, a pinned version checked against a pinned SHA-256
// Run from anywhere: node desktop/scripts/stage-client.mjs [--skip-node]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NODE_VERSION = '22.24.0';
export const NODE_EXE_SHA256 = {
  x64: 'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825',
  arm64: '9f698fb1ce34f5441dda74f36bc1cc3a8ccc0b602117db17fc6c96544d6ed0ac',
};
const EXCLUDE = /^(test\/|\.github\/|desktop\/|client\/relay-v2\/)/;

/** The tracked files a shipped client needs. */
export function clientFiles(tracked) {
  return tracked.filter(file => file && !EXCLUDE.test(file));
}

export function verifyNode(bytes, arch) {
  const expected = NODE_EXE_SHA256[arch];
  if (!expected) throw new Error(`No pinned Node runtime for ${arch}`);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) throw new Error(`node.exe SHA-256 mismatch: got ${actual}`);
  return true;
}

async function main() {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const resources = join(repo, 'desktop', 'src-tauri', 'resources');
  const client = join(resources, 'client');
  rmSync(client, { recursive: true, force: true });
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0');
  for (const file of clientFiles(tracked)) {
    mkdirSync(dirname(join(client, file)), { recursive: true });
    cpSync(join(repo, file), join(client, file));
  }
  cpSync(join(repo, 'desktop', 'scripts', 'presence-child.mjs'), join(client, 'scripts', 'desktop-presence.mjs'));
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npm, ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: client, stdio: 'inherit', shell: process.platform === 'win32' });
  const version = JSON.parse(readFileSync(join(client, 'package.json'), 'utf8')).version;
  writeFileSync(join(client, 'VERSION'), `v${version}\n`);

  if (!process.argv.includes('--skip-node')) {
    const arch = process.env.UEFNMCP_NODE_ARCH || 'x64';
    const target = join(resources, 'node', 'node.exe');
    if (!existsSync(target) || !(() => { try { return verifyNode(readFileSync(target), arch); } catch { return false; } })()) {
      const response = await fetch(`https://nodejs.org/dist/v${NODE_VERSION}/win-${arch}/node.exe`);
      if (!response.ok) throw new Error(`Node runtime download failed: ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      verifyNode(bytes, arch);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
  }
  console.log(`Staged client v${version} in ${client}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

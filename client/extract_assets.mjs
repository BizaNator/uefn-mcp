#!/usr/bin/env node
// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Launcher for the CUE4Parse AssetExtractor used by extract_pak_icons.
// Forwards argv to the real binary. When that binary is missing, exits 1
// with obtain steps. Does not read paks and does not upload.
// See docs/PAK-EXTRACTOR.md.

import { spawn } from 'child_process';
import { existsSync, realpathSync, statSync } from 'fs';
import { delimiter, dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const HERE = dirname(fileURLToPath(import.meta.url));

export const EXTRACTOR_MISSING_MESSAGE = `CUE4Parse AssetExtractor was not found.

dry_run and a local extract both need this program on the machine that has the Fortnite install.

Set UEFNMCP_PAK_EXTRACTOR to the extractor executable, or to a directory that contains one of:
  extract_assets.cmd, extract_assets.bat, extract_assets.sh, AssetExtractor, AssetExtractor.exe

Or put AssetExtractor (AssetExtractor.exe on Windows) on PATH, or next to this launcher
(client/extract_assets.sh, client/extract_assets.cmd).

This client does not ship the binary. Build it from the AssetExtractor project.
In the hosted repository that project is in the hosted project folder (the AssetExtractor there).
There is no download URL and no machine path to copy.

The build must accept this argv and print one JSON object on stdout:
  --class device|character|item|prop|sidekick
  --paks <FortniteGame/Content/Paks>
  --out <directory>
  --limit <1-500>          optional
  --prefix <pak path>      optional, no ..
  --dry-run                list only, write nothing
  {"icons":[{"slug":"...","source":"...","png":"..."}]}

CUE4Parse needs a user-supplied AES key for the installed Fortnite version and a
.usmap mappings file that matches that version. Configure both in the
AssetExtractor project. This launcher does not read the key, does not read
paks, and does not upload.

See docs/PAK-EXTRACTOR.md.
`;

function real(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function selfPaths() {
  const names = ['extract_assets.mjs', 'extract_assets.sh', 'extract_assets.cmd', 'extract_assets.bat'];
  const found = new Set();
  for (const name of names) {
    const path = join(HERE, name);
    if (existsSync(path)) found.add(real(path));
  }
  return found;
}

function entryOrder() {
  if (process.platform === 'win32') {
    return ['extract_assets.cmd', 'extract_assets.bat', 'AssetExtractor.exe', 'AssetExtractor', 'extract_assets.sh'];
  }
  return ['extract_assets.sh', 'AssetExtractor', 'extract_assets.cmd', 'extract_assets.bat', 'AssetExtractor.exe'];
}

function isFile(path) {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDir(path) {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function firstEntry(dir, skip) {
  for (const name of entryOrder()) {
    const candidate = join(dir, name);
    if (!isFile(candidate)) continue;
    if (skip.has(real(candidate))) continue;
    return candidate;
  }
  return null;
}

function onPath(env, skip) {
  const pathEnv = env.PATH || env.Path || '';
  const names = process.platform === 'win32'
    ? ['AssetExtractor.exe', 'AssetExtractor']
    : ['AssetExtractor', 'AssetExtractor.exe'];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (!isFile(candidate)) continue;
      if (skip.has(real(candidate))) continue;
      return candidate;
    }
  }
  return null;
}

/**
 * Real AssetExtractor, ignoring this launcher.
 * UEFNMCP_PAK_EXTRACTOR wins when it is a different file or a directory entry.
 * Then a binary beside this script, then PATH.
 * @returns {string | null}
 */
export function resolveAssetExtractor(env = process.env) {
  const skip = selfPaths();
  const raw = String(env.UEFNMCP_PAK_EXTRACTOR || '').trim();
  if (raw && !skip.has(real(raw))) {
    if (isFile(raw)) return raw;
    if (isDir(raw)) {
      const entry = firstEntry(raw, skip);
      if (entry) return entry;
    }
  }
  const beside = firstEntry(HERE, skip);
  if (beside) return beside;
  return onPath(env, skip);
}

export function assetExtractorSpawnSpec(bin, args, env = process.env) {
  if (/\.(mjs|cjs|js)$/i.test(bin)) {
    return { command: env.UEFNMCP_NODE || process.execPath, args: [bin, ...args] };
  }
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    return { command: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', bin, ...args] };
  }
  return { command: bin, args: [...args] };
}

function main() {
  const bin = resolveAssetExtractor(process.env);
  if (!bin) {
    process.stderr.write(EXTRACTOR_MISSING_MESSAGE);
    process.exit(1);
  }
  const spec = assetExtractorSpawnSpec(bin, process.argv.slice(2), process.env);
  const child = spawn(spec.command, spec.args, {
    stdio: 'inherit',
    windowsHide: true,
    shell: false,
    env: process.env,
  });
  child.on('error', (err) => {
    process.stderr.write(`${err.message || 'failed to start AssetExtractor'}\n`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    if (signal) process.exit(1);
    process.exit(code == null ? 1 : code);
  });
}

const invoked = process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (invoked) main();

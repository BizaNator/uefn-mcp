// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

import { createHash } from 'node:crypto';
import { lstat, open, opendir } from 'node:fs/promises';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import { inflate } from 'node:zlib';
import { epicDataDirectory } from './machine-health-storage.js';

const FILESYSTEM = { lstat, open, opendir };
const ITEM_BYTES = 64 * 1024;
const MAX_ITEMS = 96;
const MANIFEST_BYTES = 4 * 1024 * 1024;
const BODY_BYTES = 8 * 1024 * 1024;
const inflateBody = promisify(inflate);

async function boundedFile(fs, path, limit) {
  const entry = await fs.lstat(path);
  if (!entry.isFile() || entry.size <= 0 || entry.size > limit) return null;
  const handle = await fs.open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== entry.size || info.dev !== entry.dev || info.ino !== entry.ino) return null;
    const bytes = Buffer.alloc(info.size);
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await handle.read(bytes, used, bytes.length - used, used);
      if (!bytesRead) return null;
      used += bytesRead;
    }
    const current = await handle.stat();
    return current.size === info.size && current.mtimeMs === info.mtimeMs ? { bytes, at: info.mtimeMs } : null;
  } finally {
    await handle.close();
  }
}

function fortniteRecord(value) {
  if (!value || value.AppName !== 'Fortnite' || typeof value.InstallLocation !== 'string'
    || !/^[a-z]:[\\/][^\u0000-\u001f]+$/i.test(value.InstallLocation) || value.InstallLocation.length > 480) return null;
  const change = typeof value.AppVersionString === 'string'
    ? /^\+\+Fortnite\+Release-[A-Za-z0-9._-]+?-CL-(\d{1,12})-Windows\b/i.exec(value.AppVersionString)?.[1] : null;
  if (!change) return null;
  return { change: Number(change), location: win32.normalize(value.InstallLocation).replace(/[\\/]+$/, '').toLowerCase(),
    complete: value.bIsIncompleteInstall === false };
}

async function fortniteRecords(fs, dir) {
  if (!(await fs.lstat(dir)).isDirectory()) return [];
  const catalog = await fs.opendir(dir);
  const rows = [];
  for await (const entry of catalog) {
    if (rows.length >= MAX_ITEMS) return [];
    if (!entry.isFile() || !/^[a-z0-9_-]{1,200}\.item$/i.test(entry.name)) {
      rows.push(null);
      continue;
    }
    try {
      const file = await boundedFile(fs, win32.join(dir, entry.name), ITEM_BYTES);
      rows.push(file && fortniteRecord(JSON.parse(file.bytes.toString('utf8').replace(/^\uFEFF/, ''))));
    } catch { rows.push(null); }
  }
  return rows.filter(Boolean);
}

async function fortniteUpdate(fs, root) {
  const installed = win32.join(root, 'Manifests');
  const [current, pending] = await Promise.all([fortniteRecords(fs, installed), fortniteRecords(fs, win32.join(installed, 'Pending'))]);
  return current.length === 1 && current[0].complete
    && pending.some(item => item.location === current[0].location && item.change > current[0].change);
}

// BuildPatch manifest header and first metadata strings. Unsupported formats give no signal.
async function launcherBuild({ bytes }) {
  if (bytes.length < 41 || bytes.readUInt32LE(0) !== 0x44bec00c) return null;
  const header = bytes.readUInt32LE(4);
  const size = bytes.readUInt32LE(8);
  const compressedSize = bytes.readUInt32LE(12);
  const storage = bytes[36];
  if (header < 41 || header >= bytes.length || size > BODY_BYTES || storage > 1) return null;
  const encoded = bytes.subarray(header);
  if (encoded.length !== (storage ? compressedSize : size)) return null;
  const body = storage ? await inflateBody(encoded, { maxOutputLength: size }) : encoded;
  if (body.length !== size || body.length < 19 || !createHash('sha1').update(body).digest().equals(bytes.subarray(16, 36))) return null;
  const end = body.readUInt32LE(0);
  if (end < 19 || end > body.length) return null;
  let offset = 14; // Metadata length, format version, feature level, file-data flag, app ID.
  function readString() {
    if (offset + 4 > end) return '';
    const count = body.readInt32LE(offset);
    const unit = count < 0 ? 2 : 1;
    const length = Math.abs(count) * unit;
    offset += 4;
    if (length < unit || length > 512 || offset + length > end) return '';
    const finish = offset + length;
    if (body.subarray(finish - unit, finish).some(value => value !== 0)) return '';
    const value = body.toString(unit === 2 ? 'utf16le' : 'utf8', offset, finish - unit);
    offset = finish;
    return /^[A-Za-z0-9.+_-]+$/.test(value) ? value : '';
  }
  const app = readString();
  const build = readString();
  return /^EpicGamesLauncher(?:Live)?$/i.test(app) && build ? { app: app.toLowerCase(), build } : null;
}

async function launcherUpdate(fs, root) {
  const [current, staged] = await Promise.all(['Launcher.manifest', 'LauncherUpdate.manifest']
    .map(name => boundedFile(fs, win32.join(root, name), MANIFEST_BYTES)));
  if (!current || !staged || !(staged.at > current.at)) return false;
  const [before, after] = await Promise.all([launcherBuild(current), launcherBuild(staged)]);
  return before && after && before.app === after.app && before.build !== after.build;
}

/** Only launcher-owned, positively identified pending states leave the collector. */
export async function readEpicUpdates({ env, fs = FILESYSTEM }) {
  const data = epicDataDirectory(env);
  if (!data) return {};
  try { if (!(await fs.lstat(data)).isDirectory()) return {}; } catch { return {}; }
  const [fortnite, launcher] = await Promise.all([
    fortniteUpdate(fs, data).catch(() => false), launcherUpdate(fs, data).catch(() => false),
  ]);
  return { ...(fortnite ? { fortnite_update: 1 } : {}), ...(launcher ? { launcher_update: 1 } : {}) };
}

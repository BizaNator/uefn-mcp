// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { findProjectFile } from './project-identity.js';
import { isCountedVerseFile } from './verse-file-budget.js';

const SKIP_DIRS = new Set(['saved', 'intermediate', 'binaries', 'deriveddatacache',
  '__externalactors__', '__externalobjects__', 'node_modules']);
const PRIVATE_NAME = /(?:^|[._-])(?:env|secrets?|tokens?|credentials?|password|privatekey)(?:[._-]|$)/i;
const MACHINE_PATH = /(?:\b[A-Z]:[\\/]|\\\\[\w.-]+\\(?:[\w.$-]+)\\|\/(?:Users|home|mnt|private\/var)\/[^\s/"']+)/i;
export const LEGACY_VERSE_FILE_BYTES = 24 * 1024;
export const MAX_VERSE_FILE_BYTES = 64 * 1024;
const MAX_SCAN_BYTES = 32 * 1024 * 1024;
export const VERSE_CONTENT_AUDIT_MS = 30 * 60_000;
const MAX_FILES = 1_000;
const MAX_DIRECTORIES = 4_000;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const allowedPart = name => /^[a-z0-9_-][a-z0-9_. -]*$/i.test(name)
  && !/[. ]$/.test(name) && !PRIVATE_NAME.test(name);

export function isAuthoredVersePath(path) {
  if (typeof path !== 'string' || path.length > 240 || path !== path.toLowerCase()) return false;
  const parts = path.split('/');
  return parts.every(allowedPart) && parts.every(part => !SKIP_DIRS.has(part))
    && ((parts[0] === 'content' && parts.length > 1)
      || (parts[0] === 'plugins' && parts[2] === 'content' && parts.length > 3))
    && parts.at(-1) !== 'digest.verse' && isCountedVerseFile(parts.at(-1));
}

async function directDirectory(path) {
  const st = await fs.lstat(path);
  return st.isDirectory() && !st.isSymbolicLink() && samePath(await fs.realpath(path), path);
}

function metadata(stat) {
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(':');
}

function trustedMetadata(stat) {
  return stat.ino > 0n && stat.birthtimeNs > 0n && stat.mtimeNs > 0n && stat.ctimeNs > 0n;
}

async function fileContents(path, stat, onRead) {
  const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const current = await handle.stat({ bigint: true });
    if (!current.isFile() || metadata(current) !== metadata(stat)
        || !samePath(await fs.realpath(path), path)) return null;
    // Bound the read even if another editor process appends while the file is open.
    const size = Number(stat.size);
    const bytes = Buffer.allocUnsafe(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    onRead(length);
    const end = await handle.stat({ bigint: true });
    if (length !== size || metadata(end) !== metadata(current)) return null;
    const content = bytes.subarray(0, length);
    const text = decoder.decode(content);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text) || MACHINE_PATH.test(text)) return null;
    return { text, bytes: length, sha256: createHash('sha256').update(content).digest('hex') };
  } finally {
    await handle.close();
  }
}

/** Scan only physical Content roots belonging to an exact live UEFN project descriptor. */
export async function scanAuthoredVerse(provenPath, {
  maxFileBytes = LEGACY_VERSE_FILE_BYTES, cache, now = Date.now(),
} = {}) {
  if (typeof provenPath !== 'string' || !isAbsolute(provenPath)) return null;
  const candidate = resolve(provenPath);
  const root = /\.uefnproject$/i.test(candidate) ? dirname(candidate) : candidate;
  if (!await directDirectory(root).catch(() => false)) return null;
  const descriptor = findProjectFile(candidate);
  if (!descriptor || dirname(descriptor) !== root) return null;
  const project = await fs.lstat(descriptor, { bigint: true }).catch(() => null);
  if (!project?.isFile() || project.isSymbolicLink() || project.nlink !== 1n
      || !samePath(await fs.realpath(descriptor).catch(() => ''), descriptor)) return null;

  const rootStat = await fs.lstat(root, { bigint: true }).catch(() => null);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) return null;
  // Do not reuse a journal after replacing the entire directory at the same path.
  const rootIdentity = [root, rootStat.dev, rootStat.ino, rootStat.birthtimeNs].join(':');
  const cacheScope = [rootIdentity, descriptor, metadata(project), maxFileBytes].join(':');
  const canCache = cache && trustedMetadata(rootStat) && trustedMetadata(project);
  const cached = canCache && cache.scope === cacheScope ? cache.files : new Map();
  const nextCache = new Map();

  const files = new Map();
  const observed = new Set();
  let directories = 0;
  let totalBytes = 0;
  let oversizedFiles = 0;
  let stattedFiles = 0;
  let cacheHits = 0;
  let bytesRead = 0;
  let complete = true;
  let bounded = false;
  const identities = new Set();
  const skippedPaths = new Set();
  const projectRelative = absolute => relative(root, absolute).split(sep).join('/').toLowerCase();

  async function children(dir, optional = false) {
    try {
      if (!await directDirectory(dir)) {
        complete = false;
        return [];
      }
      return (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      if (!optional || error.code !== 'ENOENT') complete = false;
      return [];
    }
  }

  async function sourceAt(path, absolute) {
    stattedFiles++;
    let stat = await fs.lstat(absolute, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n
        || !samePath(await fs.realpath(absolute), absolute)) return null;
    if (stat.size > BigInt(Math.min(maxFileBytes, MAX_VERSE_FILE_BYTES))) return { oversized: true };
    const previous = cached.get(path);
    let fingerprint = metadata(stat);
    if (previous && previous.absolute === absolute && previous.fingerprint === fingerprint
        && now >= previous.readAt && now - previous.readAt < VERSE_CONTENT_AUDIT_MS) {
      // Re-read metadata after resolving the path so a changed file or link cannot reuse its previous bytes.
      stat = await fs.lstat(absolute, { bigint: true });
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) return null;
      fingerprint = metadata(stat);
      if (fingerprint === previous.fingerprint) {
        cacheHits++;
        nextCache.set(path, previous);
        return previous.source;
      }
    }
    if (stat.size > BigInt(Math.min(maxFileBytes, MAX_VERSE_FILE_BYTES))) return { oversized: true };
    if (bytesRead + Number(stat.size) > MAX_SCAN_BYTES) {
      complete = false;
      bounded = true;
      return null;
    }
    const source = await fileContents(absolute, stat, length => { bytesRead += length; });
    if (source && canCache && trustedMetadata(stat)) nextCache.set(path, { absolute, fingerprint, source, readAt: now });
    return source;
  }

  async function walk(dir, optional = false) {
    if (bounded || directories++ >= MAX_DIRECTORIES) {
      complete = false;
      bounded = true;
      return;
    }
    for (const entry of await children(dir, optional)) {
      if (bounded) break;
      if (!allowedPart(entry.name) || SKIP_DIRS.has(entry.name.toLowerCase())) continue;
      const absolute = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        skippedPaths.add(projectRelative(absolute));
        continue;
      }
      if (entry.isDirectory()) {
        await walk(absolute);
      } else if (entry.isFile() && isCountedVerseFile(entry.name)) {
        const path = projectRelative(absolute);
        if (!isAuthoredVersePath(path)) continue;
        if (identities.has(path)) {
          observed.add(path);
          files.delete(path);
          complete = false;
          continue;
        }
        identities.add(path);
        if (identities.size > MAX_FILES || totalBytes >= MAX_SCAN_BYTES) {
          complete = false;
          bounded = true;
          return;
        }
        observed.add(path);
        const source = await sourceAt(path, absolute).catch(() => null);
        if (!source) continue;
        if (source.oversized) { oversizedFiles++; complete = false; continue; }
        totalBytes += source.bytes;
        if (source.text.trim()) files.set(path, { path, text: source.text, sha256: source.sha256 });
        else observed.delete(path); // A readable, empty file has no source to index.
      }
    }
  }

  await walk(join(root, 'Content'), true);
  const plugins = join(root, 'Plugins');
  for (const plugin of await children(plugins, true)) {
    if (bounded) break;
    if (!allowedPart(plugin.name)) continue;
    if (plugin.isSymbolicLink()) { skippedPaths.add(projectRelative(join(plugins, plugin.name))); continue; }
    if (plugin.isDirectory()) await walk(join(plugins, plugin.name, 'Content'), true);
  }

  // A project directory replaced mid-scan must never produce removals.
  const current = await fs.lstat(descriptor, { bigint: true }).catch(() => null);
  const currentRoot = await fs.lstat(root, { bigint: true }).catch(() => null);
  if (!current?.isFile() || metadata(current) !== metadata(project)
      || !samePath(await fs.realpath(descriptor).catch(() => ''), descriptor)
      || !currentRoot?.isDirectory() || currentRoot.dev !== rootStat.dev || currentRoot.ino !== rootStat.ino
      || currentRoot.birthtimeNs !== rootStat.birthtimeNs) return null;
  if (canCache) Object.assign(cache, { scope: cacheScope, files: nextCache });
  return { root, rootIdentity, files, observed, complete, skippedPaths, oversizedFiles, projectBytes: totalBytes,
    stattedFiles, cacheHits, bytesRead };
}

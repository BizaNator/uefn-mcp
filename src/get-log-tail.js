// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// get_log_tail — raw tails of the playtest log trio (UEFN editor, Fortnite
// client, local dedicated server if any). Diagnostics tools filter to regex
// hits; this is the dump. A missing/stale file is reported, not silently
// substituted with a days-old FortniteGame.log.

import { readFileSync } from 'fs';
import {
  SOURCES,
  PLAYTEST_LOG_SOURCES,
  LOG_STALE_AFTER_MS,
  CLOUD_SERVER_LOG_NOTE,
  resolveNewestMeta,
} from './config.js';

export { PLAYTEST_LOG_SOURCES, CLOUD_SERVER_LOG_NOTE, LOG_STALE_AFTER_MS };

export function describeLogMeta(meta, now = Date.now(), staleAfterMs = LOG_STALE_AFTER_MS) {
  if (!meta) {
    return { exists: false, path: null, mtimeMs: null, ageSeconds: null, stale: true };
  }
  const ageMs = Math.max(0, now - meta.mtimeMs);
  return {
    exists: true,
    path: meta.path,
    name: meta.name,
    mtimeMs: meta.mtimeMs,
    ageSeconds: Math.round(ageMs / 1000),
    stale: ageMs > staleAfterMs,
  };
}

export function filterLines(lines, pattern) {
  if (!pattern) return lines;
  let re;
  try {
    re = new RegExp(pattern, 'i');
  } catch {
    const needle = String(pattern).toLowerCase();
    return lines.filter((l) => l.toLowerCase().includes(needle));
  }
  return lines.filter((l) => re.test(l));
}

function readTailLines(path, maxLines, readFile = readFileSync) {
  const content = readFile(path, 'utf-8');
  const lines = content.split('\n').map((l) => l.replace(/\r$/, ''));
  return lines.slice(Math.max(0, lines.length - maxLines));
}

/**
 * Tail one or more log sources. Default is the playtest trio.
 * @param {{ sources?: string[], lines?: number, pattern?: string, now?: number, io?: object }} opts
 */
export function getLogTail(opts = {}) {
  const keys = (opts.sources && opts.sources.length)
    ? opts.sources
    : PLAYTEST_LOG_SOURCES;
  const maxLines = opts.lines ?? 120;
  const now = opts.now ?? Date.now();
  const io = opts.io || {};
  const out = [];

  for (const key of keys) {
    const src = SOURCES[key];
    if (!src) {
      out.push({
        key,
        exists: false,
        error: `unknown log source '${key}'`,
        lines: [],
      });
      continue;
    }
    const meta = resolveNewestMeta(key, io);
    const desc = describeLogMeta(meta, now);
    const entry = {
      key,
      label: src.label,
      dir: src.dir,
      ...desc,
      lines: [],
    };
    if (key === 'server' && !desc.exists) {
      entry.note = CLOUD_SERVER_LOG_NOTE;
    }
    if (desc.stale && desc.exists) {
      entry.note = (entry.note ? `${entry.note} ` : '')
        + `STALE: last write ${desc.ageSeconds}s ago (threshold ${Math.round(LOG_STALE_AFTER_MS / 1000)}s). Do not treat this as the current playtest.`;
    }
    if (desc.exists && desc.path) {
      try {
        const raw = readTailLines(desc.path, maxLines, io.readFileSync || readFileSync);
        const filtered = filterLines(raw, opts.pattern);
        entry.scannedLines = raw.length;
        entry.matchedLines = filtered.length;
        entry.lines = filtered;
      } catch (e) {
        entry.error = e.message;
      }
    }
    out.push(entry);
  }

  return {
    now,
    staleAfterSeconds: Math.round(LOG_STALE_AFTER_MS / 1000),
    sources: out,
  };
}

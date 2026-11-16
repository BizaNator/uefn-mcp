// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// FORT-1196365 (43.00/43.10): after the game has run in a session, a Verse-only
// push logs "Pushing Verse-only changes leaked objects..." until relaunch.
// The push itself succeeded. Callers attach this as a warning and leave ok alone.

import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { resolveOwnEditorLog } from './log-identity.js';

export const LEAKED_OBJECTS_RE = /Pushing Verse-only changes leaked objects/i;

export const LEAKED_OBJECTS_ADVICE =
  'Relaunch the session or do a full Push Changes. Known Epic bug FORT-1196365 (43.00/43.10): after the game has run in a session, a Verse-only push warns until relaunch.';

export function leakedObjectsWarning(text) {
  const raw = String(text ?? '');
  if (!LEAKED_OBJECTS_RE.test(raw)) return null;
  const line = raw.split(/\r?\n/).map((item) => item.trim()).find((item) => LEAKED_OBJECTS_RE.test(item)) || raw.trim();
  return {
    leaked_objects: true,
    ticket: 'FORT-1196365',
    advice: LEAKED_OBJECTS_ADVICE,
    skill: 'uefn-verse-pitfalls',
    line,
  };
}

/** Lines from a build/push window. Earlier log text is not this push. */
export function leakedObjectsFromBuildLines(lines, startIdx) {
  if (!Array.isArray(lines) || !Number.isInteger(startIdx) || startIdx < 0 || startIdx >= lines.length) return null;
  return leakedObjectsWarning(lines.slice(startIdx).join('\n'));
}

export function collectPushWindowText({ logs, result, editorText } = {}) {
  const parts = [];
  if (editorText) parts.push(String(editorText));
  if (typeof result === 'string') parts.push(result);
  else if (result && typeof result === 'object' && typeof result.message === 'string') parts.push(result.message);
  for (const entry of logs || []) {
    if (typeof entry === 'string') parts.push(entry);
    else if (entry && typeof entry.message === 'string') parts.push(entry.message);
  }
  return parts.join('\n');
}

/**
 * Attach the warning without changing ok. A push that reached the editor is
 * still a success; the warning is why it is not a clean push.
 */
export function annotateLeakedObjects(payload, text) {
  const warning = leakedObjectsWarning(text);
  if (!warning || !payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const {
    ok,
    leaked_objects: _leaked,
    advice: _advice,
    ticket: _ticket,
    warning: _warning,
    ...rest
  } = payload;
  return {
    leaked_objects: true,
    advice: warning.advice,
    ticket: warning.ticket,
    ...(ok !== undefined ? { ok } : {}),
    warning,
    ...rest,
  };
}

/** Re-parse an MCP text result. Leaves isError unchanged. No warning → same object. */
export function annotateMcpTextResult(mcpResult, text) {
  const block = mcpResult?.content?.[0];
  if (!block || typeof block.text !== 'string') return mcpResult;
  let payload;
  try {
    payload = JSON.parse(block.text);
  } catch {
    return mcpResult;
  }
  const next = annotateLeakedObjects(payload, text);
  if (next === payload) return mcpResult;
  return {
    ...mcpResult,
    content: [{ ...block, text: JSON.stringify(next, null, 2) }],
  };
}

export function markEditorLog(resolve = resolveOwnEditorLog, stat = statSync) {
  try {
    const identity = resolve();
    if (!identity?.path) return null;
    return { path: identity.path, offset: stat(identity.path).size };
  } catch {
    return null;
  }
}

export function readEditorLogSince(mark, io = {}) {
  if (!mark?.path || !Number.isFinite(mark.offset) || mark.offset < 0) return '';
  const stat = io.statSync || statSync;
  const open = io.openSync || openSync;
  const read = io.readSync || readSync;
  const close = io.closeSync || closeSync;
  const maxBytes = io.maxBytes ?? 2 * 1024 * 1024;
  let size;
  try {
    size = stat(mark.path).size;
  } catch {
    return '';
  }
  if (size <= mark.offset) return '';
  const length = Math.min(size - mark.offset, maxBytes);
  const start = size - length;
  const buf = Buffer.alloc(length);
  let fd;
  try {
    fd = open(mark.path, 'r');
    read(fd, buf, 0, length, start);
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { close(fd); } catch { /* the slice is already buffered */ }
    }
  }
  let text = buf.toString('utf8');
  if (start > mark.offset) {
    const nl = text.indexOf('\n');
    if (nl >= 0) text = text.slice(nl + 1);
  }
  return text;
}

/**
 * Bytes appended after mark. timeoutMs 0 reads once. A longer budget polls
 * until the warning shows up or the budget ends (hotkey pushes return before
 * the editor flushes the line).
 */
export async function readEditorLogWindow(mark, {
  timeoutMs = 0,
  intervalMs = 150,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  read = readEditorLogSince,
} = {}) {
  if (!mark) return '';
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let text = read(mark);
  while (!leakedObjectsWarning(text) && Date.now() < deadline) {
    await sleep(intervalMs);
    text = read(mark);
  }
  return text;
}

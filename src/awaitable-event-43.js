// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Since 43.00, an event(t) passed to awaitable() or awaitable(true) compiles
// in the editor and fails Creator Portal validation (FORT-1194342, Needs Triage).
// Extends the awaitable(any) / listenable(payload) guidance in error-parser.js.

import { verseCode } from './component-ownership-43.js';

export const VERSE_AWAITABLE_EVENT_HINT =
  'Since 43.00, passing an event(t) to a parameter typed awaitable() or awaitable(true) compiles locally and fails Creator Portal validation (Epic FORT-1194342, Needs Triage). The validator prints that parameter as awaitable(true) and rejects the event (for example event(?quickbar_item)). Use awaitable(any) when the payload is ignored, or a matching type awaitable(<the event payload>). Confirm the event with get_symbol, then compile_check. If every error is under sys/published, Creator Portal is still checking that published file. Not live-tested. Details: get_skill(\'uefn-verse-pitfalls\') and get_skill(\'uefn-creator-publishing\').';

const EXACT_AWAITABLE = /^awaitable\s*\(\s*(?:true)?\s*\)$/;

function closer(text, openAt) {
  let depth = 0;
  for (let i = openAt; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function identBefore(text, index) {
  let i = index - 1;
  while (i >= 0 && /\s/.test(text[i])) i -= 1;
  if (text[i] === '>') {
    let depth = 1;
    i -= 1;
    while (i >= 0 && depth > 0) {
      if (text[i] === '>') depth += 1;
      else if (text[i] === '<') depth -= 1;
      i -= 1;
    }
    while (i >= 0 && /\s/.test(text[i])) i -= 1;
  }
  const match = text.slice(0, i + 1).match(/([A-Za-z_][A-Za-z0-9_]*)\s*$/);
  return match ? match[1] : '';
}

function splitArgs(args) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < args.length; i += 1) {
    const ch = args[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(args.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(args.slice(start));
  return parts;
}

function awaitableParamIndexes(args) {
  const indexes = [];
  splitArgs(args).forEach((part, index) => {
    const match = part.match(/:\s*(awaitable\s*\([^)]*\))/);
    if (match && EXACT_AWAITABLE.test(match[1].trim())) indexes.push(index);
  });
  return indexes;
}

function looksLikeEvent(expr, eventNames) {
  const text = String(expr || '').trim();
  if (!text) return false;
  if (/\bevent\s*[([]/.test(text) || /\bevent\s*\{/.test(text)) return true;
  if (/^(?:[A-Za-z_][A-Za-z0-9_]*\s*\.\s*)*[A-Za-z_][A-Za-z0-9_]*Event$/.test(text)) return true;
  return eventNames.has(text);
}

function parenGroups(text) {
  const groups = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '(') continue;
    const end = closer(text, i);
    if (end < 0) break;
    groups.push({ name: identBefore(text, i), args: text.slice(i + 1, end) });
  }
  return groups;
}

/**
 * Source signals for awaitable()/awaitable(true) receiving event(t).
 * awaitable(any) and awaitable(<payload>) are the fixes and do not match.
 */
export function awaitableEventFindings(source) {
  const text = verseCode(source);
  const eventNames = new Set();
  for (const match of text.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*:\s*event\s*\(/g)) eventNames.add(match[1]);
  for (const match of text.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*:=\s*event\s*[([]/g)) eventNames.add(match[1]);
  const findings = [];
  const initRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(awaitable\s*\(\s*(?:true)?\s*\))\s*=\s*([^\n]+)/g;
  let match;
  while ((match = initRe.exec(text))) {
    if (!EXACT_AWAITABLE.test(match[2].trim())) continue;
    if (!looksLikeEvent(match[3], eventNames)) continue;
    findings.push({ kind: 'initializer', name: match[1], value: match[3].trim() });
  }
  const params = new Map();
  const groups = parenGroups(text);
  for (const group of groups) {
    const indexes = awaitableParamIndexes(group.args);
    if (group.name && indexes.length) params.set(group.name, indexes);
  }
  for (const group of groups) {
    const indexes = params.get(group.name);
    if (!indexes || awaitableParamIndexes(group.args).length) continue;
    const args = splitArgs(group.args);
    for (const index of indexes) {
      const arg = args[index];
      if (arg == null || !looksLikeEvent(arg, eventNames)) continue;
      findings.push({ kind: 'argument', function: group.name, value: arg.trim() });
    }
  }
  return findings;
}

export function awaitableEventIssueFromSource(source) {
  const findings = awaitableEventFindings(source);
  if (!findings.length) return null;
  return {
    id: 'verse_awaitable_event_43',
    skill: 'uefn-verse-pitfalls',
    also: 'uefn-creator-publishing',
    hint: VERSE_AWAITABLE_EVENT_HINT,
    summary: VERSE_AWAITABLE_EVENT_HINT,
    signals: ['awaitable_param', 'event_argument'],
    blocks: false,
    severity: 'warning',
    liveTested: false,
    ticket: 'FORT-1194342',
    findings,
  };
}

function captureEventType(text) {
  const marker = /incompatible value of type /i.exec(text);
  if (!marker) return null;
  const rest = text.slice(marker.index + marker[0].length);
  const head = /^event\s*\(/i.exec(rest);
  if (!head) return null;
  let depth = 0;
  for (let i = head[0].lastIndexOf('('); i < rest.length; i += 1) {
    if (rest[i] === '(') depth += 1;
    else if (rest[i] === ')') {
      depth -= 1;
      if (depth === 0) return rest.slice(0, i + 1).replace(/\s+/g, '');
    }
  }
  return null;
}

/**
 * Creator Portal / editor line. Requires an argument (not a function-body
 * result) whose incompatible type is event(...).
 */
export function awaitableEventLogParts(line) {
  const text = String(line ?? '').replace(/[\u2018\u2019\u201C\u201D]/g, "'");
  if (!/\bexpects\b/i.test(text)) return null;
  if (!/awaitable\s*\(\s*(?:true)?\s*\)/i.test(text)) return null;
  if (!/\bargument\b/i.test(text)) return null;
  if (!/incompatible value of type/i.test(text)) return null;
  if (!/\bevent\s*\(/i.test(text)) return null;
  const signals = ['awaitable_param', 'event_argument'];
  const liveRelease = /[\\/]sys[\\/]published[\\/]/i.test(text);
  if (liveRelease) signals.push('sys_published');
  const sourceType = captureEventType(text);
  return {
    signals,
    liveRelease,
    also: 'uefn-creator-publishing',
    ...(sourceType ? { sourceType } : {}),
    line: String(line ?? '').trim(),
  };
}

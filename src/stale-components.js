// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// FORT-1198903 (Unconfirmed): after Push Verse Changes, Scene Graph components
// created before the push keep the old class code. Casts and
// FindDescendantComponents to that class fail until the Fortnite client is
// closed. The push succeeded. Callers attach an advisory and leave ok alone.

import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { maskSource } from './verse-graph/parser.js';

export const STALE_COMPONENTS_TICKET = 'FORT-1198903';

export const STALE_COMPONENTS_ADVICE =
  'Restart the session or close the Fortnite client before testing component casts or FindDescendantComponents. Known Epic bug FORT-1198903 (Unconfirmed): after Push Verse Changes, Scene Graph components created before the push keep the old class code until the client is closed. Not a failed push. Details: get_skill(\'uefn-verse-pitfalls\') and get_skill(\'uefn-scene-building\').';

export const STALE_COMPONENTS_GUIDANCE =
  `If this push changed a Scene Graph component class, ${STALE_COMPONENTS_ADVICE}`;

const VERSE_PATH_RE = /[^\s"'()[\],;<>]+?\.verse\b/gi;
const MAX_SOURCE_BYTES = 512 * 1024;

export function isSceneGraphComponentBase(name) {
  return name === 'component' || /_component$/.test(name);
}

/** Class declarations whose base is `component` or a `*_component` type. */
export function sceneGraphComponentClasses(source) {
  const flat = maskSource(String(source || '')).replace(/\s+/g, ' ');
  const re = /([A-Za-z_][A-Za-z0-9_]*)(?:\s*<[^>]*>)?\s*:=\s*class(?:\s*<[^>]*>)*\s*\(\s*([^)]*)\)/g;
  const found = [];
  let match;
  while ((match = re.exec(flat))) {
    const bases = match[2].split(',').map((part) => part.trim().split(/[\s<{]/)[0]).filter(Boolean);
    if (!bases.some(isSceneGraphComponentBase)) continue;
    found.push({ name: match[1], bases });
  }
  return found;
}

export function versePathsInText(text) {
  const found = [];
  const seen = new Set();
  const re = new RegExp(VERSE_PATH_RE.source, 'gi');
  let match;
  const raw = String(text || '');
  while ((match = re.exec(raw))) {
    const path = match[0].replace(/\\/g, '/');
    const key = path.toLowerCase();
    if (seen.has(key) || key.endsWith('.digest.verse')) continue;
    seen.add(key);
    found.push(path);
  }
  return found;
}

function readVerse(path, readFile) {
  const body = readFile(path);
  if (typeof body !== 'string') return null;
  if (Buffer.byteLength(body) > MAX_SOURCE_BYTES) return null;
  return body;
}

/**
 * Changed .verse paths named in the push window. No paths, or none readable,
 * is not a changed-set: callers then keep the guidance text.
 */
export function evidenceFromPushText(text, { projectPath = '', readFile } = {}) {
  const paths = versePathsInText(text);
  if (!paths.length) return { detectable: false };
  const read = readFile || ((file) => readFileSync(file, 'utf8'));
  const sources = {};
  let unread = 0;
  for (const path of paths) {
    const candidates = [];
    if (isAbsolute(path)) candidates.push(path);
    if (projectPath) candidates.push(join(projectPath, path));
    if (!isAbsolute(path)) candidates.push(path);
    let body = null;
    for (const candidate of candidates) {
      try {
        body = readVerse(candidate, read);
        if (typeof body === 'string') break;
      } catch {
        body = null;
      }
    }
    if (typeof body === 'string') sources[path] = body;
    else unread += 1;
  }
  if (unread === paths.length) return { detectable: false };
  return { detectable: true, changedFiles: paths, sources, incomplete: unread > 0 };
}

export function staleComponentAdvisory(evidence = {}) {
  if (evidence.detectable === false) return { kind: 'guidance', guidance: STALE_COMPONENTS_GUIDANCE };
  const files = Array.isArray(evidence.changedFiles) ? evidence.changedFiles : null;
  const symbols = Array.isArray(evidence.changedSymbols) ? evidence.changedSymbols : null;
  if (files === null && symbols === null && evidence.detectable !== true) {
    return { kind: 'guidance', guidance: STALE_COMPONENTS_GUIDANCE };
  }
  const hits = [];
  const sources = evidence.sources || {};
  for (const file of files || []) {
    if (String(file).toLowerCase().endsWith('.digest.verse')) continue;
    const text = sources[file];
    if (typeof text !== 'string') continue;
    for (const cls of sceneGraphComponentClasses(text)) hits.push({ file, ...cls });
  }
  for (const symbol of symbols || []) {
    if (!symbol || typeof symbol !== 'object') continue;
    const bases = Array.isArray(symbol.bases) ? symbol.bases : [];
    if (!bases.some(isSceneGraphComponentBase)) continue;
    const file = symbol.file || '';
    if (String(file).toLowerCase().endsWith('.digest.verse')) continue;
    hits.push({ file, name: symbol.name, bases });
  }
  if (hits.length) {
    return {
      kind: 'structured',
      stale_components_possible: true,
      advice: STALE_COMPONENTS_ADVICE,
      ticket: STALE_COMPONENTS_TICKET,
      status: 'Unconfirmed',
      skill: 'uefn-verse-pitfalls',
      components: [...new Set(hits.map((hit) => hit.name).filter(Boolean))],
      files: [...new Set(hits.map((hit) => hit.file).filter(Boolean))],
    };
  }
  if (evidence.incomplete) return { kind: 'guidance', guidance: STALE_COMPONENTS_GUIDANCE };
  return { kind: 'none' };
}

/** Attach the advisory without changing ok. */
export function annotateStaleComponents(payload, evidence) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const advisory = staleComponentAdvisory(evidence);
  if (advisory.kind === 'none') return payload;
  if (advisory.kind === 'guidance') {
    const guidance = [payload.guidance, advisory.guidance].filter(Boolean).join(' ');
    if (guidance === payload.guidance) return payload;
    return { ...payload, guidance };
  }
  const {
    stale_components_possible: _flag,
    stale_components: _prior,
    ...rest
  } = payload;
  return {
    ...rest,
    stale_components_possible: true,
    advice: payload.advice ? `${payload.advice} ${advisory.advice}` : advisory.advice,
    ...(payload.ticket ? { ticket: payload.ticket } : { ticket: advisory.ticket }),
    stale_components: {
      stale_components_possible: true,
      advice: advisory.advice,
      ticket: advisory.ticket,
      status: advisory.status,
      skill: advisory.skill,
      components: advisory.components,
      files: advisory.files,
    },
  };
}

/** Re-parse an MCP text result. Leaves isError unchanged. */
export function annotateStaleMcpResult(mcpResult, text, opts) {
  const block = mcpResult?.content?.[0];
  if (!block || typeof block.text !== 'string') return mcpResult;
  let payload;
  try {
    payload = JSON.parse(block.text);
  } catch {
    return mcpResult;
  }
  const evidence = evidenceFromPushText(text, opts);
  const next = annotateStaleComponents(payload, evidence);
  if (next === payload) return mcpResult;
  return {
    ...mcpResult,
    content: [{ ...block, text: JSON.stringify(next, null, 2) }],
  };
}

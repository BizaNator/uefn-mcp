// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// FORT-1204097 (Unconfirmed). The detector lives in this file so it can be
// deleted in one place when Epic confirms a fix. Warning only: callers must
// not change pass/fail when this matches.

import { stripVerseNoise } from './modifier-stack-43.js';

export const FORT_CHARACTER_ENTITY_RELEVANCY_ID = 'fort_character_entity_relevancy';
export const FORT_CHARACTER_ENTITY_TICKET = 'FORT-1204097';

export const FORT_CHARACTER_ENTITY_RELEVANCY_HINT =
  'FORT-1204097 (Unconfirmed): child entities parented under a fort_character GetEntity[] stop rendering on other clients after the owner leaves network relevancy for under about 7 seconds. They recover only after another absence of at least 7 seconds or a restart. Warning only; it does not change pass or fail. Details: get_skill(\'uefn-scene-graph-kits\'), child of get_skill(\'uefn-scene-building\').';

// Parenting calls that attach a child under the character entity.
export const FORT_CHARACTER_ENTITY_PARENT_OPS = ['AddEntities', 'AddEntity', 'SetParent'];

const PARENT_OP_SOURCE = FORT_CHARACTER_ENTITY_PARENT_OPS.join('|');
const GET_ENTITY_RE = /\.GetEntity\s*\[\s*\]/g;
const CHARACTER_CONTEXT_RE = /\bfort_character\b|\bGetFortCharacter\s*\[/;
const CONTEXT_WINDOW = 400;

function characterContextBefore(text, index) {
  const start = Math.max(0, index - CONTEXT_WINDOW);
  return CHARACTER_CONTEXT_RE.test(text.slice(start, index));
}

function chainOp(text, endOfGetEntity) {
  const slice = text.slice(endOfGetEntity, endOfGetEntity + 48);
  const match = new RegExp(`^\\s*\\.\\s*(${PARENT_OP_SOURCE})\\b`).exec(slice);
  return match ? match[1] : null;
}

function argumentOp(text, getEntityIndex) {
  let depth = 0;
  const stop = Math.max(0, getEntityIndex - 300);
  for (let i = getEntityIndex - 1; i >= stop; i -= 1) {
    const ch = text[i];
    if (ch === ')') depth += 1;
    else if (ch === '(') {
      if (depth === 0) {
        const head = text.slice(Math.max(0, i - 48), i);
        const match = new RegExp(`\\.(${PARENT_OP_SOURCE})\\s*$`).exec(head);
        if (match) return match[1];
      } else {
        depth -= 1;
      }
    }
  }
  return null;
}

/**
 * Hits in Verse source. Empty for unrelated entity code and for the pattern
 * inside comments or strings.
 */
export function fortCharacterEntityRelevancyHits(source) {
  const text = stripVerseNoise(source);
  const hits = [];
  GET_ENTITY_RE.lastIndex = 0;
  let match;
  while ((match = GET_ENTITY_RE.exec(text))) {
    if (!characterContextBefore(text, match.index)) continue;
    const end = match.index + match[0].length;
    const chained = chainOp(text, end);
    const argument = argumentOp(text, match.index);
    if (chained) hits.push({ via: 'chain', op: chained, index: match.index });
    if (argument) hits.push({ via: 'argument', op: argument, index: match.index });
  }
  return hits;
}

export function fortCharacterEntityRelevancyWarning(source, file) {
  const hits = fortCharacterEntityRelevancyHits(source);
  if (!hits.length) return null;
  const signals = [...new Set(hits.map((hit) => `${hit.via}:${hit.op}`))];
  return {
    id: FORT_CHARACTER_ENTITY_RELEVANCY_ID,
    severity: 'warning',
    blocks: false,
    file,
    message: FORT_CHARACTER_ENTITY_RELEVANCY_HINT,
    skill: 'uefn-scene-graph-kits',
    ticket: FORT_CHARACTER_ENTITY_TICKET,
    status: 'Unconfirmed',
    signals,
  };
}

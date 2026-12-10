// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Client Verse lint. Warnings only: they never fail a compile or a preflight.
// FORT-1198910 (Unconfirmed): NPC Spawner SpawnedEvent does not fire when the
// NPC is eliminated before spawning finishes, so a kill or room-clear count
// hung off that event misses those NPCs.

import { KEYWORDS, maskSource } from './verse-graph/parser.js';

export const NPC_SPAWNER_COUNT_ID = 'npc_spawner_spawned_event_count';

export const NPC_SPAWNER_COUNT_MESSAGE =
  'NPC Spawner SpawnedEvent does not fire when the NPC is eliminated before spawning finishes (FORT-1198910, Unconfirmed). A kill count or room-clear count on that event misses those NPCs. Count eliminations instead. Warning only. Details: get_skill(\'uefn-level-scripting\') and get_skill(\'uefn-verse-pitfalls\').';

const COUNTER_NAME = /kill|eliminat|remaining|cleared|alive|room|enemy|npc|spawned|wave/i;
const WHOLE_COUNTER = /^(count|counter|left|remaining)$/i;
const FN_HEADER = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s*<[^>]*>)*\s*\(/;
const SUBSCRIBE = /([A-Za-z_][A-Za-z0-9_]*)(?:\s*\(\s*\))?\s*\.\s*SpawnedEvent(?:\s*\(\s*\))?\s*\.\s*Subscribe\s*\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\s*\.\s*)?([A-Za-z_][A-Za-z0-9_]*)/g;

function isCounterName(name) {
  return COUNTER_NAME.test(name) || WHOLE_COUNTER.test(name);
}

export function counterMutations(text) {
  const names = [];
  const bump = /\bset\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\+|-)=/g;
  let match;
  while ((match = bump.exec(text))) {
    if (isCounterName(match[1])) names.push(match[1]);
  }
  const assign = /\bset\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*[+-]/g;
  while ((match = assign.exec(text))) {
    if (match[1] === match[2] && isCounterName(match[1])) names.push(match[1]);
  }
  return names;
}

function spawnerReceivers(masked) {
  const names = new Set();
  const typed = /([A-Za-z_][A-Za-z0-9_]*)\s*:\s*npc_spawner_device\b/g;
  let match;
  while ((match = typed.exec(masked))) names.add(match[1]);
  const assigned = /([A-Za-z_][A-Za-z0-9_]*)\s*(?::=|=)\s*npc_spawner_device\b/g;
  while ((match = assigned.exec(masked))) names.add(match[1]);
  return names;
}

function functionsIn(masked) {
  const lines = masked.split('\n');
  const fns = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const header = trimmed.match(FN_HEADER);
    if (!header || KEYWORDS.has(header[1])) continue;
    const indent = raw.length - raw.trimStart().length;
    const body = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j];
      if (!line.trim()) {
        body.push(line);
        continue;
      }
      const next = line.length - line.trimStart().length;
      if (next <= indent) break;
      body.push(line);
    }
    fns.push({ name: header[1], header: trimmed, body: body.join('\n') });
  }
  return fns;
}

function warning(file, line) {
  return {
    id: NPC_SPAWNER_COUNT_ID,
    severity: 'warning',
    blocks: false,
    file,
    line,
    message: NPC_SPAWNER_COUNT_MESSAGE,
    skill: 'uefn-level-scripting',
    ticket: 'FORT-1198910',
    status: 'Unconfirmed',
  };
}

/**
 * Warning when a kill or room-clear count is updated from an NPC spawner's
 * SpawnedEvent handler. Other SpawnedEvent uses are left alone.
 */
export function lintVerse(source, file = '') {
  const masked = maskSource(String(source || ''));
  if (!/\bnpc_spawner_device\b/.test(masked)) return [];
  const receivers = spawnerReceivers(masked);
  const onlyNpc = !/\b(?!npc_spawner_device\b)[A-Za-z_][A-Za-z0-9_]*spawner_device\b/.test(masked);
  const byName = new Map();
  for (const fn of functionsIn(masked)) {
    const list = byName.get(fn.name) || [];
    list.push(fn);
    byName.set(fn.name, list);
  }
  const warnings = [];
  const seen = new Set();
  masked.split('\n').forEach((line, index) => {
    const re = new RegExp(SUBSCRIBE.source, 'g');
    let match;
    while ((match = re.exec(line))) {
      const receiver = match[1];
      const handler = match[2];
      const npc = receivers.has(receiver) || (onlyNpc && /spawner/i.test(receiver));
      if (!npc) continue;
      const bodies = byName.get(handler) || [];
      const counted = bodies.some((fn) => counterMutations(`${fn.header}\n${fn.body}`).length > 0);
      if (!counted) continue;
      const key = `${index + 1}:${handler}`;
      if (seen.has(key)) continue;
      seen.add(key);
      warnings.push(warning(file, index + 1));
    }
  });
  return warnings;
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Community report, no FORT number, Unconfirmed. Teleporting a sports car or
// other vehicle spawner with TeleportTo and then assigning a driver
// (AssignDriver, or a device binding) leaves steering dampened and
// speed/boost camera effects broken until the driver exits and re-enters.
// Source: https://forums.unrealengine.com/t/2859220
// This file is the whole detector so it can be deleted when Epic confirms a fix.
// Warning only: callers must not change pass/fail when this matches.

import { stripVerseNoise } from './modifier-stack-43.js';

export const SPORTS_CAR_SPAWNER_TELEPORT_ID = 'sports_car_spawner_teleport_assign_driver';

export const SPORTS_CAR_SPAWNER_TELEPORT_SKILL = 'uefn-scene-graph-vehicles';

export const SPORTS_CAR_SPAWNER_TELEPORT_HINT =
  'Unconfirmed (no FORT number): TeleportTo on a sports car or other vehicle spawner, then AssignDriver (Verse or a device binding), leaves steering dampened and speed/boost camera effects broken until the driver exits and re-enters. Warning only; it does not change pass or fail. Details: get_skill(\'uefn-scene-graph-vehicles\').';

const SPAWNER_TYPE = 'vehicle_spawner(?:_[A-Za-z0-9]+)*_device|sports_car_spawner_device';
const SPAWNER_TYPE_RE = new RegExp(`\\b(?:${SPAWNER_TYPE})\\b`, 'g');
const RECEIVER_RE = new RegExp(
  `\\b([A-Za-z_][A-Za-z0-9_]*)\\s*(?::=|:(?!=)|=)\\s*(${SPAWNER_TYPE})\\b`,
  'g',
);

function verseCode(source) {
  return stripVerseNoise(source).replace(/#[^\n]*/g, ' ');
}

function spawnerReceivers(text) {
  const names = new Set();
  SPAWNER_TYPE_RE.lastIndex = 0;
  let typeMatch;
  while ((typeMatch = SPAWNER_TYPE_RE.exec(text))) names.add(typeMatch[0]);
  RECEIVER_RE.lastIndex = 0;
  let receiver;
  while ((receiver = RECEIVER_RE.exec(text))) names.add(receiver[1]);
  return names;
}

function methodCalls(text, method, names) {
  const re = new RegExp(`\\b([A-Za-z_][A-Za-z0-9_]*)\\s*\\.\\s*${method}\\s*(?:\\[|\\()`, 'g');
  const hits = [];
  let match;
  while ((match = re.exec(text))) {
    if (names.has(match[1])) hits.push({ receiver: match[1], index: match.index, method });
  }
  return hits;
}

/**
 * Hits in Verse source. Empty when TeleportTo and AssignDriver are not both
 * called on the same sports-car or vehicle spawner in this file (a function
 * lives in that file). Comments and strings are ignored.
 */
export function sportsCarSpawnerTeleportHits(source) {
  const text = verseCode(source);
  const names = spawnerReceivers(text);
  if (!names.size) return [];
  const teleports = methodCalls(text, 'TeleportTo', names);
  const drivers = methodCalls(text, 'AssignDriver', names);
  const teleNames = new Set(teleports.map((hit) => hit.receiver));
  const driverNames = new Set(drivers.map((hit) => hit.receiver));
  const hits = [];
  for (const receiver of teleNames) {
    if (driverNames.has(receiver)) hits.push({ receiver, scope: 'file' });
  }
  return hits;
}

export function sportsCarSpawnerTeleportWarning(source, file) {
  const hits = sportsCarSpawnerTeleportHits(source);
  if (!hits.length) return null;
  return {
    id: SPORTS_CAR_SPAWNER_TELEPORT_ID,
    severity: 'warning',
    blocks: false,
    file,
    message: SPORTS_CAR_SPAWNER_TELEPORT_HINT,
    skill: SPORTS_CAR_SPAWNER_TELEPORT_SKILL,
    ticket: null,
    status: 'Unconfirmed',
    signals: hits.map((hit) => hit.receiver),
  };
}

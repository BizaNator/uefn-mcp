// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Community report, no FORT number, Unconfirmed. Teleporting a sports car or
// other vehicle spawner with TeleportTo, or teleporting the spawned
// fort_vehicle, and then assigning a driver (AssignDriver, or a device
// binding) leaves steering dampened and speed/boost camera effects broken
// until the driver exits and re-enters. The 26 November 2026 update on the
// same thread includes the spawned vehicle.
// Source: https://forums.unrealengine.com/t/2859220
// This file is the whole detector so it can be deleted when Epic confirms a fix.
// Warning only: callers must not change pass/fail when this matches.
// Playbook: get_skill('uefn-level-scripting')
// (aliases sports-car-teleport, vehicle-spawner-teleport, assign-driver).

import { stripVerseNoise } from './modifier-stack-43.js';

export const SPORTS_CAR_SPAWNER_TELEPORT_ID = 'sports_car_spawner_teleport_assign_driver';

export const SPORTS_CAR_SPAWNER_TELEPORT_SKILL = 'uefn-level-scripting';

export const SPORTS_CAR_SPAWNER_TELEPORT_HINT =
  'Unconfirmed (no FORT number): TeleportTo on a sports car or other vehicle spawner, or on the spawned fort_vehicle, then AssignDriver (Verse or a device binding), leaves steering dampened and speed/boost camera effects broken until the driver exits and re-enters. The 26 November 2026 report includes the spawned vehicle. Warning only; it does not change pass or fail. Details: get_skill(\'uefn-level-scripting\') (aliases sports-car-teleport, vehicle-spawner-teleport, assign-driver).';

const SPAWNER_TYPE = 'vehicle_spawner(?:_[A-Za-z0-9]+)*_device|sports_car_spawner_device';

function verseCode(source) {
  return stripVerseNoise(source).replace(/#[^\n]*/g, ' ');
}

function typedReceivers(text, typeSource) {
  const names = new Set();
  const typeRe = new RegExp(`\\b(?:${typeSource})\\b`, 'g');
  let typeMatch;
  while ((typeMatch = typeRe.exec(text))) names.add(typeMatch[0]);
  const receiverRe = new RegExp(
    `\\b([A-Za-z_][A-Za-z0-9_]*)\\s*(?::=|:(?!=)|=)\\s*(${typeSource})\\b`,
    'g',
  );
  let receiver;
  while ((receiver = receiverRe.exec(text))) names.add(receiver[1]);
  return names;
}

function methodCalls(text, method, names) {
  const re = new RegExp(`\\b([A-Za-z_][A-Za-z0-9_]*)\\s*\\.\\s*${method}\\s*(?:\\[|\\()`, 'g');
  const hits = [];
  let match;
  while ((match = re.exec(text))) {
    if (!names || names.has(match[1])) hits.push({ receiver: match[1], index: match.index, method });
  }
  return hits;
}

/**
 * Hits in Verse source. Empty unless TeleportTo and AssignDriver share one
 * sports-car or vehicle spawner in this file, or TeleportTo is on a
 * fort_vehicle in the same file as AssignDriver. Comments and strings are ignored.
 */
export function sportsCarSpawnerTeleportHits(source) {
  const text = verseCode(source);
  const hits = [];
  const spawners = typedReceivers(text, SPAWNER_TYPE);
  const teleports = methodCalls(text, 'TeleportTo', spawners);
  const drivers = methodCalls(text, 'AssignDriver', spawners);
  const driverNames = new Set(drivers.map((hit) => hit.receiver));
  const seenSpawners = new Set();
  for (const teleport of teleports) {
    if (!driverNames.has(teleport.receiver) || seenSpawners.has(teleport.receiver)) continue;
    seenSpawners.add(teleport.receiver);
    hits.push({ receiver: teleport.receiver, scope: 'file', kind: 'spawner' });
  }
  const vehicleTeleports = methodCalls(text, 'TeleportTo', typedReceivers(text, 'fort_vehicle'));
  const assigns = methodCalls(text, 'AssignDriver', null);
  if (vehicleTeleports.length && assigns.length) {
    const seenVehicles = new Set();
    for (const teleport of vehicleTeleports) {
      if (seenVehicles.has(teleport.receiver)) continue;
      seenVehicles.add(teleport.receiver);
      hits.push({ receiver: teleport.receiver, scope: 'file', kind: 'fort_vehicle' });
    }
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
    signals: hits.map((hit) => `${hit.kind}:${hit.receiver}`),
  };
}

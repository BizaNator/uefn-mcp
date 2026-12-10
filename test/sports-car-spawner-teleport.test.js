import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SPORTS_CAR_SPAWNER_TELEPORT_HINT,
  SPORTS_CAR_SPAWNER_TELEPORT_ID,
  SPORTS_CAR_SPAWNER_TELEPORT_SKILL,
  sportsCarSpawnerTeleportHits,
  sportsCarSpawnerTeleportWarning,
} from '../src/sports-car-spawner-teleport.js';
import { scanExperimentalRelease, warningsInVerse } from '../src/experimental-release-warnings.js';
import { projectPreflight } from '../src/project-preflight.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ASK = /ask the user|tell the user|wait for the user/i;

const BOTH = `using { /Fortnite.com/Devices }

race_pad := class(creative_device):
    @editable
    Car : vehicle_spawner_sports_car_device = vehicle_spawner_sports_car_device{}

    Start(Agent : agent) : void =
        Car.TeleportTo[SpawnMarker.GetTransform().Translation, SpawnMarker.GetTransform().Rotation]
        Car.AssignDriver(Agent)
`;

const SPLIT_FUNCTIONS = `Car : vehicle_spawner_sports_car_device = vehicle_spawner_sports_car_device{}

Move() : void =
    Car.TeleportTo[NextMark]

Seat(Agent : agent) : void =
    Car.AssignDriver(Agent)
`;

const FORUM_TYPE = `sports_car_spawner_device.TeleportTo()
sports_car_spawner_device.AssignDriver()
`;

const BIKE = `Bike : vehicle_spawner_sportbike_device = vehicle_spawner_sportbike_device{}
Bike.TeleportTo[Grid]
Bike.AssignDriver(Rider)
`;

describe('sports car spawner TeleportTo then AssignDriver', () => {
  it('flags the pattern in one function, across functions in the file, and on the type name', () => {
    const same = sportsCarSpawnerTeleportHits(BOTH);
    assert.ok(same.some((hit) => hit.receiver === 'Car' && hit.scope === 'file'));
    const split = sportsCarSpawnerTeleportHits(SPLIT_FUNCTIONS);
    assert.ok(split.some((hit) => hit.receiver === 'Car'));
    const forum = sportsCarSpawnerTeleportHits(FORUM_TYPE);
    assert.ok(forum.some((hit) => hit.receiver === 'sports_car_spawner_device'));
    const bike = sportsCarSpawnerTeleportHits(BIKE);
    assert.ok(bike.some((hit) => hit.receiver === 'Bike'));
    assert.ok(sportsCarSpawnerTeleportHits(
      'Sedan : vehicle_spawner_sedan_device = vehicle_spawner_sedan_device{}\nSedan.TeleportTo(Spot)\nSedan.AssignDriver(Driver)\n',
    ).some((hit) => hit.receiver === 'Sedan'));
  });

  it('flags fort_vehicle.TeleportTo in the same file as AssignDriver', () => {
    const spawned = `Car : vehicle_spawner_sports_car_device = vehicle_spawner_sports_car_device{}
Ride : fort_vehicle = fort_vehicle{}
Ride.TeleportTo[Grid]
Car.AssignDriver(Agent)
`;
    const hits = sportsCarSpawnerTeleportHits(spawned);
    assert.ok(hits.some((hit) => hit.kind === 'fort_vehicle' && hit.receiver === 'Ride'));
    assert.ok(sportsCarSpawnerTeleportHits(
      'fort_vehicle.TeleportTo()\nSpawner.AssignDriver(Agent)\n',
    ).some((hit) => hit.kind === 'fort_vehicle' && hit.receiver === 'fort_vehicle'));
    assert.deepEqual(sportsCarSpawnerTeleportHits(
      'Ride : fort_vehicle = fort_vehicle{}\nRide.TeleportTo[Grid]\n',
    ), []);
    assert.deepEqual(sportsCarSpawnerTeleportHits(
      '<# Ride : fort_vehicle = fort_vehicle{}\nRide.TeleportTo[Grid]\nCar.AssignDriver(Agent) #>\n',
    ), []);
  });

  it('does not flag TeleportTo alone, AssignDriver alone, or unrelated code', () => {
    const typed = 'Car : vehicle_spawner_sports_car_device = vehicle_spawner_sports_car_device{}\n';
    assert.deepEqual(sportsCarSpawnerTeleportHits(`${typed}Car.TeleportTo[Spawn]\n`), []);
    assert.deepEqual(sportsCarSpawnerTeleportHits(`${typed}Car.AssignDriver(Agent)\n`), []);
    assert.deepEqual(sportsCarSpawnerTeleportHits(
      'Player.TeleportTo[Spawn]\nNpc.AssignDriver(Agent)\nProp.TeleportTo(Spot)\n',
    ), []);
    assert.deepEqual(sportsCarSpawnerTeleportHits(
      `${typed}Player.TeleportTo[Spawn]\nCar.AssignDriver(Agent)\n`,
    ), []);
    assert.deepEqual(sportsCarSpawnerTeleportHits(
      `${typed}Car.TeleportTo[Spawn]\nOther.AssignDriver(Agent)\n`,
    ), []);
    assert.deepEqual(sportsCarSpawnerTeleportHits(
      `<# ${typed}Car.TeleportTo[Spawn]\nCar.AssignDriver(Agent) #>\n`,
    ), []);
    assert.deepEqual(sportsCarSpawnerTeleportHits(
      `${typed}Print("Car.TeleportTo[Spawn] Car.AssignDriver(Agent)")\n`,
    ), []);
    assert.deepEqual(sportsCarSpawnerTeleportHits(
      `${typed}# Car.TeleportTo[Spawn]\nCar.AssignDriver(Agent)\n`,
    ), []);
    assert.deepEqual(sportsCarSpawnerTeleportHits('Print("hello")\n'), []);
  });

  it('warns without changing pass or fail', async () => {
    const warning = sportsCarSpawnerTeleportWarning(BOTH, 'Content/Verse/race.verse');
    assert.equal(warning.id, SPORTS_CAR_SPAWNER_TELEPORT_ID);
    assert.equal(warning.blocks, false);
    assert.equal(warning.severity, 'warning');
    assert.equal(warning.ticket, null);
    assert.equal(warning.status, 'Unconfirmed');
    assert.equal(warning.skill, SPORTS_CAR_SPAWNER_TELEPORT_SKILL);
    assert.equal(warning.message, SPORTS_CAR_SPAWNER_TELEPORT_HINT);
    assert.match(warning.message, /no FORT number/);
    assert.match(warning.message, /Unconfirmed/);
    assert.match(warning.message, /get_skill\('uefn-level-scripting'\)/);
    assert.match(warning.message, /sports-car-teleport/);
    assert.match(warning.message, /vehicle-spawner-teleport/);
    assert.match(warning.message, /assign-driver/);
    assert.match(warning.message, /fort_vehicle/);
    assert.doesNotMatch(warning.message, /uefn-scene-graph-vehicles/);
    assert.match(warning.message, /does not change pass or fail/);
    assert.doesNotMatch(warning.message, ASK);
    assert.equal(warningsInVerse(BOTH, 'Content/Verse/race.verse')[0].blocks, false);
    assert.deepEqual(warningsInVerse(
      'Car : vehicle_spawner_sports_car_device = vehicle_spawner_sports_car_device{}\nCar.TeleportTo[Spawn]\n',
      'Content/Verse/move.verse',
    ), []);

    const dir = await mkdtemp(join(tmpdir(), 'sports-car-teleport-'));
    try {
      await mkdir(join(dir, 'Content', 'Verse'), { recursive: true });
      await writeFile(join(dir, 'Island.uefnproject'), '{}\n');
      await writeFile(join(dir, 'Content', 'main.verse'), 'hello\n');
      await writeFile(join(dir, 'Content', 'Verse', 'race.verse'), BOTH);
      const scanned = await scanExperimentalRelease(dir);
      assert.equal(scanned.ok, true);
      assert.equal(scanned.blocks, false);
      const scannedHit = scanned.warnings.find((warning) => warning.id === SPORTS_CAR_SPAWNER_TELEPORT_ID);
      assert.ok(scannedHit);
      assert.equal(scannedHit.blocks, false);
      const preflight = await projectPreflight({ projectPath: dir, files: ['Content/main.verse'] }, {
        runCommand: async () => { throw new Error('unavailable'); },
      });
      assert.equal(preflight.ok, true);
      assert.equal(preflight.experimentalRelease.blocks, false);
      const preflightHit = preflight.warnings.find((warning) => warning.id === SPORTS_CAR_SPAWNER_TELEPORT_ID);
      assert.ok(preflightHit);
      assert.equal(preflightHit.blocks, false);
      assert.doesNotMatch(preflightHit.message, ASK);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the detector in one module', async () => {
    assert.match(SPORTS_CAR_SPAWNER_TELEPORT_HINT, /get_skill\('uefn-level-scripting'\)/);
    assert.equal(SPORTS_CAR_SPAWNER_TELEPORT_SKILL, 'uefn-level-scripting');
    const marker = 'sports_car_spawner_teleport_assign_driver';
    async function walk(dir, out = []) {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path, out);
        else if (entry.isFile() && entry.name.endsWith('.js')) out.push(path);
      }
      return out;
    }
    const owners = [];
    for (const path of await walk(join(ROOT, 'src'))) {
      const text = await readFile(path, 'utf8');
      if (text.includes(marker)) owners.push(path.slice(ROOT.length));
    }
    assert.deepEqual(owners, [join(ROOT, 'src/sports-car-spawner-teleport.js').slice(ROOT.length)]);
  });
});

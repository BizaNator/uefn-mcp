import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { lintVerse, NPC_SPAWNER_COUNT_ID, NPC_SPAWNER_COUNT_MESSAGE } from '../src/verse-lint.js';
import { warningsInVerse } from '../src/experimental-release-warnings.js';
import { projectPreflight } from '../src/project-preflight.js';

const COUNT_FROM_SPAWN = `using { /Fortnite.com/Devices }

room_device := class(creative_device):
    @editable
    Spawner : npc_spawner_device = npc_spawner_device{}
    var Alive : int = 0

    OnBegin<override>()<suspends>:void =
        Spawner.SpawnedEvent.Subscribe(OnSpawned)

    OnSpawned(Agent:agent):void =
        set Alive += 1

    OnEliminated(Agent:agent):void =
        set Alive -= 1
`;

const ELIMINATION_COUNT = `using { /Fortnite.com/Devices }

room_device := class(creative_device):
    @editable
    Spawner : npc_spawner_device = npc_spawner_device{}
    var Kills : int = 0

    OnBegin<override>()<suspends>:void =
        Spawner.SpawnedEvent.Subscribe(PlaySpawnFX)

    PlaySpawnFX(Agent:agent):void =
        Print("spawned")

    OnEliminated(Agent:agent):void =
        set Kills += 1
        if (Kills = RoomSize):
            OpenDoor()
`;

const PROP_SPAWNER = `using { /Fortnite.com/Devices }

marker_device := class(creative_device):
    @editable
    Spawner : prop_spawner_device = prop_spawner_device{}
    var Kills : int = 0

    OnBegin<override>()<suspends>:void =
        Spawner.SpawnedEvent.Subscribe(OnSpawned)

    OnSpawned(Agent:agent):void =
        set Kills += 1
`;

describe('NPC spawner SpawnedEvent lint (FORT-1198910)', () => {
  it('warns when a kill or room-clear count hangs off the NPC spawner SpawnedEvent', () => {
    const hits = lintVerse(COUNT_FROM_SPAWN, 'Content/Verse/room_device.verse');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].id, NPC_SPAWNER_COUNT_ID);
    assert.equal(hits[0].severity, 'warning');
    assert.equal(hits[0].blocks, false);
    assert.equal(hits[0].line, 9);
    assert.equal(hits[0].ticket, 'FORT-1198910');
    assert.equal(hits[0].status, 'Unconfirmed');
    assert.equal(hits[0].message, NPC_SPAWNER_COUNT_MESSAGE);
    assert.match(hits[0].message, /Count eliminations instead/);
    assert.match(hits[0].message, /get_skill\('uefn-level-scripting'\)/);
    assert.doesNotMatch(hits[0].message, /ask the user|wait for the user/i);

    const remaining = COUNT_FROM_SPAWN.replace('set Alive += 1', 'set Remaining -= 1');
    assert.equal(lintVerse(remaining, 'Content/Verse/room_device.verse')[0].id, NPC_SPAWNER_COUNT_ID);
    const room = COUNT_FROM_SPAWN.replace('set Alive += 1', 'set RoomClear = RoomClear + 1');
    assert.equal(lintVerse(room, 'Content/Verse/room_device.verse').length, 1);
  });

  it('allows elimination counting and a SpawnedEvent that does not count', () => {
    assert.deepEqual(lintVerse(ELIMINATION_COUNT, 'Content/Verse/room_device.verse'), []);
  });

  it('ignores another spawner device and comments', () => {
    assert.deepEqual(lintVerse(PROP_SPAWNER, 'Content/Verse/marker_device.verse'), []);
    const commented = `<#\n${COUNT_FROM_SPAWN}\n#>\nmarker_device := class(creative_device):\n`;
    assert.deepEqual(lintVerse(commented, 'Content/Verse/note.verse'), []);
  });

  it('the existing verse warning scan reports the lint and preflight stays ok', async () => {
    const scanned = warningsInVerse(COUNT_FROM_SPAWN, 'Content/Verse/room_device.verse');
    assert.equal(scanned[0].id, NPC_SPAWNER_COUNT_ID);
    assert.equal(scanned[0].blocks, false);
    const dir = await mkdtemp(join(tmpdir(), 'verse-lint-'));
    try {
      await mkdir(join(dir, 'Content', 'Verse'), { recursive: true });
      await writeFile(join(dir, 'Content', 'Verse', 'room_device.verse'), COUNT_FROM_SPAWN);
      const result = await projectPreflight({ projectPath: dir, files: ['Content/Verse/room_device.verse'] }, {
        runCommand: async () => { throw new Error('unavailable'); },
      });
      assert.equal(result.ok, true);
      assert.equal(result.experimentalRelease.blocks, false);
      const hit = result.warnings.find((warning) => warning.id === NPC_SPAWNER_COUNT_ID);
      assert.ok(hit);
      assert.equal(hit.severity, 'warning');
      assert.equal(hit.blocks, false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FORT_CHARACTER_ENTITY_PARENT_OPS,
  FORT_CHARACTER_ENTITY_RELEVANCY_HINT,
  FORT_CHARACTER_ENTITY_RELEVANCY_ID,
  FORT_CHARACTER_ENTITY_TICKET,
  fortCharacterEntityRelevancyHits,
  fortCharacterEntityRelevancyWarning,
} from '../src/fort-character-entity-relevancy.js';
import { scanExperimentalRelease, warningsInVerse } from '../src/experimental-release-warnings.js';
import { projectPreflight } from '../src/project-preflight.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ASK = /ask the user|tell the user|wait for the user/i;

const CHAIN = `var Player : fort_character = Agent.GetFortCharacter[]
Player.GetEntity[].AddEntities(array{Hat})
`;

const ARGUMENT = `if (Player := Agent.GetFortCharacter[]):
    Hat.SetParent(Player.GetEntity[])
`;

describe('FORT-1204097 fort_character GetEntity children', () => {
  it('flags GetEntity[] parenting and skips unrelated entity code', () => {
    const chain = fortCharacterEntityRelevancyHits(CHAIN);
    assert.ok(chain.some((hit) => hit.via === 'chain' && hit.op === 'AddEntities'));
    const argument = fortCharacterEntityRelevancyHits(ARGUMENT);
    assert.ok(argument.some((hit) => hit.via === 'argument' && hit.op === 'SetParent'));
    assert.ok(fortCharacterEntityRelevancyHits(
      'var Player : fort_character = Agent.GetFortCharacter[]\nPlayer.GetEntity[]\n    .SetParent(Anchor)\n',
    ).some((hit) => hit.op === 'SetParent'));
    assert.ok(fortCharacterEntityRelevancyHits(
      'var Player : fort_character = Agent.GetFortCharacter[]\nPlayer.GetEntity[].AddEntity(Hat)\n',
    ).some((hit) => hit.op === 'AddEntity'));

    assert.deepEqual(fortCharacterEntityRelevancyHits(
      'Sim.AddEntities(array{Prop})\nChild.SetParent(Root)\nWidget.GetComponent[]\n',
    ), []);
    assert.deepEqual(fortCharacterEntityRelevancyHits(
      'var Player : fort_character = Agent.GetFortCharacter[]\nRoot.AddEntities(array{Prop})\nChild.SetParent(Root)\n',
    ), []);
    assert.deepEqual(fortCharacterEntityRelevancyHits(
      'Other.GetEntity[].AddEntities(array{Hat})\n',
    ), []);
    assert.deepEqual(fortCharacterEntityRelevancyHits(
      'var Player : fort_character = Agent.GetFortCharacter[]\nPlayer.GetEntity[]\nPrint("still")\n',
    ), []);
    assert.deepEqual(fortCharacterEntityRelevancyHits(
      '<# var Player : fort_character = Agent.GetFortCharacter[]\nPlayer.GetEntity[].AddEntities(array{Hat}) #>\n',
    ), []);
    assert.deepEqual(fortCharacterEntityRelevancyHits(
      'var Player : fort_character = Agent.GetFortCharacter[]\nPrint("Player.GetEntity[].AddEntities(array{Hat})")\n',
    ), []);
  });

  it('warns without changing pass or fail', async () => {
    const warning = fortCharacterEntityRelevancyWarning(CHAIN, 'Content/Verse/hat.verse');
    assert.equal(warning.id, FORT_CHARACTER_ENTITY_RELEVANCY_ID);
    assert.equal(warning.blocks, false);
    assert.equal(warning.severity, 'warning');
    assert.equal(warning.ticket, FORT_CHARACTER_ENTITY_TICKET);
    assert.equal(warning.status, 'Unconfirmed');
    assert.equal(warning.skill, 'uefn-scene-graph-kits');
    assert.match(warning.message, /FORT-1204097/);
    assert.match(warning.message, /Unconfirmed/);
    assert.match(warning.message, /get_skill\('uefn-scene-graph-kits'\)/);
    assert.match(warning.message, /child of get_skill\('uefn-scene-building'\)/);
    assert.match(warning.message, /does not change pass or fail/);
    assert.doesNotMatch(warning.message, ASK);
    assert.equal(warningsInVerse(CHAIN, 'Content/Verse/hat.verse')[0].blocks, false);
    assert.deepEqual(warningsInVerse('Root.AddEntities(array{Prop})', 'Content/Verse/plain.verse'), []);

    const dir = await mkdtemp(join(tmpdir(), 'fort-1204097-'));
    try {
      await mkdir(join(dir, 'Content', 'Verse'), { recursive: true });
      await writeFile(join(dir, 'Island.uefnproject'), '{}\n');
      await writeFile(join(dir, 'Content', 'main.verse'), 'hello\n');
      await writeFile(join(dir, 'Content', 'Verse', 'hat.verse'), CHAIN);
      const scanned = await scanExperimentalRelease(dir);
      assert.equal(scanned.ok, true);
      assert.equal(scanned.blocks, false);
      const scannedHit = scanned.warnings.find((warning) => warning.id === FORT_CHARACTER_ENTITY_RELEVANCY_ID);
      assert.ok(scannedHit);
      assert.equal(scannedHit.blocks, false);
      const preflight = await projectPreflight({ projectPath: dir, files: ['Content/main.verse'] }, {
        runCommand: async () => { throw new Error('unavailable'); },
      });
      assert.equal(preflight.ok, true);
      assert.equal(preflight.experimentalRelease.blocks, false);
      const preflightHit = preflight.warnings.find((warning) => warning.id === FORT_CHARACTER_ENTITY_RELEVANCY_ID);
      assert.ok(preflightHit);
      assert.equal(preflightHit.blocks, false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the detector in one module', async () => {
    assert.deepEqual(FORT_CHARACTER_ENTITY_PARENT_OPS, ['AddEntities', 'AddEntity', 'SetParent']);
    assert.match(FORT_CHARACTER_ENTITY_RELEVANCY_HINT, /FORT-1204097/);
    const marker = 'GetEntity\\s*\\[\\s*\\]';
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
    assert.deepEqual(owners, [join(ROOT, 'src/fort-character-entity-relevancy.js').slice(ROOT.length)]);
  });
});

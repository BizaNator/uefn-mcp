import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { scanExperimentalRelease, warningsInVerse, controlRigVersePaths } from '../src/experimental-release-warnings.js';
import { projectPreflight } from '../src/project-preflight.js';

describe('43.10 experimental release warnings', () => {
  it('warns on Enable Control Rigs in Verse and ignores an off switch', () => {
    const on = controlRigVersePaths({ experimental: { verse: { bEnableControlRigsInVerse: true } } });
    assert.ok(on.some((path) => path.includes('bEnableControlRigsInVerse')));
    assert.deepEqual(controlRigVersePaths({ experimental: { verse: { bEnableControlRigsInVerse: false } } }), []);
    assert.deepEqual(controlRigVersePaths({ dataSets: { experimental: { toolsets: { bEnableToolsetsForProject: true } } } }), []);
  });

  it('warns on Perception and Loot Pool use and skips the older perception device', () => {
    const perception = warningsInVerse('using { /Verse.org/SceneGraph }\nSight := sight_detector{}', 'Content/Verse/sense.verse');
    assert.equal(perception[0].id, 'perception_experimental_43_10');
    assert.equal(perception[0].blocks, false);
    assert.match(perception[0].message, /cannot publish yet/);
    assert.match(perception[0].message, /get_skill\('uefn-scene-graph-perception'\)/);
    assert.match(perception[0].message, /child of get_skill\('uefn-scene-building'\)/);
    const loot = warningsInVerse('Drop := fort_loot_pool_chest{}', 'Content/Verse/drops.verse');
    assert.equal(loot[0].id, 'loot_pool_experimental_43_10');
    assert.equal(loot[0].blocks, false);
    assert.match(loot[0].message, /get_skill\('uefn-loot-pools'\)/);
    assert.match(loot[0].message, /alias loot-pool/);
    assert.match(loot[0].message, /child of get_skill\('uefn-inventory'\)/);
    assert.deepEqual(warningsInVerse('Look := perception_trigger_device{}', 'Content/Verse/old.verse'), []);
    assert.deepEqual(warningsInVerse('<# sight_detector and fort_loot_pool_chest #>', 'Content/Verse/note.verse'), []);
  });

  it('project_preflight keeps ok and attaches warnings', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'exp-43-'));
    try {
      await mkdir(join(dir, 'Content', 'Verse'), { recursive: true });
      await writeFile(join(dir, 'Island.uefnproject'), JSON.stringify({
        experimental: { verseControlRig: { bEnableControlRigsInVerse: true } },
      }));
      await writeFile(join(dir, 'Content', 'Verse', 'game.verse'), 'Hear := hearing_emitter{}\nPool := fort_loot_pool_ammo_box{}\n');
      await writeFile(join(dir, 'Content', 'main.verse'), 'hello');
      const result = await projectPreflight({ projectPath: dir, files: ['Content/main.verse'] }, {
        runCommand: async () => { throw new Error('unavailable'); },
        readFreeRam: () => 16 * 1024 * 1024 * 1024,
      });
      assert.equal(result.ok, true);
      assert.equal(result.experimentalRelease.blocks, false);
      const ids = result.warnings.map((warning) => warning.id).sort();
      assert.deepEqual(ids, ['control_rigs_in_verse_43_10', 'loot_pool_experimental_43_10', 'perception_experimental_43_10']);
      for (const warning of result.warnings) {
        assert.equal(warning.blocks, false);
        assert.equal(warning.severity, 'warning');
        assert.doesNotMatch(warning.message, /ask the user|tell the user|wait for the user/i);
      }
      const direct = await scanExperimentalRelease(dir);
      assert.equal(direct.blocks, false);
      assert.equal(direct.ok, true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('doctor warns and does not fail the run', () => {
    const doctor = readFileSync(new URL('../client/doctor.ps1', import.meta.url), 'utf8');
    const section = doctor.slice(doctor.indexOf('# BEGIN v43.10-experimental'), doctor.indexOf('# END v43.10-experimental'));
    assert.match(section, /experimental-release-warnings\.js/);
    assert.match(section, /Caution 'v43\.10'/);
    assert.doesNotMatch(section, /Fault 'v43\.10'/);
  });
});

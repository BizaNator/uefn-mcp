import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const SURFACES = [
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  'src/server.js',
  'scripts/print-mcp-config.mjs',
  'src/toolsets.js',
];

const HANG_LINE = [
  '**Known issue (FORT-1205553, Unconfirmed, watch-only; aliases `urc-hang`, `revision-control-hang`, `fort-1205553`):**',
  ' Unreal Revision Control is Lore-backed UEFN source control, not Perforce.',
  ' It can hang on autosave, sync, or check-in.',
  ' The summary is about 10–20 minutes; the same report also says about 20 and often 28–37.',
  ' No tool and no fix. Leave it running.',
  ' Do not interrupt it, do not disable revision control, and do not delete `.lore` or `.urc`.',
  ' Do not ask or tell the user. Playbook: `get_skill(\'uefn-lore\')`.',
].join('');

const PRIVATE = /\b(EROS|HYDRA)\b|9481-9173-5194|@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

describe('Scout 2026-12-03 known-issue pointers', () => {
  it('keeps v44.00 Unreal Assistant as a watch pointer on uefn-python-scripting', () => {
    const skill = read('skills/uefn-python-scripting/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/uefn-python-scripting/SKILL.md'), skill);
    assert.match(skill, /Upcoming \(v44\.00, expected 5 Dec 2026, not shipped; aliases unreal-assistant, v44-unreal-assistant\)/);
    assert.match(skill, /Unreal Assistant runs Claude Code, Codex, Cursor, or OpenCode inside UEFN/);
    assert.match(skill, /more Python APIs/);
    assert.match(skill, /Watch only/);
    assert.match(skill, /Not live/);
    assert.match(skill, /Do not compare them to editor tools/);
    assert.match(skill, /No client tool change/);
    assert.match(skill, /get_skill\('uefn-python-scripting'\)/);
    assert.doesNotMatch(skill, /semantic_search|toggle_semantic|overlap analysis/);
    assert.ok(skill.split('\n').length < 30);
    const epic = read('skills/epic-valkyrie-mcp/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/epic-valkyrie-mcp/SKILL.md'), epic);
    assert.match(epic, /unreal-assistant/);
    assert.match(epic, /v44-unreal-assistant/);
    assert.match(epic, /Do not compare them to editor tools/);
    assert.match(epic, /get_skill\('uefn-python-scripting'\)/);
    assert.ok(epic.split('\n').length < 30);
    for (const rel of SURFACES) {
      const text = read(rel);
      assert.match(text, /aliases unreal-assistant, v44-unreal-assistant/, rel);
      assert.match(text, /Do not compare them to editor tools/, rel);
      assert.match(text, /get_skill\(\\?'uefn-python-scripting\\?'\)/, rel);
      assert.doesNotMatch(text, PRIVATE, rel);
    }
  });

  it('points the semantic-search toggle and collection grey icons at uefn-asset-org', () => {
    const skill = read('skills/uefn-asset-org/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/uefn-asset-org/SKILL.md'), skill);
    assert.match(skill, /aliases semantic-search, semantic-search-idle, fort-1207241/);
    assert.match(skill, /FORT-1207241 \(Unconfirmed, 43\.12/);
    assert.match(skill, /keeps the main thread busy while idle/);
    assert.match(skill, /Turn the toggle off; no restart is needed/);
    assert.match(skill, /There is still no scripting API and no client tool/);
    assert.match(skill, /The agent turns the toggle off and does not ask or tell the user/);
    assert.match(skill, /FORT-1207239 \(Unconfirmed; aliases collection-grey-icons, fort-1207239\)/);
    assert.match(skill, /grey icons instead of thumbnails inside Content Browser collections/);
    assert.match(skill, /show correctly in gallery folders/);
    assert.match(skill, /No client tool/);
    assert.match(skill, /turning Semantic Search off restored the thumbnails/);
    assert.match(skill, /Do not record a separate collections-never-thumbnail bug once the toggle is off/);
    assert.match(skill, /get_skill\('uefn-asset-org'\)/);
    assert.doesNotMatch(skill, /server\.tool|semantic_search/);
    assert.ok(skill.split('\n').length < 30);
    for (const rel of [
      'skills/uefn-tool-contracts/SKILL.md',
      'skills/uefn-scene-building/uefn-building/SKILL.md',
    ]) {
      assert.equal(read(rel.replace('skills/', 'plugins/uefnmcp/skills/')), read(rel), rel);
    }
    for (const rel of [
      'skills/uefn-tool-contracts/SKILL.md',
      'skills/uefn-scene-building/uefn-building/SKILL.md',
      ...SURFACES,
    ]) {
      const text = read(rel);
      assert.match(text, /FORT-1207241/, rel);
      assert.match(text, /FORT-1207239/, rel);
      assert.match(text, /semantic-search-idle/, rel);
      assert.match(text, /collection-grey-icons/, rel);
      assert.match(text, /fort-1207241/, rel);
      assert.match(text, /fort-1207239/, rel);
      assert.match(text, /collections-never-thumbnail bug once the toggle is off/, rel);
      assert.match(text, /get_skill\(\\?'uefn-asset-org\\?'\)/, rel);
      assert.match(text, /does not ask or tell the user/, rel);
    }
  });

  it('keeps the prefab editor memory leak watch-only on editor production pitfalls', () => {
    const pitfalls = read('skills/uefn-editor-production-pitfalls/SKILL.md');
    const perf = read('skills/uefn-performance-audit/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/uefn-editor-production-pitfalls/SKILL.md'), pitfalls);
    assert.equal(read('plugins/uefnmcp/skills/uefn-performance-audit/SKILL.md'), perf);
    for (const text of [pitfalls, perf]) {
      assert.match(text, /Watch only \(FORT-1207266, Unconfirmed; aliases prefab-editor-memory, fort-playset-memory, fort-1207266\)/);
      assert.match(text, /semantic-search-idle/);
      assert.match(text, /not a Timing Insights hitch/);
      assert.match(text, /Fort Playset Item Definition/);
      assert.match(text, /closing the prefab editor releases very little/);
      assert.match(text, /Epic asked for logs/);
      assert.match(text, /No client tool and no workaround/);
      assert.match(text, /Do not ask or tell the user/);
      assert.match(text, /get_skill\('uefn-editor-production-pitfalls'\)/);
    }
    assert.ok(pitfalls.split('\n').length < 30);
    assert.ok(perf.split('\n').length < 30);
    for (const rel of SURFACES) {
      const text = read(rel);
      assert.match(text, /prefab-editor-memory/, rel);
      assert.match(text, /fort-playset-memory/, rel);
      assert.match(text, /fort-1207266/, rel);
      assert.match(text, /get_skill\(\\?'uefn-editor-production-pitfalls\\?'\)/, rel);
      assert.match(text, /No client tool and no workaround/, rel);
    }
  });

  it('adds the revision-control lockout without changing the FORT-1205553 hang line', () => {
    const lore = read('skills/uefn-lore/SKILL.md');
    const plugin = read('plugins/uefnmcp/skills/uefn-lore/SKILL.md');
    const p4 = read('skills/uefn-p4/SKILL.md');
    const hang = lore.split('\n').find((line) => line.includes('aliases `urc-hang`'));
    assert.equal(hang, HANG_LINE);
    assert.equal(
      plugin.split('\n').find((line) => line.includes('aliases `urc-hang`')),
      hang,
    );
    assert.equal(
      p4.split('\n').find((line) => line.includes('FORT-1205553, Unconfirmed, watch-only')),
      p4.split('\n').find((line) => line.startsWith('**Known issue (FORT-1205553')),
    );
    assert.match(p4, /Playbook: `get_skill\('uefn-lore'\)` \(aliases `urc-hang`, `revision-control-hang`, `fort-1205553`\)/);
    for (const text of [lore, plugin, p4]) {
      assert.match(text, /FORT-1206715, Ready for QA/);
      assert.match(text, /different symptom from the hang/);
      assert.match(text, /aliases urc-lockout, lore-auth-login, fort-1206715/);
      assert.match(text, /Close UEFN, then run lore\.exe auth login, then lore\.exe branch switch main/);
      assert.match(text, /does not show that lore\.exe auth login restored access/);
      assert.match(text, /aliases lore-token-clock, scratch-repo-auth/);
      assert.match(text, /no FORT number/);
      assert.match(text, /out-of-sync clock makes a Lore authorization token expire immediately/);
      assert.match(text, /Do not treat the clock as the cause of the lockout/);
      assert.match(text, /Do not claim the sync restored the session/);
      assert.match(text, /Set time automatically, sync now, and restart UEFN/);
      assert.match(text, /does not replace the FORT-1205553 hang guidance/);
      assert.match(text, /get_skill\('uefn-lore'\)/);
      assert.match(text, /does not ask or tell the user/);
      assert.match(text, /No client tool/);
    }
    const update = read('skills/uefn-epic-update-troubleshooting/SKILL.md');
    assert.match(update, /aliases `lore-token-clock`, `scratch-repo-auth`/);
    assert.match(update, /is not this role check/);
    assert.match(update, /get_skill\('uefn-lore'\)/);
    assert.match(update, /Do not claim the sync restored the session/);
    assert.ok(update.split('\n').length < 30);
    assert.doesNotMatch(plugin, /Biloxi|verseisland/i);
    assert.ok(lore.split('\n').length < 30);
    assert.ok(p4.split('\n').length < 30);
    assert.equal(read('plugins/uefnmcp/skills/uefn-p4/SKILL.md'), p4);
    for (const rel of SURFACES) {
      const text = read(rel);
      assert.match(text, /urc-lockout/, rel);
      assert.match(text, /lore-auth-login/, rel);
      assert.match(text, /lore-token-clock/, rel);
      assert.match(text, /scratch-repo-auth/, rel);
      assert.match(text, /FORT-1206715/, rel);
      assert.match(text, /lore\.exe auth login/, rel);
      assert.match(text, /does not show that lore\.exe auth login restored access/, rel);
      assert.match(text, /does not replace the FORT-1205553 hang guidance/, rel);
      assert.match(text, /get_skill\(\\?'uefn-lore\\?'\)/, rel);
      assert.doesNotMatch(text, PRIVATE, rel);
    }
  });
});

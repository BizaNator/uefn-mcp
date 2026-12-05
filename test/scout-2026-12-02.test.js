import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const ASK = /ask the user|tell the user|wait for the user/i;
const PRIVATE = /[A-Za-z]:\\|GameDev|CityOfBrains/;

const HEARTBEAT = /Private-version publish fails Verse validation with `?errors\.com\.epicgames\.cookplugin\.heartbeattimeout`? every time, even with no Verse errors in the editor \(FORT-1206359, Unconfirmed, escalated by Epic\)\. Epic-side cook\/validation backend failure\. Not caused by Verse code\. Retry once and record the evidence\. Do not edit Verse\. Details: `?get_skill\(\\?'uefn-creator-publishing\\?'\)`? and `?get_skill\(\\?'uefn-epic-update-troubleshooting\\?'\)`?/;
const ELIMINATION = /Unticking Show Elimination Feed still shows joined and guard-eliminated messages \(FORT-1206377, Unconfirmed\)\. No workaround is documented\. Do not invent one\. Details: `?get_skill\(\\?'UI\\?'\)`? and `?get_skill\(\\?'uefn-epic-update-troubleshooting\\?'\)`?/;
const LIGHT = /Watch only: a custom Light Function on the Day Sequence Sun does not show in game \(no FORT ticket; forum 2875613\)\. Do not invent a workaround\. Details: `?get_skill\(\\?'uefn-day-sequence\\?'\)`?/;

const LOOKUP = [
  'AGENTS.md',
  'CLAUDE.md',
  'src/server.js',
  'src/toolsets.js',
  'scripts/print-mcp-config.mjs',
];

function window(text, start) {
  const at = text.indexOf(start);
  assert.ok(at >= 0, start);
  return text.slice(at, at + 900);
}

describe('Scout 2026-12-02 known-issue pointers', () => {
  it('classifies FORT-1206359 as an Epic cook/validation backend failure', () => {
    const publishing = read('skills/uefn-creator-publishing/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/uefn-creator-publishing/SKILL.md'), publishing);
    assert.match(publishing, HEARTBEAT);
    assert.match(publishing, /No CLIENT publish/);
    assert.doesNotMatch(window(publishing, 'Private-version publish fails'), ASK);
    assert.doesNotMatch(window(publishing, 'Private-version publish fails'), PRIVATE);
    assert.ok(publishing.split('\n').length < 30);
    const update = read('skills/uefn-epic-update-troubleshooting/SKILL.md');
    const plugin = read('plugins/uefnmcp/skills/uefn-epic-update-troubleshooting/SKILL.md');
    assert.match(update, HEARTBEAT);
    assert.match(plugin, HEARTBEAT);
    assert.doesNotMatch(plugin, /\.\.\/\.\.\/docs\//);
    assert.doesNotMatch(window(update, 'Private-version publish fails'), ASK);
    assert.ok(update.split('\n').length < 30);
    assert.ok(plugin.split('\n').length < 30);
    for (const rel of LOOKUP) {
      const text = read(rel);
      const hit = window(text, 'Private-version publish fails Verse validation');
      assert.match(hit, HEARTBEAT, rel);
      assert.match(hit, /FORT-1206359/, rel);
      assert.doesNotMatch(hit, ASK, rel);
      assert.doesNotMatch(hit, PRIVATE, rel);
    }
  });

  it('points FORT-1206377 at the hosted UI and update skills with no invented workaround', () => {
    const ui = read('skills/UI/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/UI/SKILL.md'), ui);
    assert.match(ui, ELIMINATION);
    assert.match(ui, /FORT-1206377/);
    assert.match(ui, /No workaround is documented/);
    assert.match(ui, /Do not invent one/);
    assert.doesNotMatch(window(ui, 'Unticking Show Elimination Feed'), ASK);
    assert.ok(ui.split('\n').length < 32);
    for (const rel of [
      ...LOOKUP,
      'skills/uefn-epic-update-troubleshooting/SKILL.md',
      'plugins/uefnmcp/skills/uefn-epic-update-troubleshooting/SKILL.md',
      'skills/uefn-tool-contracts/SKILL.md',
      'plugins/uefnmcp/skills/uefn-tool-contracts/SKILL.md',
    ]) {
      const hit = window(read(rel), 'Unticking Show Elimination Feed');
      assert.match(hit, ELIMINATION, rel);
      assert.match(hit, /get_skill\(\\?'UI\\?'\)/, rel);
      assert.match(hit, /get_skill\(\\?'uefn-epic-update-troubleshooting\\?'\)/, rel);
      assert.doesNotMatch(hit, ASK, rel);
    }
  });

  it('keeps the Day Sequence Sun Light Function as a watch-only day-sequence pointer', () => {
    const day = read('skills/uefn-day-sequence/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/uefn-day-sequence/SKILL.md'), day);
    assert.match(day, LIGHT);
    assert.match(day, /no FORT ticket/);
    assert.match(day, /forum 2875613/);
    assert.match(day, /Do not invent a workaround/);
    assert.match(day, /get_skill\('uefn-day-sequence'\)/);
    assert.doesNotMatch(window(day, 'Watch only: a custom Light Function'), ASK);
    assert.doesNotMatch(day, /FORT-1206359|FORT-1206377/);
    assert.ok(day.split('\n').length < 30);
    const level = read('skills/uefn-level-scripting/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/uefn-level-scripting/SKILL.md'), level);
    assert.match(level, LIGHT);
    assert.match(level, /alias `day-sequence`/);
    assert.ok(level.split('\n').length < 30);
    for (const rel of [
      ...LOOKUP,
      'skills/uefn-epic-update-troubleshooting/SKILL.md',
      'skills/uefn-tool-contracts/SKILL.md',
      'plugins/uefnmcp/skills/uefn-tool-contracts/SKILL.md',
    ]) {
      const hit = window(read(rel), 'Watch only: a custom Light Function on the Day Sequence Sun');
      assert.match(hit, LIGHT, rel);
      assert.match(hit, /get_skill\(\\?'uefn-day-sequence\\?'\)/, rel);
      assert.doesNotMatch(hit, ASK, rel);
      assert.doesNotMatch(hit, PRIVATE, rel);
    }
  });
});

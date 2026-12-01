import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

describe('Scout 2026-11-30 known-issue pointers', () => {
  it('points the array-literal inference bug at uefn-verse-pitfalls and skips a local scan', () => {
    const pitfalls = read('skills/uefn-verse-pitfalls/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/uefn-verse-pitfalls/SKILL.md'), pitfalls);
    assert.match(pitfalls, /FORT-1204794/);
    assert.match(pitfalls, /Unconfirmed/);
    assert.match(pitfalls, /\[\]comparable/);
    assert.match(pitfalls, /\[\]any/);
    assert.match(pitfalls, /No local scan/);
    assert.match(pitfalls, /get_skill\('uefn-verse-pitfalls'\)/);
    assert.doesNotMatch(pitfalls, /ask the user|tell the user|wait for the user/i);
    assert.ok(pitfalls.split('\n').length < 30);
    const workflow = read('skills/verse-change-workflow/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/verse-change-workflow/SKILL.md'), workflow);
    assert.match(workflow, /FORT-1204794/);
    assert.match(workflow, /get_skill\('uefn-verse-pitfalls'\)/);
    for (const rel of ['AGENTS.md', 'CLAUDE.md', 'README.md', 'src/server.js', 'scripts/print-mcp-config.mjs', 'src/toolsets.js']) {
      const text = read(rel);
      assert.match(text, /FORT-1204794/, rel);
      assert.match(text, /No local scan/, rel);
      assert.match(text, /get_skill\('uefn-verse-pitfalls'\)/, rel);
    }
  });

  it('points the 43.11 portal false positive at creator publishing and keeps it warning-only', () => {
    const publishing = read('skills/uefn-creator-publishing/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/uefn-creator-publishing/SKILL.md'), publishing);
    assert.match(publishing, /43\.11/);
    assert.match(publishing, /Experimental editor setting\(s\)/);
    assert.match(publishing, /every Experimental Access option is off/);
    assert.match(publishing, /Leave the options unchanged/);
    assert.match(publishing, /does not change `ok`/);
    assert.match(publishing, /get_skill\('uefn-creator-publishing'\)/);
    assert.match(publishing, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.doesNotMatch(publishing, /ask the user|tell the user|wait for the user/i);
    assert.ok(publishing.split('\n').length < 30);
    for (const rel of ['AGENTS.md', 'CLAUDE.md', 'README.md', 'src/server.js', 'scripts/print-mcp-config.mjs', 'src/toolsets.js', 'src/playtest-tools.js']) {
      const text = read(rel);
      assert.match(text, /Experimental editor setting\(s\)/, rel);
      assert.match(text, /Leave (?:the|those|Experimental Access) options unchanged/, rel);
      assert.match(text, /get_skill\('uefn-creator-publishing'\)/, rel);
    }
  });

  it('keeps the Launch Session 0-byte upload as a watch-only pointer', () => {
    const update = read('skills/uefn-epic-update-troubleshooting/SKILL.md');
    const plugin = read('plugins/uefnmcp/skills/uefn-epic-update-troubleshooting/SKILL.md');
    assert.match(update, /\[Commit-Progress\] 0\/N bytes/);
    assert.match(update, /\[AwaitPushChanges\]/);
    assert.match(update, /Watch only \(one report\)/);
    assert.match(update, /No client tool/);
    assert.match(update, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.doesNotMatch(update, /ask the user|tell the user|wait for the user/i);
    assert.ok(update.split('\n').length < 30);
    assert.match(plugin, /\[Commit-Progress\] 0\/N bytes/);
    assert.match(plugin, /\[AwaitPushChanges\]/);
    assert.doesNotMatch(plugin, /\.\.\/\.\.\/docs\//);
    for (const rel of ['AGENTS.md', 'CLAUDE.md', 'README.md', 'src/server.js', 'scripts/print-mcp-config.mjs', 'src/toolsets.js']) {
      const text = read(rel);
      assert.match(text, /Commit-Progress/, rel);
      assert.match(text, /AwaitPushChanges/, rel);
      assert.match(text, /get_skill\('uefn-epic-update-troubleshooting'\)/, rel);
    }
  });
});

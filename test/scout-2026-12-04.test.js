import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const FORBIDDEN = /verse-lsp|compile broker|\bbiloxi\b|\bbizanator\b|\bcodewood\b|\binkbeard\b|\baweshucks\b|flamingo shores|\bEROS\b|\bHYDRA\b|tell the user/i;
const ASK = /ask the user|tell the user|wait for the user/i;

function linesWith(text, needle) {
  return text.split('\n').filter((line) => line.includes(needle));
}

describe('Scout 2026-12-04 client pointers', () => {
  it('points Unreal inspection aliases at epic-unreal-mcp without claiming this client mutates Blueprints', () => {
    const skill = read('skills/epic-unreal-mcp/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/epic-unreal-mcp/SKILL.md'), skill);
    assert.match(skill, /blueprint-inspection/);
    assert.match(skill, /read-graph-dsl/);
    assert.match(skill, /get-node-type-pins/);
    assert.match(skill, /read_graph_dsl/);
    assert.match(skill, /get_node_type_pins/);
    assert.match(skill, /dirtied Blueprints/);
    assert.match(skill, /This is not a UEFN claim/);
    assert.match(skill, /does not show that mutation/);
    assert.match(skill, /do not save/i);
    assert.match(skill, /2876706/);
    assert.match(skill, /5\.8\.4/);
    assert.match(skill, /Unconfirmed/);
    assert.match(skill, /No client repair/);
    assert.match(skill, /Not tested in a live UEFN editor/);
    assert.match(skill, /get_skill\('epic-unreal-mcp'\)/);
    assert.match(skill, /call_unreal_mcp/);
    assert.doesNotMatch(skill, FORBIDDEN);
    assert.doesNotMatch(skill, ASK);
    assert.ok(skill.split('\n').length < 30);
    const unreal = read('src/server.js');
    const start = unreal.indexOf("server.tool(\n  'call_unreal_mcp'");
    const end = unreal.indexOf('// Tool:', start + 10);
    const handler = unreal.slice(start, end);
    assert.match(handler, /arguments: args \|\| \{\}/);
    assert.doesNotMatch(handler, /normalizeCallToolArgs/);
    assert.match(handler, /does not show that mutation/);
    assert.match(handler, /This is not a UEFN claim/);
  });

  it('points the PCG dotted-name aliases at epic-uefn-mcp and keeps the existing split', () => {
    const skill = read('skills/epic-uefn-mcp/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/epic-uefn-mcp/SKILL.md'), skill);
    assert.match(skill, /pcg-dotted-tool/);
    assert.match(skill, /dotted-tool-name/);
    assert.match(skill, /v44\.10 \(December 17\)/);
    assert.match(skill, /2876693/);
    assert.match(skill, /separate `toolset_name` and `tool_name`/);
    assert.match(skill, /Do not send one dotted string/);
    assert.match(skill, /not the editor fix and was not re-tested/);
    assert.match(skill, /Not tested in a live UEFN editor/);
    assert.match(skill, /get_skill\('epic-uefn-mcp'\)/);
    assert.match(skill, /Hosted aliases epic-valkyrie-mcp, valkyrie, and uefn-epic/);
    assert.ok(skill.split('\n').length < 30);
    const legacy = read('skills/epic-valkyrie-mcp/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/epic-valkyrie-mcp/SKILL.md'), legacy);
    assert.match(legacy, /^name: epic-valkyrie-mcp$/m);
    assert.match(legacy, /get_skill\('epic-uefn-mcp'\)/);
    assert.match(legacy, /valkyrie/);
    assert.match(legacy, /uefn-epic/);
    assert.doesNotMatch(legacy, /read_graph_dsl|lore-repository-not-found|v44\.10/);
    assert.ok(legacy.split('\n').length < 30);
    for (const line of linesWith(skill, '2876693')) assert.doesNotMatch(line, ASK);
    const loops = read('skills/uefn-production-loops/SKILL.md');
    const pluginLoops = read('plugins/uefnmcp/skills/uefn-production-loops/SKILL.md');
    assert.equal(pluginLoops.replaceAll('../../../../docs/', '../../docs/'), loops);
    assert.match(loops, /pcg-dotted-tool/);
    assert.match(loops, /get_skill\('epic-uefn-mcp'\)/);
    const client = read('src/epic-mcp-client.js');
    assert.match(client, /v44\.10 \(December 17/);
    assert.match(client, /not the editor fix/);
    assert.match(read('src/server.js'), /name === 'call_tool' \? normalizeCallToolArgs/);
  });

  it('routes Repository not found to uefn-p4 and leaves the revision-control hang on uefn-lore', () => {
    const p4 = read('skills/uefn-p4/SKILL.md');
    assert.equal(read('plugins/uefnmcp/skills/uefn-p4/SKILL.md'), p4);
    assert.match(p4, /lore-repository-not-found/);
    assert.match(p4, /urc-repository-not-found/);
    assert.match(p4, /Repository not found/);
    assert.match(p4, /2876753/);
    assert.match(p4, /not the FORT-1205553 hang/);
    assert.match(p4, /A fresh sign-in is not a repair/);
    assert.match(p4, /Do not invent lore\.exe flags/);
    assert.match(p4, /lore\.exe revision sync then lore\.exe revision restore stays the missing \.uefnproject recovery, not this error/);
    assert.match(p4, /Do not move or delete \.lore or \.urc/);
    assert.match(p4, /No client repair/);
    assert.match(p4, /Not tested in a live UEFN editor/);
    assert.match(p4, /get_skill\('uefn-p4'\)/);
    assert.ok(p4.split('\n').length < 30);
    const hang = p4.split('\n').find((line) => line.includes('FORT-1205553'));
    assert.match(hang, /get_skill\('uefn-lore'\)/);
    assert.doesNotMatch(hang, /get_skill\('uefn-p4'\)/);
    assert.doesNotMatch(hang, /lore-repository-not-found/);
    for (const line of linesWith(p4, '2876753')) assert.doesNotMatch(line, FORBIDDEN);

    const lore = read('skills/uefn-lore/SKILL.md');
    const pluginLore = read('plugins/uefnmcp/skills/uefn-lore/SKILL.md');
    const loreHang = lore.split('\n').find((line) => line.includes('FORT-1205553'));
    const pluginHang = pluginLore.split('\n').find((line) => line.includes('FORT-1205553'));
    assert.equal(pluginHang, loreHang);
    assert.match(loreHang, /urc-hang/);
    assert.doesNotMatch(loreHang, /get_skill\('uefn-p4'\)/);
    assert.match(lore, /lore-repository-not-found/);
    assert.match(lore, /get_skill\('uefn-p4'\)/);
    assert.match(pluginLore, /lore-repository-not-found/);
    assert.doesNotMatch(pluginLore, /\bBiloxi\b|\bverseisland\b/i);
    for (const line of linesWith(lore, '2876753')) assert.doesNotMatch(line, FORBIDDEN);

    const update = read('skills/uefn-epic-update-troubleshooting/SKILL.md');
    const pluginUpdate = read('plugins/uefnmcp/skills/uefn-epic-update-troubleshooting/SKILL.md');
    assert.match(update, /not this Launch Session stall/);
    assert.match(update, /lore-repository-not-found/);
    assert.match(update, /get_skill\('uefn-p4'\)/);
    assert.match(pluginUpdate, /not this Launch Session stall/);
    assert.doesNotMatch(pluginUpdate, /\.\.\/\.\.\/docs\//);
    assert.ok(update.split('\n').length < 30);
    assert.ok(pluginUpdate.split('\n').length < 30);
  });

  it('puts the same routes in onboarding text', () => {
    const files = [
      'skills/uefn-welcome/SKILL.md',
      'plugins/uefnmcp/skills/uefn-welcome/SKILL.md',
      'skills/uefn-tool-contracts/SKILL.md',
      'plugins/uefnmcp/skills/uefn-tool-contracts/SKILL.md',
      'AGENTS.md',
      'CLAUDE.md',
      'README.md',
      'src/server.js',
      'src/toolsets.js',
      'scripts/print-mcp-config.mjs',
    ];
    assert.equal(
      read('skills/uefn-welcome/SKILL.md'),
      read('plugins/uefnmcp/skills/uefn-welcome/SKILL.md'),
    );
    assert.equal(
      read('skills/uefn-tool-contracts/SKILL.md'),
      read('plugins/uefnmcp/skills/uefn-tool-contracts/SKILL.md'),
    );
    assert.ok(read('skills/uefn-welcome/SKILL.md').split('\n').length < 30);
    assert.ok(read('skills/uefn-tool-contracts/SKILL.md').split('\n').length < 30);
    const contracts = read('skills/uefn-tool-contracts/SKILL.md');
    const contractHang = contracts.split('\n').find((line) => line.includes('FORT-1205553'));
    assert.match(contractHang, /get_skill\('uefn-lore'\)/);
    assert.doesNotMatch(contractHang, /get_skill\('uefn-p4'\)/);
    for (const rel of files) {
      const text = read(rel);
      assert.match(text, /blueprint-inspection/, rel);
      assert.match(text, /read-graph-dsl/, rel);
      assert.match(text, /get-node-type-pins/, rel);
      assert.match(text, /read_graph_dsl/, rel);
      assert.match(text, /get_node_type_pins/, rel);
      assert.match(text, /dirty Blueprints|dirtied Blueprints/, rel);
      assert.match(text, /not a UEFN claim/, rel);
      assert.match(text, /does not show that mutation/, rel);
      assert.match(text, /do not save/i, rel);
      assert.match(text, /epic-unreal-mcp/, rel);
      assert.match(text, /pcg-dotted-tool/, rel);
      assert.match(text, /dotted-tool-name/, rel);
      assert.match(text, /v44\.10/, rel);
      assert.match(text, /December 17/, rel);
      assert.match(text, /toolset_name/, rel);
      assert.match(text, /not the editor fix/, rel);
      assert.match(text, /lore-repository-not-found/, rel);
      assert.match(text, /urc-repository-not-found/, rel);
      assert.match(text, /Repository not found/, rel);
      assert.match(text, /uefn-p4/, rel);
      assert.match(text, /Not tested in a live UEFN editor/, rel);
      for (const id of ['2876706', '2876693', '2876753']) {
        let from = 0;
        while (from < text.length) {
          const at = text.indexOf(id, from);
          if (at < 0) break;
          assert.doesNotMatch(text.slice(at, at + 280), /tell the user|\bEROS\b|\bHYDRA\b/i, rel);
          from = at + id.length;
        }
      }
    }
  });
});

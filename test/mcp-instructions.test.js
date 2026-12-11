import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { SITE_UPDATE_ONLY } from '../src/client-update.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

describe('McpServer instructions + scene/setup gotchas (rescued from c723d5e)', () => {
  const serverJs = read('src/server.js');
  const sceneSkill = read('skills/uefn-scene-building/SKILL.md');
  const setupSkill = read('skills/uefn-mcp-setup/SKILL.md');

  it('createUeFnMcpServer returns its instructions during MCP initialize', async () => {
    const [{ Client }, { InMemoryTransport }, { createUeFnMcpServer }] = await Promise.all([
      import('@modelcontextprotocol/sdk/client/index.js'),
      import('@modelcontextprotocol/sdk/inMemory.js'),
      import('../src/server.js'),
    ]);
    const server = createUeFnMcpServer();
    const client = new Client({ name: 'instructions-fixture', version: '1' });
    const [caller, host] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(host);
      await client.connect(caller);
      assert.match(client.getInstructions(), /get_skill/);
      assert.doesNotMatch(client.getInstructions(), /THIS MCP HAS NO DIGEST|verse-cortex/);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it('instructions keep the load-bearing editor gotchas', () => {
    assert.match(serverJs, /Select Content to Save/);
    assert.match(serverJs, /\/Game\//);
    assert.match(serverJs, /\/<ProjectName>\//);
    assert.match(serverJs, /2\+ clean-compile cycles/);
    assert.match(serverJs, /spawn_actor_from_object/);
    assert.match(serverJs, /spawn_actor_from_class/);
    assert.match(serverJs, /RESEARCH \(search_hosted_kb \/ call_hosted_mcp/);
    assert.match(serverJs, /WRITE \(edit \.verse under Content\/Verse/);
    assert.match(serverJs, /BUILD \(compile_project or/);
    assert.match(serverJs, /CHECK \(get_verse_errors \/ get_build_status/);
  });

  it('compile_project and push_verse_changes force-save then abort on save failure', () => {
    assert.match(serverJs, /forceSaveBeforeVerseWorkflow/);
    assert.match(serverJs, /abortVerseWorkflow\('compile'/);
    assert.match(serverJs, /abortVerseWorkflow\('push_verse_changes'/);
    assert.match(serverJs, /ALWAYS force-save dirty map\+content packages/);
    assert.doesNotMatch(serverJs, /silentSaveBeforeVerseWorkflow/);
  });

  it('instructions describe current digest + hosted KB, not a second mcpServers entry', () => {
    assert.match(serverJs, /search_digest/);
    assert.match(serverJs, /search_hosted_kb/);
    assert.match(serverJs, /call_hosted_mcp/);
    assert.match(serverJs, /list_skills/);
    assert.match(serverJs, /get_skill/);
    assert.match(serverJs, /Do not add a second mcpServers entry/);
    assert.match(serverJs, /no local embeddings/);
  });

  it('LOOKUP hop: first-session welcome via get_skill(uefn-welcome)', () => {
    assert.match(serverJs, /get_skill\('uefn-welcome'\)/);
    assert.match(serverJs, /client_status\.onboarding\.complete/);
    assert.match(serverJs, /do not ask/);
    assert.match(serverJs, /Studio Sync/);
    assert.match(serverJs, /Do not nag every/);
    assert.match(serverJs, /complete_onboarding/);
    assert.match(serverJs, /Before inventing a first-session flow/);

    const agents = read('AGENTS.md');
    assert.match(agents, /get_skill\('uefn-welcome'\)/);
    assert.match(agents, /Before inventing a first-session flow/);
    assert.match(agents, /onboarding\.complete/);
    assert.match(agents, /Studio Sync/);
    assert.match(agents, /Do not nag/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /get_skill\('uefn-welcome'\)/);
    assert.match(connect, /onboarding\.complete/);
    assert.match(connect, /Studio Sync/);
    assert.match(connect, /Do not nag every message/);
    assert.match(connect, /complete_onboarding/);

    const stub = read('skills/uefn-welcome/SKILL.md');
    assert.match(stub, /get_skill\('uefn-welcome'\)/);
    assert.match(stub, /When to use/);
    assert.match(stub, /[Dd]o not ask/);
    assert.match(stub, /First action after that is always/);
    assert.match(stub, /list_skills/);
    assert.match(stub, /Studio Sync/);
    assert.match(stub, /prepare_fab_source/);
    assert.match(stub, /uefn-itemization/);
    assert.match(stub, /complete_onboarding/);
    assert.doesNotMatch(stub, /verseisland knowledge cards/);
  });

  it('LOOKUP hop: every session client_status then hosted list_skills before inventing', () => {
    assert.match(serverJs, /Early in EVERY session/);
    assert.match(serverJs, /call_hosted_mcp tool=list_skills BEFORE inventing/);
    assert.match(serverJs, /Training memory is not a substitute/);
    assert.match(serverJs, /Hosted metering only moves when those tools/);
    assert.match(serverJs, /hosted\.hint/);
    assert.match(serverJs, /no hosted calls this process yet/);

    const agents = read('AGENTS.md');
    assert.match(agents, /every session/i);
    assert.match(agents, /call_hosted_mcp` `list_skills`/);
    assert.match(agents, /before inventing/);
    assert.match(agents, /Training memory is not a substitute/);
    assert.match(agents, /Hosted metering only moves when those tools/);
    assert.match(agents, /hosted\.hint/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /EVERY session/);
    assert.match(connect, /list_skills BEFORE inventing playbooks/);
    assert.match(connect, /Training memory is not a substitute/);
    assert.match(connect, /Hosted metering only moves when those tools/);
    assert.match(connect, /hosted\.hint/);
  });

  it('LOOKUP hop: client_status then preferred irm UpdateOnly when stale', () => {
    assert.ok(serverJs.includes(SITE_UPDATE_ONLY), 'instructions must paste the exact preferred command');
    assert.match(serverJs, /call client_status/);
    assert.match(serverJs, /update\.stale/);
    assert.match(serverJs, /Auto-update is default/);
    assert.match(serverJs, /UEFN_MCP_AUTO_UPDATE=0/);
    assert.match(serverJs, /Do not invent a different update path/);
    assert.match(serverJs, /gh repo sync \./);
    assert.match(serverJs, /reconnect\/reload the MCP session/);
    assert.match(serverJs, /update\.agentAction \/ update\.howToUpdate\.preferred/);

    const agents = read('AGENTS.md');
    assert.ok(agents.includes(SITE_UPDATE_ONLY), 'AGENTS.md must paste the exact preferred command');
    assert.match(agents, /## LOOKUP ORDER/);
    assert.match(agents, /update\.stale/);
    assert.match(agents, /Auto-update is default/);
    assert.match(agents, /UEFN_MCP_AUTO_UPDATE=0/);
    assert.match(agents, /Do not invent a different update path/);
    assert.match(agents, /howToUpdate\.preferred/);
    assert.match(agents, /agentAction/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.ok(connect.includes(SITE_UPDATE_ONLY), 'CONNECT brief must paste the exact preferred command');
    assert.match(connect, /update\.stale/);
    assert.match(connect, /client_status/);
    assert.match(connect, /UEFN_MCP_AUTO_UPDATE=0/);
  });

  it('instructions put hosted KB + skills FIRST (LOOKUP ORDER)', () => {
    assert.match(serverJs, /LOOKUP ORDER/);
    assert.match(serverJs, /search_hosted_kb and\/or call_hosted_mcp with list_skills/);
    assert.match(serverJs, /get_skill FIRST/);
    assert.match(serverJs, /Exact existence \/ signature on THIS editor/);
    assert.match(serverJs, /search_digest \/ get_symbol/);
    assert.match(serverJs, /Mutating editor \/ place \/ bind \/ compile/);
    assert.match(serverJs, /do NOT invent Verse APIs or playbooks/);
    assert.match(serverJs, /Prefer list_toolsets before/);
    assert.match(serverJs, /inventing Python/);
    assert.match(serverJs, /DEFAULT first hop for how-to \/ examples \/ skills/);
    assert.match(serverJs, /Use list_skills \/ get_skill for hosted playbooks/);

    const agents = read('AGENTS.md');
    assert.match(agents, /## LOOKUP ORDER/);
    assert.match(agents, /list_skills` \/ `get_skill` FIRST/);

    const digestSkill = read('skills/uefn-digest-search/SKILL.md');
    assert.match(digestSkill, /LOOKUP ORDER/);
    assert.match(digestSkill, /list_skills` \/ `get_skill`\) FIRST/);
    assert.match(digestSkill, /DEFAULT first hop for how-to/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /LOOKUP ORDER:/);
    assert.match(connect, /list_skills \/ get_skill\) FIRST/);
  });

  it('LOOKUP ORDER requires get_skill before inventing asset or Verse names', () => {
    assert.match(serverJs, /get_skill\('uefn-asset-org'\)/);
    assert.match(serverJs, /get_skill\('uefn-verse-naming'\)/);
    assert.match(serverJs, /Before inventing asset names or Content folder paths/);
    assert.match(serverJs, /Before inventing Verse identifiers/);

    const agents = read('AGENTS.md');
    assert.match(agents, /get_skill\('uefn-asset-org'\)/);
    assert.match(agents, /get_skill\('uefn-verse-naming'\)/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /get_skill\('uefn-asset-org'\)/);
    assert.match(connect, /get_skill\('uefn-verse-naming'\)/);
  });

  it('LOOKUP ORDER routes materials / MI trees / transparency to get_skill(uefn-materials)', () => {
    assert.match(serverJs, /get_skill\('uefn-materials'\)/);
    assert.match(serverJs, /Before inventing materials \/ MI trees \/ transparency \/ mobile material audit/);

    const agents = read('AGENTS.md');
    assert.match(agents, /get_skill\('uefn-materials'\)/);
    assert.match(agents, /Before inventing materials \/ MI trees \/ transparency \/ mobile material audit/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /get_skill\('uefn-materials'\)/);
    assert.match(connect, /Before inventing materials \/ MI trees \/ transparency \/ mobile material audit/);

    const stub = read('skills/uefn-materials/SKILL.md');
    assert.match(stub, /get_skill\('uefn-materials'\)/);
    assert.match(stub, /When to use/);
    assert.match(stub, /Material Instance|MI trees|mobile material audit/);
    assert.match(stub, /get_skill\('uefn-vcol-items'\)/);
    assert.match(stub, /convert_mesh_to_vcol/);
  });

  it('LOOKUP ORDER routes itemization / inventory / custom-weapons to hosted get_skill (playbook only)', () => {
    for (const id of ['uefn-itemization', 'uefn-inventory', 'uefn-custom-weapons']) {
      assert.match(serverJs, new RegExp(`get_skill\\('${id}'\\)`));
    }
    assert.match(serverJs, /Before inventing Scene Graph custom items \(Beta v40\.20\)/);
    assert.match(serverJs, /Before inventing inventory \/ root\/Fort hotbars \/ OnReceive/);
    assert.match(serverJs, /Before inventing custom weapons \/ v41 Weapon Templates \/ Armory/);
    assert.match(serverJs, /playbook only/);

    const agents = read('AGENTS.md');
    for (const id of ['uefn-itemization', 'uefn-inventory', 'uefn-custom-weapons']) {
      assert.match(agents, new RegExp(`get_skill\\('${id}'\\)`));
    }
    assert.match(agents, /Before inventing Scene Graph custom items \(Beta v40\.20\)/);
    assert.match(agents, /Before inventing inventory \/ root\/Fort hotbars \/ OnReceive/);
    assert.match(agents, /Before inventing custom weapons \/ v41 Weapon Templates \/ Armory/);

    const connect = read('scripts/print-mcp-config.mjs');
    for (const id of ['uefn-itemization', 'uefn-inventory', 'uefn-custom-weapons']) {
      assert.match(connect, new RegExp(`get_skill\\('${id}'\\)`));
    }
    assert.match(connect, /Before inventing Scene Graph custom items \(Beta v40\.20\)/);
    assert.match(connect, /Before inventing inventory \/ root\/Fort hotbars \/ OnReceive/);
    assert.match(connect, /Before inventing custom weapons \/ v41 Weapon Templates \/ Armory/);

    const itemization = read('skills/uefn-itemization/SKILL.md');
    assert.match(itemization, /get_skill\('uefn-itemization'\)/);
    assert.match(itemization, /When to use/);
    assert.match(itemization, /Beta v40\.20/);
    assert.match(itemization, /Playbook only/);
    assert.match(itemization, /uefn-vcol-items/);
    assert.match(itemization, /get_skill\('uefn-inventory'\)/);
    assert.match(itemization, /get_skill\('uefn-custom-weapons'\)/);
    assert.doesNotMatch(itemization, /convert_mesh_to_vcol/);

    const inventory = read('skills/uefn-inventory/SKILL.md');
    assert.match(inventory, /get_skill\('uefn-inventory'\)/);
    assert.match(inventory, /When to use/);
    assert.match(inventory, /OnReceive/);
    assert.match(inventory, /hotbars/);
    assert.match(inventory, /Playbook only/);
    assert.match(inventory, /uefn-vcol-items/);
    assert.match(inventory, /get_skill\('uefn-itemization'\)/);
    assert.match(inventory, /get_skill\('uefn-custom-weapons'\)/);

    const weapons = read('skills/uefn-custom-weapons/SKILL.md');
    assert.match(weapons, /get_skill\('uefn-custom-weapons'\)/);
    assert.match(weapons, /When to use/);
    assert.match(weapons, /Weapon Templates/);
    assert.match(weapons, /Armory/);
    assert.match(weapons, /Playbook only/);
    assert.match(weapons, /uefn-vcol-items/);
    assert.match(weapons, /get_skill\('uefn-itemization'\)/);
    assert.match(weapons, /get_skill\('uefn-inventory'\)/);
  });

  it('42.30 hosted expansions stay short pointers on existing parent skills', () => {
    const weapons = read('skills/uefn-custom-weapons/SKILL.md');
    assert.match(weapons, /held_item_template/);
    assert.match(weapons, /\/ExampleProject/);
    assert.match(weapons, /42\.30/);

    const pitfalls = read('skills/uefn-verse-pitfalls/SKILL.md');
    assert.match(pitfalls, /fort_template_ability/);
    assert.match(pitfalls, /\[\]fort_target_affiliation/);
    assert.match(pitfalls, /Neutral/);
    assert.match(pitfalls, /fort_ability_animation_element_span/);
    assert.match(pitfalls, /AnimationSequence/);
    assert.match(pitfalls, /play_animation_layer/);
    assert.match(pitfalls, /fort_ability_status_effect_removal_point/);
    assert.match(pitfalls, /no Verse context is required/);

    const ui = read('skills/UI/SKILL.md');
    assert.match(ui, /Fortnite\.com\/Marketplace/);
    assert.match(ui, /\/UnrealEngine\.com\/Marketplace/);
    assert.match(ui, /using \{\/UnrealEngine\.com\}/);
    assert.match(ui, /\/ExampleProject/);

    const inventory = read('skills/uefn-inventory/SKILL.md');
    const scene = read('skills/uefn-scene-building/SKILL.md');
    for (const text of [inventory, scene]) {
      assert.match(text, /OnReceive/);
      assert.match(text, /ignored and logged/);
      assert.match(text, /no crash/);
      assert.match(text, /42\.30/);
    }
    assert.match(inventory, /get_skill\('uefn-scene-building'\)/);
    assert.match(scene, /get_skill\('uefn-inventory'\)/);

    const epic = read('skills/epic-valkyrie-mcp/SKILL.md');
    assert.match(epic, /Verse event field/);
    assert.match(epic, /UMG/);
    assert.match(epic, /no longer stall MCP/);

    const named = /CityOfBrains|Carnival|VehicleSystem|CL7839/i;
    for (const rel of [
      'skills/uefn-custom-weapons/SKILL.md',
      'skills/uefn-verse-pitfalls/SKILL.md',
      'skills/UI/SKILL.md',
      'skills/uefn-inventory/SKILL.md',
      'skills/uefn-scene-building/SKILL.md',
      'skills/epic-valkyrie-mcp/SKILL.md',
    ]) {
      assert.doesNotMatch(read(rel), named, rel);
    }

    for (const rel of ['src/server.js', 'AGENTS.md', 'scripts/print-mcp-config.mjs']) {
      const text = read(rel);
      assert.match(text, /held_item_template/);
      assert.match(text, /42\.30 ability compile breaks/);
      assert.match(text, /Fortnite\.com\/Marketplace/);
      assert.match(text, /\/UnrealEngine\.com\/Marketplace/);
      assert.match(text, /client Scene Graph OnReceive is ignored and logged/);
      assert.match(text, /Verse event fields on UMG/);
    }
  });

  it('LOOKUP ORDER routes MASK/vcol CreativeProp convert to get_skill(uefn-vcol-items)', () => {
    assert.match(serverJs, /get_skill\('uefn-vcol-items'\)/);
    assert.match(serverJs, /Before inventing MASK\/vcol CreativeProp convert/);
    assert.match(serverJs, /convert_mesh_to_vcol/);

    const agents = read('AGENTS.md');
    assert.match(agents, /get_skill\('uefn-vcol-items'\)/);
    assert.match(agents, /Before inventing MASK\/vcol CreativeProp convert/);
    assert.match(agents, /convert_mesh_to_vcol/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /get_skill\('uefn-vcol-items'\)/);
    assert.match(connect, /Before inventing MASK\/vcol CreativeProp convert/);

    const stub = read('skills/uefn-vcol-items/SKILL.md');
    assert.match(stub, /get_skill\('uefn-vcol-items'\)/);
    assert.match(stub, /When to use/);
    assert.match(stub, /enable_toolset\("materials"\)/);
    assert.match(stub, /convert_mesh_to_vcol/);
    assert.match(stub, /CLIENT/);
    assert.match(stub, /windOnLeaves/);
    assert.match(stub, /list_skills/);
    assert.doesNotMatch(stub, /M_COB_VcolCPD/);
    assert.doesNotMatch(stub, /quantize=32/);
    assert.doesNotMatch(stub, /Paint Vertex Colors/);
    assert.ok(stub.split('\n').length < 30, 'vcol skill should stay a short stub');
    assert.equal(read('plugins/uefnmcp/skills/uefn-vcol-items/SKILL.md'), stub);
    assert.match(read('README.md'), /No hosted converter/);
  });

  it('LOOKUP ORDER routes player state / solo vs 2-player to get_skill(uefn-multiplayer-state)', () => {
    assert.match(serverJs, /get_skill\('uefn-multiplayer-state'\)/);
    assert.match(serverJs, /Before writing Verse that touches player state/);
    assert.match(serverJs, /calling a mechanic/);
    assert.match(serverJs, /without 2 players/);

    const agents = read('AGENTS.md');
    assert.match(agents, /get_skill\('uefn-multiplayer-state'\)/);
    assert.match(agents, /Before writing Verse that touches player state/);
    assert.match(agents, /without 2 players/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /get_skill\('uefn-multiplayer-state'\)/);
    assert.match(connect, /Before writing Verse that touches player state/);
    assert.match(connect, /without 2 players/);

    const stub = read('skills/uefn-multiplayer-state/SKILL.md');
    assert.match(stub, /get_skill\('uefn-multiplayer-state'\)/);
    assert.match(stub, /When to use/);
    assert.match(stub, /player state/);
    assert.match(stub, /2 players/);
    assert.match(stub, /list_skills/);
    assert.match(stub, /call_hosted_mcp/);
    assert.doesNotMatch(stub, /A `creative_device` is a single object/);
    assert.doesNotMatch(stub, /THE SMELL/);
  });

  it('LOOKUP ORDER routes depot / sync / checkout to get_skill(uefn-p4); submit is human-gated', () => {
    assert.match(serverJs, /get_skill\('uefn-p4'\)/);
    assert.match(serverJs, /Depot \/ sync \/ checkout/);
    assert.match(serverJs, /Submit stays human-gated/);
    assert.match(serverJs, /uefn-p4/);
    assert.match(serverJs, /server\.tool\(\s*'p4'/);

    const agents = read('AGENTS.md');
    assert.match(agents, /get_skill\('uefn-p4'\)/);
    assert.match(agents, /Depot \/ sync \/ checkout/);
    assert.match(agents, /Submit stays human-gated/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /get_skill\('uefn-p4'\)/);
    assert.match(connect, /Submit stays human-gated/);

    assert.match(read('scripts/smoke.js'), /'p4'/);
  });

  it('LOOKUP ORDER routes concept / theme / GDD to get_skill(uefn-concept-mode) then write_design_doc', () => {
    assert.match(serverJs, /get_skill\('uefn-concept-mode'\)/);
    assert.match(serverJs, /Concept \/ theme \/ GDD \/ Doc pack/);
    assert.match(serverJs, /list_agent_types \/ write_design_doc/);
    assert.match(serverJs, /write_project_doc/);
    assert.match(serverJs, /server\.tool\(\s*'write_project_doc'/);

    const agents = read('AGENTS.md');
    assert.match(agents, /get_skill\('uefn-concept-mode'\)/);
    assert.match(agents, /list_agent_types` \/ `write_design_doc/);
    assert.match(agents, /write_project_doc/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /get_skill\('uefn-concept-mode'\)/);
    assert.match(connect, /list_agent_types \/ write_design_doc/);
    assert.match(connect, /write_project_doc/);

    assert.match(read('scripts/smoke.js'), /'write_project_doc'/);
  });

  it('LOOKUP ORDER routes concept / theme / lore to get_skill(uefn-lore) and hosted search_lore', () => {
    assert.match(serverJs, /get_skill\('uefn-lore'\)/);
    assert.match(serverJs, /Concept \/ theme \/ lore continuity/);
    assert.match(serverJs, /search_lore \/ get_lore_entry/);
    assert.match(serverJs, /Do not invent lore/);

    const agents = read('AGENTS.md');
    assert.match(agents, /get_skill\('uefn-lore'\)/);
    assert.match(agents, /Concept \/ theme \/ lore continuity/);
    assert.match(agents, /search_lore` \/ `get_lore_entry/);
    assert.match(agents, /Do not invent lore/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /get_skill\('uefn-lore'\)/);
    assert.match(connect, /search_lore \/ get_lore_entry/);
    assert.match(connect, /Do not invent lore/);

    const stub = read('skills/uefn-lore/SKILL.md');
    assert.match(stub, /get_skill\('uefn-lore'\)/);
    assert.match(stub, /LoreGUI is Biloxi's Lore VCS desktop GUI/);
    assert.match(stub, /lore-mcp/);
    assert.match(stub, /public docs \+ verseisland knowledge cards allowlist/);
    assert.match(stub, /search_lore/);
    assert.match(stub, /get_lore_entry/);
    assert.match(stub, /Do not invent lore/);
  });

  it('building grid is a hosted child of scene-building, not a local playbook', () => {
    const building = read('skills/uefn-scene-building/uefn-building/SKILL.md');
    assert.match(building, /get_skill\('uefn-building'\)/);
    assert.match(building, /get_skill\('uefn-scene-building'\)/);
    assert.match(building, /\*\*When to use:\*\*/);
    assert.match(building, /\*\*Not for:\*\*/);
    assert.match(building, /place_prop/);
    assert.match(building, /run_editor_python/);
    assert.match(building, /get_symbol/);
    assert.match(building, /Editor Cell Snap has no client tool/);
    assert.doesNotMatch(building, /uefn-build-rules/);
    assert.doesNotMatch(building, /200 total per island/);
    assert.doesNotMatch(building, /BizaNator/);
    assert.ok(building.split('\n').length < 30);
    assert.match(sceneSkill, /get_skill\('uefn-building'\)/);
    assert.match(sceneSkill, /scene events/);
    assert.match(sceneSkill, /LUF transforms/);
    assert.match(read('src/server.js'), /get_skill\('uefn-building'\)/);
    assert.match(read('AGENTS.md'), /get_skill\('uefn-building'\)/);
    assert.match(read('scripts/print-mcp-config.mjs'), /get_skill\('uefn-building'\)/);
    assert.ok(read('src/toolsets.js').includes("'uefn-building'"));
    assert.equal(existsSync(join(ROOT, 'skills/uefn-build-rules/SKILL.md')), false);
  });

  it('scene-building skill is a hosted stub, not a local playbook', () => {
    assert.match(sceneSkill, /get_skill\('uefn-scene-building'\)/);
    assert.match(sceneSkill, /list_skills/);
    assert.match(sceneSkill, /Do not invent parallel flows/);
    assert.match(sceneSkill, /call_hosted_mcp/);
    assert.match(sceneSkill, /teleport_player_to_viewport/);
    assert.match(sceneSkill, /ensure_editor_keybinds/);
    assert.doesNotMatch(sceneSkill, /PREFERRED relay method/);
    assert.doesNotMatch(
      sceneSkill,
      /not relay-spawnable \(`spawn_actor_from_class` rejects it; the generic/
    );
  });

  it('known-issue pointers stay short notes on the parent skill stubs', () => {
    const pitfalls = read('skills/uefn-verse-pitfalls/SKILL.md');
    assert.match(pitfalls, /fort_template_ability\.Use/);
    assert.match(pitfalls, /ability_context/);
    assert.match(pitfalls, /FORT-1143321/);
    assert.match(pitfalls, /Closed, fixed for 42\.40/);
    assert.match(pitfalls, /player targets/);
    assert.match(pitfalls, /works on NPCs/);
    assert.match(pitfalls, /FORT-1022796/);
    assert.match(pitfalls, /Backlogged/);
    assert.match(pitfalls, /SpawnProp/);
    assert.match(pitfalls, /DamagedEvent/);
    assert.match(pitfalls, /HarvestingEvent/);
    assert.match(pitfalls, /1201347/);
    assert.match(pitfalls, /not the ticket/);
    assert.match(pitfalls, /DestroyedEvent/);
    assert.match(pitfalls, /Is Spatially Loaded/);
    assert.match(pitfalls, /\/ExampleProject/);

    const scene = read('skills/uefn-scene-building/SKILL.md');
    assert.match(scene, /FORT-1149996/);
    assert.match(scene, /To Do/);
    assert.doesNotMatch(scene, /FORT-1112736/);
    assert.match(scene, /compiled Verse binary/);
    const cook = scene.split('\n').find((line) => line.includes('candidate_handler_too_many_staged_files'));
    assert.ok(cook);
    assert.doesNotMatch(cook, /FORT-/);
    assert.match(scene, /\/ExampleProject/);
    assert.match(scene, /42\.30 camera/);
    assert.match(scene, /FORT-1164690/);
    assert.match(scene, /Ready for QA as of 2026-10-05/);
    assert.match(scene, /one frame behind/);
    assert.match(scene, /42\.20/);

    const named = /CityOfBrains|Carnival|VehicleSystem|CL7839/i;
    assert.doesNotMatch(pitfalls, named);
    assert.doesNotMatch(scene, named);
  });

  it('Scout 2026-10-26 pointers name the new hosted cases', () => {
    const machines = /\b(EROS|HYDRA|BRAINZ)\b/;
    const pitfalls = read('skills/uefn-verse-pitfalls/SKILL.md');
    assert.match(pitfalls, /empty `\?int` map keys \(`false` vs `option\{0 > 10\}`\)/);
    assert.match(pitfalls, /`branch` \+ `defer` \+ `Sleep\(Inf\)` cancel workaround/);
    assert.match(pitfalls, /beside a `race` inside a cancellable function/);
    assert.match(pitfalls, /`compile_check` does not catch them/);
    assert.match(pitfalls, /Retest with Use Verse VM on and off/);
    assert.doesNotMatch(pitfalls, /cancellable `race`/);
    assert.doesNotMatch(pitfalls, /retest on BPVM/);
    assert.match(pitfalls, /FORT-1179855/);
    assert.match(pitfalls, /Fancy Ragdoll sidekick laser-pointer emote server freeze/);
    assert.match(pitfalls, /Unconfirmed/);
    assert.match(pitfalls, /not a Verse issue/);
    assert.match(pitfalls, /get_skill\('uefn-verse-pitfalls'\)/);
    assert.match(pitfalls, /When to use/);
    assert.ok(pitfalls.split('\n').length < 30);

    const p4 = read('skills/uefn-p4/SKILL.md');
    assert.match(p4, /\.uefnproject/);
    assert.match(p4, /lore\.exe/);
    assert.match(p4, /43\.00 failed-open safety/);
    assert.match(p4, /get_skill\('uefn-p4'\)/);
    assert.match(p4, /stays read-only/);
    assert.match(p4, /When to use/);
    assert.ok(p4.split('\n').length < 30);

    const perf = read('skills/uefn-performance-audit/SKILL.md');
    assert.match(perf, /FORT-1179685/);
    assert.match(perf, /download size doubles/);
    assert.match(perf, /No tool reads the doubled size/);
    assert.match(perf, /Record both versions' Upload Size and Download Size/);
    assert.match(perf, /blocked publish over 400 MiB/);
    assert.match(perf, /Unconfirmed/);
    const doubled = perf.split('\n').find((line) => line.includes('**Known issue (FORT-1179685'));
    assert.ok(doubled);
    assert.doesNotMatch(doubled, /build_performance_audit/);
    assert.match(perf, /build_performance_audit/);
    assert.match(perf, /get_skill\('uefn-performance-audit'\)/);
    assert.match(perf, /When to use/);
    assert.ok(perf.split('\n').length < 30);

    const update = read('skills/uefn-epic-update-troubleshooting/SKILL.md');
    assert.match(update, /FORT-1179564/);
    assert.match(update, /Verse path `_`/);
    assert.match(update, /1440×1920/);
    assert.match(update, /3:4/);
    const updateLines = update.split('\n');
    const fortLine = updateLines.find((line) => line.startsWith('**FORT-1179564'));
    const thumbLine = updateLines.find((line) => line.includes('**42.40 publish requirement'));
    assert.ok(fortLine);
    assert.ok(thumbLine);
    assert.notEqual(fortLine, thumbLine);
    assert.match(fortLine, /Creative 1\.0 to UEFN conversion sync failure/);
    assert.match(fortLine, /No tool/);
    assert.match(fortLine, /do not rewrite the path/);
    assert.match(fortLine, /Verse path `_`/);
    assert.doesNotMatch(fortLine, /1440/);
    assert.doesNotMatch(thumbLine, /FORT-1179564/);
    assert.match(update, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.match(update, /When to use/);
    assert.ok(update.split('\n').length < 30);
    const txLine = updateLines.find((line) => line.startsWith('**In-Island Transactions'));
    assert.ok(txLine);
    const cookPointer = updateLines.find((line) => line.startsWith('**linux-server-vm cook'));
    assert.ok(cookPointer);
    assert.match(cookPointer, /errors\.com\.epicgames\.content-service\.cook_failure/);
    assert.match(cookPointer, /errors\.com\.epicgames\.cookplugin\.cookfailure/);
    assert.match(cookPointer, /ContentBeaconV2\.FailedToBuildManifestServer/);
    assert.match(cookPointer, /Matchmaking Error 1\.7 alone is not this/);
    assert.match(cookPointer, /publishing_with_product_discovery_pending/);
    assert.match(cookPointer, /Module has exceeded the expected processing time/);
    assert.match(cookPointer, /in-island transaction string is absent/);
    assert.match(cookPointer, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.match(txLine, /FORT-1181959/);
    assert.match(txLine, /upload a new private version and rerun the memory check/);
    assert.match(txLine, /versions uploaded during the outage are not reprocessed/);
    assert.match(txLine, /Do not delete transactions or change Verse/);
    assert.match(txLine, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.doesNotMatch(txLine, /Playtests/);
    assert.doesNotMatch(update, /Playtests tab/);
    assert.doesNotMatch(update, /create a team/i);

    const mp = read('skills/uefn-multiplayer-state/SKILL.md');
    assert.match(mp, /FORT-1171283 \(To Do\) is the tracked load gap/);
    assert.match(mp, /FORT-1179431 is only named alongside FORT-1171283 and is not a separate public repro/);
    assert.match(mp, /session default that never writes on a miss/);
    assert.doesNotMatch(mp, /defensive load/);
    assert.doesNotMatch(mp, /load gaps/);
    assert.match(mp, /get_skill\('uefn-multiplayer-state'\)/);
    assert.match(mp, /When to use/);
    assert.ok(mp.split('\n').length < 30);

    for (const text of [pitfalls, p4, perf, update, mp]) {
      assert.doesNotMatch(text, machines);
    }
    for (const rel of [
      'uefn-verse-pitfalls/SKILL.md',
      'uefn-p4/SKILL.md',
      'uefn-performance-audit/SKILL.md',
      'uefn-multiplayer-state/SKILL.md',
    ]) {
      assert.equal(read(`plugins/uefnmcp/skills/${rel}`), read(`skills/${rel}`), rel);
    }
    const pluginUpdate = read('plugins/uefnmcp/skills/uefn-epic-update-troubleshooting/SKILL.md');
    assert.match(pluginUpdate, /FORT-1179564/);
    assert.match(pluginUpdate, /1440×1920/);
    assert.match(pluginUpdate, /Creative 1\.0 to UEFN conversion sync failure/);
    assert.match(pluginUpdate, /do not rewrite the path/);
    const pluginFort = pluginUpdate.split('\n').find((line) => line.startsWith('**FORT-1179564'));
    const pluginThumb = pluginUpdate.split('\n').find((line) => line.includes('**42.40 publish requirement'));
    assert.ok(pluginFort);
    assert.ok(pluginThumb);
    assert.notEqual(pluginFort, pluginThumb);
    assert.doesNotMatch(pluginFort, /1440/);
    assert.doesNotMatch(pluginThumb, /FORT-1179564/);
    const pluginTx = pluginUpdate.split('\n').find((line) => line.startsWith('**In-Island Transactions'));
    assert.ok(pluginTx);
    const pluginCook = pluginUpdate.split('\n').find((line) => line.startsWith('**linux-server-vm cook'));
    assert.ok(pluginCook);
    assert.match(pluginCook, /publishing_with_product_discovery_pending/);
    assert.match(pluginCook, /Matchmaking Error 1\.7 alone is not this/);
    assert.match(pluginCook, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.match(pluginTx, /FORT-1181959/);
    assert.match(pluginTx, /Do not delete transactions or change Verse/);
    assert.doesNotMatch(pluginUpdate, /Playtests tab/);
    assert.doesNotMatch(pluginUpdate, /create a team/i);
    assert.doesNotMatch(pluginUpdate, /\.\.\/\.\.\/docs\//);
    assert.match(update, /\.\.\/\.\.\/docs\/UEFN-EPIC-UPDATE-RECOVERY\.md/);
  });

  it('2026-10-28 intake pointers stay short and generic', () => {
    const machines = /\b(EROS|HYDRA|BRAINZ)\b/;
    const p4 = read('skills/uefn-p4/SKILL.md');
    assert.match(p4, /0xC000009C/);
    assert.match(p4, /0xc0000006/);
    assert.match(p4, /Failed reading from packstore file/);
    assert.match(p4, /STATUS_DEVICE_DATA_ERROR/);
    assert.match(p4, /chkdsk \/r/);
    assert.match(p4, /\.lore\.backup/);
    assert.match(p4, /human-gated/);
    assert.match(p4, /get_skill\('uefn-p4'\)/);
    assert.doesNotMatch(p4, /Remove-Item|rm -rf|unlink/);
    assert.ok(p4.split('\n').length < 30);

    const pitfalls = read('skills/uefn-verse-pitfalls/SKILL.md');
    assert.match(pitfalls, /Cook\/size GFS → `get_skill\('uefn-performance-audit'\)`/);
    assert.doesNotMatch(pitfalls, /gamefeatureset_unavailable/);
    assert.doesNotMatch(pitfalls, /delmargfs/);
    assert.doesNotMatch(pitfalls, /FailedToGenerateContentPackage/);
    assert.match(pitfalls, /get_skill\('uefn-verse-pitfalls'\)/);
    assert.ok(pitfalls.split('\n').length < 30);

    const perf = read('skills/uefn-performance-audit/SKILL.md');
    assert.match(perf, /gamefeatureset_unavailable/);
    assert.match(perf, /ContentBeaconV2\.FailedToGenerateContentPackage/);
    assert.match(perf, /delmargfs/);
    assert.match(perf, /no client remediation/i);
    assert.match(perf, /Do not invent a migrate or reset/);
    assert.match(perf, /get_skill\('uefn-performance-audit'\)/);
    assert.doesNotMatch(perf, /uefn-verse-pitfalls/);
    assert.ok(perf.split('\n').length < 30);

    const mp = read('skills/uefn-multiplayer-state/SKILL.md');
    assert.match(mp, /no receipt, idempotency key, or atomic consume-and-persist API/);
    assert.match(mp, /Do not invent one/);
    assert.match(mp, /2845808/);
    assert.match(mp, /get_skill\('uefn-multiplayer-state'\)/);
    assert.match(mp, /get_skill\('UI'\)/);
    assert.match(mp, /uefn-ui/);
    assert.doesNotMatch(mp, /ConsumeEntitlement/);
    assert.ok(mp.split('\n').length < 30);

    const ui = read('skills/UI/SKILL.md');
    assert.match(ui, /2845808/);
    assert.match(ui, /get_skill\('UI'\)/);
    assert.match(ui, /uefn-ui/);
    assert.match(ui, /get_skill\('uefn-multiplayer-state'\)/);
    assert.match(ui, /no receipt, idempotency key, or atomic consume-and-persist API/);
    assert.doesNotMatch(ui, /ConsumeEntitlement/);
    assert.match(ui, /get_skill\('uefn-umg-ui'\)/);
    assert.ok(ui.split('\n').length < 32);

    for (const rel of ['skills/uefn-inventory/SKILL.md', 'skills/uefn-itemization/SKILL.md']) {
      const text = read(rel);
      assert.match(text, /get_skill\('uefn-multiplayer-state'\)/);
      assert.match(text, /get_skill\('UI'\)/);
      assert.match(text, /uefn-ui/);
      assert.match(text, /no receipt, idempotency key, or atomic consume-and-persist API/);
      assert.doesNotMatch(text, /ConsumeEntitlement/);
      assert.doesNotMatch(text, /record a pending operation/);
    }

    const contracts = read('skills/uefn-tool-contracts/SKILL.md');
    assert.match(contracts, /place_prop/);
    assert.match(contracts, /raw StaticMesh is refused/);
    assert.match(contracts, /does not create materials, UMG, meshes, textures, Niagara, or imported files/);
    assert.match(contracts, /2743365/);
    assert.doesNotMatch(contracts, /create_asset|import_asset/);

    for (const text of [p4, pitfalls, perf, mp, contracts]) {
      assert.doesNotMatch(text, machines);
      assert.doesNotMatch(text, /8731-2682-3263/);
      assert.doesNotMatch(text, /475ff691/);
    }
    for (const rel of [
      'uefn-p4/SKILL.md',
      'uefn-verse-pitfalls/SKILL.md',
      'uefn-performance-audit/SKILL.md',
      'uefn-multiplayer-state/SKILL.md',
      'uefn-inventory/SKILL.md',
      'uefn-itemization/SKILL.md',
      'uefn-tool-contracts/SKILL.md',
      'UI/SKILL.md',
    ]) {
      assert.equal(read(`plugins/uefnmcp/skills/${rel}`), read(`skills/${rel}`), rel);
    }
  });



  it('registers teleport_player_to_viewport and ensure_editor_keybinds as default tools', () => {
    assert.match(serverJs, /server\.tool\(\s*'teleport_player_to_viewport'/);
    assert.match(serverJs, /server\.tool\(\s*'ensure_editor_keybinds'/);
    assert.match(serverJs, /inside a mesh/);
    assert.match(serverJs, /teleport_player_to_viewport/);
    assert.match(read('src/session-control.js'), /ValkyrieTeleportPlayerViewport/);
    assert.match(read('src/session-control.js'), /ensureEditorKeybinds/);
    assert.match(read('client/init_unreal.py'), /ValkyrieTeleportPlayerViewport/);
    assert.match(read('scripts/smoke.js'), /'teleport_player_to_viewport'/);
    assert.match(read('scripts/smoke.js'), /'ensure_editor_keybinds'/);
  });

  it('place_verse_device is a registered CLIENT tool', () => {
    assert.match(serverJs, /server\.tool\(\s*'place_verse_device'/);
    assert.match(serverJs, /server\.tool\(\s*'list_verse_devices'/);
    assert.match(read('scripts/smoke.js'), /'place_verse_device'/);
    assert.match(read('scripts/smoke.js'), /'list_verse_devices'/);
    assert.match(read('src/place-verse-device.js'), /spawn_actor_from_object/);
    assert.match(serverJs, /place_verse_device/);
    assert.match(serverJs, /\/ExampleProject\/_Verse\.Verse-Scripts-LootSystem-loot_spawner_controller/);
    assert.doesNotMatch(serverJs, /\/CityOfBrains\/_Verse/);
  });

  it('hosted playbook stubs point at list_skills / get_skill by folder id', () => {
    const hosted = [
      ['skills/epic-valkyrie-mcp/SKILL.md', 'epic-valkyrie-mcp'],
      ['skills/uefn-playtesting/SKILL.md', 'uefn-playtesting'],
      ['skills/uefn-production-loops/SKILL.md', 'uefn-production-loops'],
      ['skills/uefn-python-scripting/SKILL.md', 'uefn-python-scripting'],
      ['skills/uefn-verse-pitfalls/SKILL.md', 'uefn-verse-pitfalls'],
      ['skills/uefn-level-scripting/SKILL.md', 'uefn-level-scripting'],
      ['skills/uefn-day-sequence/SKILL.md', 'uefn-day-sequence'],
      ['skills/uefn-scene-building/SKILL.md', 'uefn-scene-building'],
      ['skills/uefn-scene-graph-perception/SKILL.md', 'uefn-scene-graph-perception'],
      ['skills/uefn-scene-building/uefn-building/SKILL.md', 'uefn-building'],
      ['skills/uefn-scene-building/uefn-scene-graph-kits/SKILL.md', 'uefn-scene-graph-kits'],
      ['skills/UI/SKILL.md', 'UI'],
      ['skills/uefn-ui-artist/SKILL.md', 'uefn-ui-artist'],
      ['skills/uefn-characters/SKILL.md', 'uefn-characters'],
      ['skills/uefn-character-import/SKILL.md', 'uefn-character-import'],
      ['skills/blender-to-uefn/SKILL.md', 'blender-to-uefn'],
      ['skills/blender-character-interchange/SKILL.md', 'blender-character-interchange'],
      ['skills/uefn-character-animation/SKILL.md', 'uefn-character-animation'],
      ['skills/uefn-stylized-characters/SKILL.md', 'uefn-stylized-characters'],
      ['skills/uefn-modular-characters/SKILL.md', 'uefn-modular-characters'],
      ['skills/uefn-npc-personas/SKILL.md', 'uefn-npc-personas'],
      ['skills/uefn-scene-graph-vehicles/SKILL.md', 'uefn-scene-graph-vehicles'],
      ['skills/uefn-geometry-bake-and-prune/SKILL.md', 'uefn-geometry-bake-and-prune'],
      ['skills/uefn-ai-crew-production/SKILL.md', 'uefn-ai-crew-production'],
      ['skills/uefn-tag-driven-gameplay/SKILL.md', 'uefn-tag-driven-gameplay'],
      ['skills/uefn-scene-graph-props/SKILL.md', 'uefn-scene-graph-props'],
      ['skills/uefn-editor-production-pitfalls/SKILL.md', 'uefn-editor-production-pitfalls'],
      ['skills/uefn-ai-generated-heads/SKILL.md', 'uefn-ai-generated-heads'],
      ['skills/uefn-asset-org/SKILL.md', 'uefn-asset-org'],
      ['skills/uefn-materials/SKILL.md', 'uefn-materials'],
      ['skills/uefn-asset-validation/SKILL.md', 'uefn-asset-validation'],
      ['skills/uefn-vcol-items/SKILL.md', 'uefn-vcol-items'],
      ['skills/uefn-itemization/SKILL.md', 'uefn-itemization'],
      ['skills/uefn-inventory/SKILL.md', 'uefn-inventory'],
      ['skills/uefn-loot-pools/SKILL.md', 'uefn-loot-pools'],
      ['skills/uefn-custom-weapons/SKILL.md', 'uefn-custom-weapons'],
      ['skills/uefn-verse-naming/SKILL.md', 'uefn-verse-naming'],
      ['skills/uefn-p4/SKILL.md', 'uefn-p4'],
      ['skills/uefn-lore/SKILL.md', 'uefn-lore'],
      ['skills/uefn-concept-mode/SKILL.md', 'uefn-concept-mode'],
      ['skills/uefn-multiplayer-state/SKILL.md', 'uefn-multiplayer-state'],
      ['skills/uefn-welcome/SKILL.md', 'uefn-welcome'],
      ['skills/uefn-production-workflow/SKILL.md', 'uefn-production-workflow'],
      ['skills/uefn-environment-dressing/SKILL.md', 'uefn-environment-dressing'],
      ['skills/uefn-epic-update-troubleshooting/SKILL.md', 'uefn-epic-update-troubleshooting'],
      ['skills/uefn-editor-dialogs/SKILL.md', 'uefn-editor-dialogs'],
      ['skills/uefn-performance-audit/SKILL.md', 'uefn-performance-audit'],
      ['skills/uefn-mcp-connectivity/SKILL.md', 'uefn-mcp-connectivity'],
      ['skills/uefn-tool-contracts/SKILL.md', 'uefn-tool-contracts'],
      ['skills/verse-change-workflow/SKILL.md', 'verse-change-workflow'],
      ['skills/uefn-progression-quests/SKILL.md', 'uefn-progression-quests'],
      ['skills/uefn-in-island-transactions/SKILL.md', 'uefn-in-island-transactions'],
      ['skills/uefn-creator-publishing/SKILL.md', 'uefn-creator-publishing'],
      ['skills/uefn-audio/SKILL.md', 'uefn-audio'],
      ['skills/uefn-audio/uefn-audio-metasound/SKILL.md', 'uefn-audio-metasound'],
      ['skills/uefn-audio/uefn-audio-attenuation/SKILL.md', 'uefn-audio-attenuation'],
      ['skills/uefn-audio/uefn-audio-mixer/SKILL.md', 'uefn-audio-mixer'],
      ['skills/uefn-audio/uefn-audio-clips/SKILL.md', 'uefn-audio-clips'],
      ['skills/uefn-audio/uefn-audio-patchwork/SKILL.md', 'uefn-audio-patchwork'],
      ['skills/uefn-audio/uefn-audio-sync/SKILL.md', 'uefn-audio-sync'],
      ['skills/uefn-audio/uefn-audio-optimize/SKILL.md', 'uefn-audio-optimize'],
      ['skills/uefn-audio/uefn-audio-midi/SKILL.md', 'uefn-audio-midi'],
    ];
    for (const [rel, id] of hosted) {
      const text = read(rel);
      assert.match(text, new RegExp(`get_skill\\('${id}'\\)`));
      assert.match(text, /list_skills/);
      assert.match(text, /Do not invent parallel flows/);
      assert.match(text, /call_hosted_mcp/);
      const lineCap = rel === 'skills/UI/SKILL.md' ? 32 : 30;
      assert.ok(text.split('\n').length < lineCap, `${rel} should stay a short stub`);
    }

    const dayParent = read('skills/uefn-level-scripting/SKILL.md');
    assert.match(dayParent, /get_skill\('uefn-day-sequence'\)/);
    assert.match(dayParent, /alias `day-sequence`/);
    assert.match(dayParent, /child of `get_skill\('uefn-level-scripting'\)`/);
    const lootParent = read('skills/uefn-inventory/SKILL.md');
    assert.match(lootParent, /get_skill\('uefn-loot-pools'\)/);
    assert.match(lootParent, /alias `loot-pool`/);
    assert.match(lootParent, /child of `get_skill\('uefn-inventory'\)`/);
    const perceptionParent = read('skills/uefn-scene-building/SKILL.md');
    assert.match(perceptionParent, /get_skill\('uefn-scene-graph-perception'\)/);
    assert.match(perceptionParent, /child of `get_skill\('uefn-scene-building'\)`/);
    assert.match(perceptionParent, /get_skill\('uefn-verse-pitfalls'\)/);
    assert.match(read('skills/epic-valkyrie-mcp/SKILL.md'), /Fab Toolset/);
    assert.doesNotMatch(read('skills/epic-valkyrie-mcp/SKILL.md'), /uefn-day-sequence|uefn-loot-pools|uefn-scene-graph-perception/);
    for (const rel of ['AGENTS.md', 'CLAUDE.md', 'src/server.js', 'scripts/print-mcp-config.mjs', 'README.md']) {
      const text = read(rel);
      assert.match(text, /get_skill\('uefn-day-sequence'\)|`uefn-day-sequence`/, rel);
      assert.match(text, /uefn-loot-pools/, rel);
      assert.match(text, /uefn-scene-graph-perception/, rel);
      assert.match(text, /uefn-level-scripting/, rel);
      assert.match(text, /uefn-inventory/, rel);
      assert.match(text, /uefn-scene-building/, rel);
    }

    const kits = read('skills/uefn-scene-building/uefn-scene-graph-kits/SKILL.md');
    assert.match(kits, /compile_check/);
    assert.match(kits, /search_digest/);
    assert.match(kits, /author_scene_graph_entities/);
    assert.match(kits, /Not for:/);
    assert.doesNotMatch(kits, /SpawnProp cap/);
    assert.doesNotMatch(kits, /100\/200/);

    for (const rel of ['src/server.js', 'AGENTS.md', 'scripts/print-mcp-config.mjs']) {
      const text = read(rel);
      assert.match(text, /get_skill\('uefn-playtesting'\)/);
      assert.match(text, /get_skill\('uefn-production-loops'\)/);
      assert.match(text, /enable_toolset\('playtest'\)/);
    }
    assert.match(read('docs/PLAYTESTING-SUITE.md'), /kind":"deterministic"/);
    assert.doesNotMatch(read('docs/PLAYTESTING-SUITE.md'), /kind":"validation"/);
    const legacyPlaytesting = read('skills/uefn-jev-playtesting/SKILL.md');
    assert.match(legacyPlaytesting, /deprecated/i);
    assert.match(legacyPlaytesting, /get_skill\('uefn-playtesting'\)/);

    const naming = read('skills/uefn-verse-naming/SKILL.md');
    assert.match(naming, /Epic Verse style/);
    assert.match(naming, /Categories/);
    assert.match(naming, /ToolTip/);

    const transactions = read('skills/uefn-in-island-transactions/SKILL.md');
    assert.match(transactions, /get_skill\('UI'\)/);
    assert.match(transactions, /Playbook only/);
    assert.match(transactions, /sell for V-Bucks/i);
    assert.match(transactions, /island-purchases/);
    assert.match(transactions, /offer-validation/);
    assert.match(transactions, /vbucks/);
    assert.match(transactions, /in-island-transactions/);
    assert.match(transactions, /FORT-1181959/);
    assert.match(transactions, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.doesNotMatch(transactions, /BuyOffer|GetEntitlementChangedEvent/);
    assert.ok(transactions.split('\n').length < 30);
    const ui = read('skills/UI/SKILL.md');
    assert.match(ui, /get_skill\('uefn-in-island-transactions'\)/);
    assert.match(ui, /get_skill\('uefn-ui-artist'\)/);
    assert.match(ui, /get_skill\('uefn-umg-ui'\)/);
    assert.match(ui, /Widget Blueprint first/);
    assert.match(ui, /get_skill\('uefn-npc-personas'\)/);
    assert.match(ui, /CommitSayEvent/);
    assert.match(ui, /StopSayEvent/);
    assert.match(ui, /ui-artist/);
    assert.match(ui, /island-purchases/);
    assert.match(ui, /Sell for V-Bucks/);
    assert.ok(ui.split('\n').length < 32);
    const level = read('skills/uefn-level-scripting/SKILL.md');
    assert.match(level, /Conversation device/);
    assert.match(level, /get_skill\('uefn-npc-personas'\)/);
    assert.ok(level.split('\n').length < 30);
    const artist = read('skills/uefn-ui-artist/SKILL.md');
    assert.match(artist, /^name: uefn-ui-artist$/m);
    assert.match(artist, /When to use/);
    assert.match(artist, /What it does not do/);
    assert.match(artist, /get_skill\('UI'\)/);
    assert.match(artist, /get_skill\('uefn-ui-artist'\)/);
    assert.match(artist, /call_hosted_mcp/);
    assert.match(artist, /ui-artist/);
    assert.match(artist, /uefn-ui-native-authoring/);
    assert.match(artist, /get_skill\('uefn-umg-ui'\)/);
    assert.match(artist, /Widget Blueprint first/);
    const nativeUi = read('skills/uefn-ui-native-authoring/SKILL.md');
    assert.match(nativeUi, /get_skill\('uefn-umg-ui'\)/);
    assert.match(nativeUi, /Widget Blueprint first/);
    assert.match(artist, /Playbook only/);
    assert.match(artist, /No CLIENT tool/);
    assert.doesNotMatch(artist, /CityOfBrains|rin-lap|kristale|char-lead|WBP_COB|MI_COBUI|UEFN-120[03]|UEFN-1136/);
    assert.equal(existsSync(join(ROOT, 'skills/uefn-ui-artist/references')), false);
    assert.ok(artist.split('\n').length < 30);
    const characterIds = [
      ['uefn-characters', ['characters', 'uefn-character-artist', 'character-artist', 'custom-characters']],
      ['uefn-character-import', ['character-import', 'custom-npc', 'npc-import']],
      ['blender-to-uefn', ['blender', 'fbx-import', 'uefn-blender']],
      ['uefn-character-animation', ['character-animation', 'character-clips', 'retarget-animation']],
      ['uefn-stylized-characters', ['stylized-characters', 'cartoon-characters', 'toon-characters']],
      ['uefn-modular-characters', ['modular-characters', 'character-parts']],
      ['uefn-npc-personas', ['persona', 'personas', 'conversations', 'uefn-conversations', 'llm-npc', 'llm-characters', 'structured-output', 'prompt-editor']],
    ];
    const parent = read('skills/uefn-characters/SKILL.md');
    for (const child of ['uefn-character-import', 'blender-to-uefn', 'blender-character-interchange', 'uefn-character-animation', 'uefn-stylized-characters', 'uefn-modular-characters', 'uefn-npc-personas']) {
      assert.match(parent, new RegExp(`get_skill\\('${child}'\\)`));
    }
    for (const [id, aliases] of characterIds) {
      const text = read(`skills/${id}/SKILL.md`);
      assert.match(text, new RegExp(`^name: ${id}$`, 'm'));
      assert.match(text, /When to use/);
      assert.match(text, /What it does not do/);
      assert.match(text, new RegExp(`get_skill\\('${id}'\\)`));
      assert.match(text, /call_hosted_mcp/);
      assert.match(text, /Playbook only/);
      if (id === 'blender-to-uefn') {
        assert.doesNotMatch(text, /No CLIENT tool/);
        assert.match(text, /not MCP tools/);
        assert.match(text, /no editor connection/);
        assert.match(text, /get_skill\('blender-character-interchange'\)/);
        for (const file of [
          'scripts/export_uefn_fbx.py',
          'scripts/export_character.py',
          'scripts/inspect_fbx.py',
          'scripts/inspect_character.py',
          'scripts/check_logo_uv.py',
          'scripts/render_preview.py',
          'scripts/run_blender_jobs.py',
          'data/device-rest-cm.csv',
          'data/arkit-map.csv',
          'examples/',
        ]) assert.match(text, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      } else {
        assert.match(text, /No CLIENT tool/);
      }
      if (id === 'uefn-modular-characters') {
        assert.match(text, /MutableLabTools/);
        assert.match(text, /stock Unreal Editor only, not UEFN/);
        assert.match(text, /Bake output is migrated into UEFN/);
        assert.match(text, /scripts\/build_example\.py/);
        assert.match(text, /scripts\/check_modular_parts\.py/);
        assert.match(text, /not MCP tools/);
      }
      assert.match(text, /Operate autonomously/);
      assert.match(text, /Never ask the user/);
      assert.match(text, /never wait for the user/);
      for (const alias of aliases) assert.match(text, new RegExp(alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      if (id !== 'uefn-characters') assert.match(text, /get_skill\('uefn-characters'\)/);
      assert.doesNotMatch(text, /CityOfBrains|Biloxi|VerseIsland|studio's|source studio|GameDev|references\//);
      assert.equal(existsSync(join(ROOT, 'skills', id, 'references')), false);
      assert.ok(text.split('\n').length < 30, id);
    }
    const interchange = read('skills/blender-character-interchange/SKILL.md');
    assert.match(interchange, /^name: blender-character-interchange$/m);
    assert.match(interchange, /When to use/);
    assert.match(interchange, /What it does not do/);
    assert.match(interchange, /get_skill\('blender-character-interchange'\)/);
    assert.match(interchange, /get_skill\('blender-to-uefn'\)/);
    assert.match(interchange, /call_hosted_mcp/);
    assert.match(interchange, /Playbook only/);
    assert.match(interchange, /No CLIENT tool/);
    assert.match(interchange, /device-rest-cm\.csv/);
    assert.match(interchange, /arkit-map\.csv/);
    assert.doesNotMatch(interchange, /CityOfBrains|Biloxi|VerseIsland|studio's|source studio|GameDev|references\//);
    assert.ok(interchange.split('\n').length < 30);
    const personas = read('skills/uefn-npc-personas/SKILL.md');
    assert.match(personas, /persona_component/);
    assert.match(personas, /Persona Modifier/);
    assert.match(personas, /Conversation device/);
    assert.match(personas, /get_skill\('uefn-level-scripting'\)/);
    assert.match(personas, /CommitSayEvent/);
    assert.match(personas, /StopSayEvent/);
    assert.match(personas, /get_skill\('UI'\)/);
    assert.match(personas, /uefn-ui/);
    assert.match(personas, /get_skill\('epic-valkyrie-mcp'\)/);
    assert.doesNotMatch(personas, /server\.tool/);
    const productionIds = [
      ['uefn-scene-graph-vehicles', ['scene-graph-vehicles', 'sg-vehicles', 'ai-traffic'], /author_scene_graph_entities/],
      ['uefn-geometry-bake-and-prune', ['geometry-bake', 'geometry-prune', 'bake-and-prune'], /build_performance_audit/],
      ['uefn-ai-crew-production', ['ai-crew', 'crew-production'], /Submit stays human-gated/],
      ['uefn-tag-driven-gameplay', ['tag-driven', 'gameplay-tags'], /search_digest/],
      ['uefn-scene-graph-props', ['scene-graph-props', 'sg-props'], /author_scene_graph_entities/],
      ['uefn-editor-production-pitfalls', ['editor-pitfalls', 'production-pitfalls'], /get_editor_dialogs/],
      ['uefn-ai-generated-heads', ['ai-heads', 'generated-heads'], /real-person likeness is out of scope/],
    ];
    for (const [id, aliases, clientNote] of productionIds) {
      const text = read(`skills/${id}/SKILL.md`);
      assert.match(text, new RegExp(`^name: ${id}$`, 'm'));
      assert.match(text, /When to use/);
      assert.match(text, /What it does not do/);
      assert.match(text, new RegExp(`get_skill\\('${id}'\\)`));
      assert.match(text, /call_hosted_mcp/);
      assert.match(text, /Playbook only/);
      assert.match(text, /No CLIENT tool/);
      assert.match(text, clientNote);
      for (const alias of aliases) assert.match(text, new RegExp(alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.doesNotMatch(text, /CityOfBrains|Biloxi|VerseIsland|studio's|source studio|GameDev|references\/|DRAFT for hosted intake/);
      assert.equal(existsSync(join(ROOT, 'skills', id, 'references')), false);
      assert.ok(text.split('\n').length < 30, id);
    }
    const publishing = read('skills/uefn-creator-publishing/SKILL.md');
    assert.match(publishing, /get_skill\('uefn-production-workflow'\)/);
    assert.match(publishing, /publish this island/i);
    assert.match(publishing, /creator-portal/);
    assert.match(publishing, /publish-island/);
    assert.match(publishing, /iarc/);
    assert.match(publishing, /No CLIENT publish/);
    assert.ok(publishing.split('\n').length < 30);
    const update = read('skills/uefn-epic-update-troubleshooting/SKILL.md');
    const txLine = update.split('\n').find((line) => line.startsWith('**In-Island Transactions'));
    assert.match(txLine, /FORT-1181959/);
    assert.match(txLine, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.doesNotMatch(txLine, /uefn-in-island-transactions/);
    assert.match(update, /get_skill\('uefn-creator-publishing'\)/);
    assert.ok(update.split('\n').length < 30);
    for (const rel of ['skills/uefn-welcome/SKILL.md', 'skills/uefn-tool-contracts/SKILL.md']) {
      const text = read(rel);
      assert.match(text, /get_skill\('uefn-in-island-transactions'\)/, rel);
      assert.match(text, /get_skill\('uefn-creator-publishing'\)/, rel);
      assert.match(text, /Publish this island/, rel);
      assert.ok(text.split('\n').length < 30, rel);
    }
    for (const rel of [
      'UI/SKILL.md',
      'uefn-ui-artist/SKILL.md',
      'uefn-characters/SKILL.md',
      'uefn-character-import/SKILL.md',
      'blender-to-uefn/SKILL.md',
      'blender-character-interchange/SKILL.md',
      'uefn-character-animation/SKILL.md',
      'uefn-stylized-characters/SKILL.md',
      'uefn-modular-characters/SKILL.md',
      'uefn-npc-personas/SKILL.md',
      'uefn-scene-graph-vehicles/SKILL.md',
      'uefn-geometry-bake-and-prune/SKILL.md',
      'uefn-ai-crew-production/SKILL.md',
      'uefn-tag-driven-gameplay/SKILL.md',
      'uefn-scene-graph-props/SKILL.md',
      'uefn-editor-production-pitfalls/SKILL.md',
      'uefn-ai-generated-heads/SKILL.md',
      'uefn-welcome/SKILL.md',
      'uefn-tool-contracts/SKILL.md',
      'uefn-in-island-transactions/SKILL.md',
      'uefn-creator-publishing/SKILL.md',
    ]) {
      assert.equal(read(`plugins/uefnmcp/skills/${rel}`), read(`skills/${rel}`), rel);
    }
    assert.match(serverJs, /get_skill\('uefn-in-island-transactions'\)/);
    assert.match(serverJs, /get_skill\('uefn-ui-artist'\)/);
    assert.match(serverJs, /get_skill\('uefn-umg-ui'\)/);
    assert.match(serverJs, /get_skill\('uefn-characters'\)/);
    assert.match(serverJs, /get_skill\('uefn-character-import'\)/);
    assert.match(serverJs, /get_skill\('blender-to-uefn'\)/);
    for (const id of ['uefn-canvas', 'uefn-island-metrics']) {
      const pointer = `get_skill('${id}')`;
      for (const rel of ['src/server.js', 'AGENTS.md', 'README.md', `skills/${id}/SKILL.md`]) {
        assert.ok(read(rel).includes(pointer), `${rel} should point to ${id}`);
      }
      const stub = read(`skills/${id}/SKILL.md`);
      assert.ok(stub.split('\n').length < 15, id);
      assert.match(stub, /call_hosted_mcp/);
    }
    assert.match(serverJs, /get_skill\('blender-character-interchange'\)/);
    assert.match(serverJs, /get_skill\('uefn-character-animation'\)/);
    assert.match(serverJs, /get_skill\('uefn-stylized-characters'\)/);
    assert.match(serverJs, /get_skill\('uefn-modular-characters'\)/);
    assert.match(serverJs, /get_skill\('uefn-npc-personas'\)/);
    for (const id of ['uefn-scene-graph-vehicles', 'uefn-geometry-bake-and-prune', 'uefn-ai-crew-production', 'uefn-tag-driven-gameplay', 'uefn-scene-graph-props', 'uefn-editor-production-pitfalls', 'uefn-ai-generated-heads']) {
      assert.match(serverJs, new RegExp(`get_skill\\('${id}'\\)`));
      assert.match(read('AGENTS.md'), new RegExp(`get_skill\\('${id}'\\)`));
      assert.match(read('CLAUDE.md'), new RegExp(`get_skill\\('${id}'\\)`));
      assert.match(read('README.md'), new RegExp(`\\| \`skills\\/${id}\` \\| HOSTED stub \\|`));
      assert.match(read('scripts/print-mcp-config.mjs'), new RegExp(`get_skill\\('${id}'\\)`));
      assert.match(read('src/toolsets.js'), new RegExp(id));
    }
    assert.match(serverJs, /child of get_skill\('uefn-production-workflow'\)/);
    assert.match(serverJs, /island-purchases/);
    assert.match(serverJs, /creator-portal/);
    assert.match(read('AGENTS.md'), /get_skill\('uefn-in-island-transactions'\)/);
    assert.match(read('AGENTS.md'), /get_skill\('uefn-ui-artist'\)/);
    assert.match(read('AGENTS.md'), /get_skill\('uefn-umg-ui'\)/);
    assert.match(read('AGENTS.md'), /get_skill\('uefn-characters'\)/);
    assert.match(read('AGENTS.md'), /get_skill\('uefn-npc-personas'\)/);
    assert.match(read('AGENTS.md'), /get_skill\('uefn-creator-publishing'\)/);
    assert.match(read('CLAUDE.md'), /get_skill\('uefn-ui-artist'\)/);
    assert.match(read('CLAUDE.md'), /get_skill\('uefn-umg-ui'\)/);
    assert.match(read('CLAUDE.md'), /get_skill\('uefn-characters'\)/);
    assert.match(read('CLAUDE.md'), /get_skill\('uefn-npc-personas'\)/);
    assert.match(read('README.md'), /\| `skills\/uefn-ui-artist` \| HOSTED stub \|/);
    assert.match(read('README.md'), /uefn-umg-ui/);
    assert.match(read('README.md'), /get_skill\('uefn-umg-ui'\)/);
    assert.match(read('README.md'), /\| `skills\/uefn-characters` \| HOSTED stub \|/);
    assert.match(read('README.md'), /\| `skills\/uefn-character-import` \| HOSTED stub \|/);
    assert.match(read('README.md'), /\| `skills\/blender-to-uefn` \| HOSTED stub \|/);
    assert.match(read('README.md'), /\| `skills\/blender-character-interchange` \| HOSTED stub \|/);
    assert.match(read('README.md'), /\| `skills\/uefn-character-animation` \| HOSTED stub \|/);
    assert.match(read('README.md'), /\| `skills\/uefn-stylized-characters` \| HOSTED stub \|/);
    assert.match(read('README.md'), /\| `skills\/uefn-modular-characters` \| HOSTED stub \|/);
    assert.match(read('README.md'), /\| `skills\/uefn-npc-personas` \| HOSTED stub \|/);
    assert.doesNotMatch(read('README.md'), /UI Artist playbook/);
    assert.doesNotMatch(read('README.md'), /DRAFT for hosted intake/);
    assert.match(read('scripts/print-mcp-config.mjs'), /get_skill\('uefn-in-island-transactions'\)/);
    assert.match(read('scripts/print-mcp-config.mjs'), /get_skill\('uefn-ui-artist'\)/);
    assert.match(read('scripts/print-mcp-config.mjs'), /get_skill\('uefn-umg-ui'\)/);
    assert.match(read('scripts/print-mcp-config.mjs'), /get_skill\('uefn-characters'\)/);
    assert.match(read('scripts/print-mcp-config.mjs'), /get_skill\('uefn-npc-personas'\)/);
    assert.match(read('scripts/print-mcp-config.mjs'), /get_skill\('uefn-creator-publishing'\)/);
    assert.match(read('src/toolsets.js'), /uefn-ui-artist/);
    assert.match(read('src/toolsets.js'), /uefn-umg-ui/);
    assert.match(read('src/toolsets.js'), /uefn-characters/);
    assert.match(read('src/toolsets.js'), /uefn-npc-personas/);
    assert.match(read('src/toolsets.js'), /blender-to-uefn/);
    assert.match(read('src/toolsets.js'), /blender-character-interchange/);
    assert.match(read('AGENTS.md'), /get_skill\('blender-character-interchange'\)/);
    assert.match(read('CLAUDE.md'), /get_skill\('blender-character-interchange'\)/);
    assert.match(read('scripts/print-mcp-config.mjs'), /get_skill\('blender-character-interchange'\)/);
    assert.match(read('src/toolsets.js'), /uefn-in-island-transactions/);
    assert.match(read('src/toolsets.js'), /get_skill\('uefn-creator-publishing'\)/);
    assert.doesNotMatch(read('src/error-parser.js'), /uefn-in-island-transactions|uefn-ui-artist|uefn-characters|uefn-character-import|blender-to-uefn|uefn-character-animation|uefn-stylized-characters|uefn-modular-characters|uefn-npc-personas|uefn-scene-graph-vehicles|uefn-geometry-bake-and-prune|uefn-ai-crew-production|uefn-tag-driven-gameplay|uefn-scene-graph-props|uefn-editor-production-pitfalls|uefn-ai-generated-heads/);
    const parser = read('src/error-parser.js');
    assert.equal((parser.match(/uefn-creator-publishing/g) || []).length, 4);
    assert.doesNotMatch(serverJs, /server\.tool\(\s*'[^']*ui-artist'/);
    assert.doesNotMatch(serverJs, /server\.tool\(\s*'[^']*character/);
    assert.doesNotMatch(serverJs, /server\.tool\(\s*'[^']*persona/);
    assert.doesNotMatch(serverJs, /server\.tool\(\s*'[^']*blender/);
    assert.doesNotMatch(serverJs, /server\.tool\(\s*'publish_/);
    assert.doesNotMatch(serverJs, /server\.tool\(\s*'upload_/);
    assert.doesNotMatch(serverJs, /server\.tool\(\s*'offer_/);
  });

  it('public playtesting capabilities use generic names and the canonical hosted pointer', () => {
    for (const rel of ['src/server.js', 'src/toolsets.js', 'src/playtest-tools.js', 'README.md', 'AGENTS.md', 'CLAUDE.md',
      'docs/PLAYTESTING-SUITE.md', 'skills/uefn-playtesting/SKILL.md', 'plugins/uefnmcp/skills/uefn-playtesting/SKILL.md']) {
      assert.doesNotMatch(read(rel), /\bJev\b|\bSol\b|uefn-jev-playtesting|jev-1\./i, rel);
    }
    assert.match(read('src/toolsets.js'), /hosted_skills: \['uefn-playtesting'/);
  });

  it('points Linux server cook failures (FORT-1201205) at the hosted publishing skill', () => {
    const files = [
      'skills/uefn-creator-publishing/SKILL.md',
      'plugins/uefnmcp/skills/uefn-creator-publishing/SKILL.md',
      'AGENTS.md',
      'CLAUDE.md',
      'src/server.js',
      'src/toolsets.js',
      'scripts/print-mcp-config.mjs',
    ];
    assert.equal(
      read('skills/uefn-creator-publishing/SKILL.md'),
      read('plugins/uefnmcp/skills/uefn-creator-publishing/SKILL.md'),
    );
    assert.ok(read('skills/uefn-creator-publishing/SKILL.md').split('\n').length < 30);
    for (const rel of files) {
      const text = read(rel);
      const expected = rel === 'src/server.js' ? 2 : 1;
      assert.equal(text.split('FORT-1201205').length - 1, expected, rel);
      let from = 0;
      while (from < text.length) {
        const at = text.indexOf('Linux server cook failures (Epic FORT-1201205, since 21 Nov 2026)', from);
        if (at < 0) break;
        const hit = text.slice(at, at + 520);
        assert.match(hit, /cook\.timeout \/ cookplugin\.cookfailure \/ versebuildscripterror on linux-server-vm/, rel);
        assert.match(hit, /ServerReadyForClientsTimeout \/ FailedToBuildManifestServer/, rel);
        assert.match(hit, /Content Download Error #2/, rel);
        assert.match(hit, /while client cooks and edit sessions work/, rel);
        assert.match(hit, /likely Epic server-side problem/, rel);
        assert.match(hit, /don\\?'t edit Verse or re-push repeatedly/, rel);
        assert.match(hit, /get_skill\(\\?'uefn-creator-publishing\\?'\)/, rel);
        assert.doesNotMatch(hit, /ask the user|tell the user|wait for the user/i, rel);
        assert.doesNotMatch(hit, /[A-Za-z]:\\|GameDev|CityOfBrains/, rel);
        from = at + 1;
      }
    }
  });

  it('points the 23 Nov Verse VM rollback and FORT-1202592 at the hosted update skill', () => {
    const files = [
      'skills/uefn-epic-update-troubleshooting/SKILL.md',
      'plugins/uefnmcp/skills/uefn-epic-update-troubleshooting/SKILL.md',
      'skills/uefn-tool-contracts/SKILL.md',
      'plugins/uefnmcp/skills/uefn-tool-contracts/SKILL.md',
      'AGENTS.md',
      'CLAUDE.md',
      'src/server.js',
      'src/toolsets.js',
      'scripts/print-mcp-config.mjs',
    ];
    const verse = /The new Verse VM was rolled back on 23 Nov 2026 because it can affect persistent player data\. Live sessions use the previous VM, and creators need to take no action\. Details: `?get_skill\('uefn-epic-update-troubleshooting'\)`?/;
    const input = /On mobile, an Input Trigger set to Standard Action \(Fire\) fires twice per tap \(FORT-1202592, Needs Triage\)\. Use a Creative Input Action or debounce\. Details: `?get_skill\('uefn-epic-update-troubleshooting'\)`?/;
    assert.equal(
      read('skills/uefn-tool-contracts/SKILL.md'),
      read('plugins/uefnmcp/skills/uefn-tool-contracts/SKILL.md'),
    );
    const skill = read('skills/uefn-epic-update-troubleshooting/SKILL.md');
    const plugin = read('plugins/uefnmcp/skills/uefn-epic-update-troubleshooting/SKILL.md');
    assert.ok(skill.split('\n').length < 30);
    assert.ok(plugin.split('\n').length < 30);
    const skillVerse = skill.split('\n').find((line) => line.startsWith('**Verse VM (23 Nov 2026):**'));
    const pluginVerse = plugin.split('\n').find((line) => line.startsWith('**Verse VM (23 Nov 2026):**'));
    assert.equal(skillVerse, pluginVerse);
    assert.match(skillVerse, verse);
    const skillInput = skill.split('\n').find((line) => line.startsWith('**Input Trigger (FORT-1202592'));
    const pluginInput = plugin.split('\n').find((line) => line.startsWith('**Input Trigger (FORT-1202592'));
    assert.equal(skillInput, pluginInput);
    assert.match(skillInput, input);
    for (const rel of files) {
      const text = read(rel);
      assert.match(text, verse, rel);
      assert.match(text, input, rel);
      assert.match(text, /FORT-1202789/, rel);
      assert.match(text, /Turn Use Verse VM off/, rel);
      assert.match(text, /record that it was done/, rel);
      const fortAt = text.indexOf('Launch Session and Push Changes (FORT-1202789');
      assert.doesNotMatch(text.slice(fortAt, fortAt + 600), /ask the user|tell the user|wait for the user/i, rel);
      assert.doesNotMatch(text, /20 Nov 2026|Verse VM test window/, rel);
      const at = text.indexOf('The new Verse VM was rolled back on 23 Nov 2026');
      const hit = text.slice(at, at + 700);
      assert.doesNotMatch(hit, /FORT-1201205/, rel);
      assert.doesNotMatch(hit, /ask the user|tell the user|wait for the user/i, rel);
      assert.doesNotMatch(hit, /[A-Za-z]:\\|GameDev|CityOfBrains/, rel);
    }
  });


  it('audio skills are hierarchical hosted pointers; preset repair stays an editor script', () => {
    const pointers = [
      ['skills/uefn-audio/SKILL.md', 'uefn-audio'],
      ['skills/uefn-audio/uefn-audio-metasound/SKILL.md', 'uefn-audio-metasound'],
      ['skills/uefn-audio/uefn-audio-attenuation/SKILL.md', 'uefn-audio-attenuation'],
      ['skills/uefn-audio/uefn-audio-mixer/SKILL.md', 'uefn-audio-mixer'],
      ['skills/uefn-audio/uefn-audio-clips/SKILL.md', 'uefn-audio-clips'],
      ['skills/uefn-audio/uefn-audio-patchwork/SKILL.md', 'uefn-audio-patchwork'],
      ['skills/uefn-audio/uefn-audio-sync/SKILL.md', 'uefn-audio-sync'],
      ['skills/uefn-audio/uefn-audio-optimize/SKILL.md', 'uefn-audio-optimize'],
      ['skills/uefn-audio/uefn-audio-midi/SKILL.md', 'uefn-audio-midi'],
    ];
    for (const [rel, id] of pointers) {
      const text = read(rel);
      assert.match(text, new RegExp(`^name: ${id}$`, 'm'));
      assert.match(text, new RegExp(`get_skill\\('${id}'\\)`));
      assert.doesNotMatch(text, /uefn-metasounds/);
      assert.doesNotMatch(text, /Carnival|CityOfBrains|VehicleSystem|CL7839/i);
      assert.ok(text.split('\n').length < 30, `${rel} should stay a short pointer`);
    }
    const parent = read('skills/uefn-audio/SKILL.md');
    for (const id of [
      'uefn-audio-metasound',
      'uefn-audio-attenuation',
      'uefn-audio-mixer',
      'uefn-audio-clips',
      'uefn-audio-patchwork',
      'uefn-audio-sync',
      'uefn-audio-optimize',
      'uefn-audio-midi',
    ]) {
      assert.match(parent, new RegExp(`get_skill\\('${id}'\\)`));
    }
    for (const child of pointers.slice(1)) {
      assert.match(read(child[0]), /get_skill\('uefn-audio'\)/);
    }
    const metasound = read('skills/uefn-audio/uefn-audio-metasound/SKILL.md');
    assert.match(metasound, /preset_audio\.py/);
    assert.match(metasound, /\/ExampleProject/);
    assert.match(metasound, /read-only/i);
    assert.match(metasound, /MSS Play Random Loop/);
    assert.match(metasound, /MSS Play Random Oneshot/);
    assert.match(metasound, /Unreal Editor/);
    assert.match(metasound, /cannot add your own MetaSound nodes/);
    assert.doesNotMatch(metasound, /Import MetaSound/);
    assert.match(read('skills/uefn-audio/uefn-audio-optimize/SKILL.md'), /optimize_audio/);
    assert.match(read('skills/uefn-audio/uefn-audio-optimize/SKILL.md'), /measure_audio_loudness/);
    assert.match(read('skills/uefn-audio/uefn-audio-optimize/SKILL.md'), /-23 LUFS/);
    assert.match(read('skills/uefn-audio/uefn-audio-optimize/SKILL.md'), /\/ExampleProject/);
    assert.match(read('skills/uefn-audio/uefn-audio-midi/SKILL.md'), /audio_to_midi/);
    assert.match(read('skills/uefn-audio/uefn-audio-midi/SKILL.md'), /\/ExampleProject/);
    for (const rel of [
      'skills/uefn-audio/uefn-audio-attenuation/SKILL.md',
      'skills/uefn-audio/uefn-audio-mixer/SKILL.md',
      'skills/uefn-audio/uefn-audio-clips/SKILL.md',
      'skills/uefn-audio/uefn-audio-patchwork/SKILL.md',
      'skills/uefn-audio/uefn-audio-sync/SKILL.md',
    ]) {
      assert.match(read(rel), /Playbook only/);
    }

    const script = read('skills/uefn-audio/uefn-audio-metasound/scripts/preset_audio.py');
    assert.match(script, /def configure_presets/);
    assert.match(script, /\/ExampleProject/);
    assert.doesNotMatch(script, /Carnival|CityOfBrains|VehicleSystem|CL7839/i);
    assert.doesNotMatch(script, /references\/NATIVE_PRESETS|UEFN_632_VALIDATION|VEHICLE_PROVENANCE/);
    execFileSync('python3', ['-m', 'py_compile', join(ROOT, 'skills/uefn-audio/uefn-audio-metasound/scripts/preset_audio.py')], {
      stdio: 'pipe',
    });

    assert.match(serverJs, /get_skill\('uefn-audio-metasound'\)/);
    assert.match(serverJs, /get_skill\('uefn-audio-clips'\)/);
    assert.match(serverJs, /get_skill\('uefn-audio-patchwork'\)/);
    assert.match(serverJs, /get_skill\('uefn-audio-sync'\)/);
    assert.match(serverJs, /get_skill\('uefn-audio-optimize'\)/);
    assert.match(serverJs, /get_skill\('uefn-audio-midi'\)/);
    assert.match(serverJs, /server\.tool\(\s*'optimize_audio'/);
    assert.match(serverJs, /server\.tool\(\s*'measure_audio_loudness'/);
    assert.match(serverJs, /server\.tool\(\s*'audio_to_midi'/);
    assert.doesNotMatch(serverJs, /uefn-metasounds/);
    assert.match(serverJs, /preset_audio\.py/);
    const agents = read('AGENTS.md');
    assert.match(agents, /get_skill\('uefn-audio-metasound'\)/);
    assert.match(agents, /skills\/uefn-audio\/uefn-audio-metasound\/scripts\/preset_audio\.py/);
    assert.match(agents, /get_skill\('uefn-audio-optimize'\)/);
    assert.match(agents, /get_skill\('uefn-audio-midi'\)/);
    assert.match(agents, /optimize_audio/);
    assert.match(agents, /measure_audio_loudness/);
    assert.match(agents, /audio_to_midi/);
    assert.doesNotMatch(agents, /uefn-metasounds/);
    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /get_skill\('uefn-audio-metasound'\)/);
    assert.match(connect, /get_skill\('uefn-audio-clips'\)/);
    assert.match(connect, /get_skill\('uefn-audio-patchwork'\)/);
    assert.match(connect, /get_skill\('uefn-audio-sync'\)/);
    assert.match(connect, /get_skill\('uefn-audio-optimize'\)/);
    assert.match(connect, /get_skill\('uefn-audio-midi'\)/);
    assert.match(connect, /optimize_audio/);
    assert.match(connect, /measure_audio_loudness/);
    assert.match(connect, /audio_to_midi/);
    assert.doesNotMatch(connect, /uefn-metasounds/);
    assert.match(connect, /preset_audio\.py/);
  });

  it('local install skills stay full playbooks in this checkout', () => {
    for (const rel of [
      'skills/uefn-mcp-setup/SKILL.md',
      'skills/uefn-digest-search/SKILL.md',
      'skills/uefn-extend-tools/SKILL.md',
    ]) {
      const text = read(rel);
      if (rel === 'skills/uefn-mcp-setup/SKILL.md') {
        assert.match(text, /get_skill\('uefn-welcome'\)/);
        assert.match(text, /[Bb]efore inventing a first-session flow/);
      } else {
        assert.doesNotMatch(text, /get_skill\('/);
      }
      assert.ok(text.split('\n').length > 40, `${rel} should remain a local playbook`);
    }
  });

  it('uefn-performance-audit is a hosted pointer plus local scripts', () => {
    const text = read('skills/uefn-performance-audit/SKILL.md');
    assert.match(text, /^name: uefn-performance-audit$/m);
    assert.match(text, /get_skill\('uefn-performance-audit'\)/);
    assert.match(text, /\/ExampleProject/);
    assert.match(text, /do not upload/i);
    assert.match(text, /control the editor/i);
    assert.match(text, /delete content/i);
    for (const script of [
      'diagnose_memory_calculation.py',
      'collect_evidence.py',
      'export_timing_insights.py',
      'audit_capture_bundle.py',
      'build_performance_history.py',
      'package_skill.py',
    ]) {
      assert.match(text, new RegExp(script));
      assert.equal(existsSync(join(ROOT, 'skills/uefn-performance-audit/scripts', script)), true);
    }
    for (const gone of [
      'skills/uefn-performance-audit/ISLAND_PERFORMANCE_AUDIT_SYSTEM.md',
      'skills/uefn-performance-audit/PACKAGING.md',
      'skills/uefn-performance-audit/references/EPIC_MEMORY_OPTIMIZATION_KB.md',
      'skills/uefn-performance-audit/references/TIMING_INSIGHTS_SYSTEM.md',
      'skills/uefn-performance-audit/references/DOC_COVERAGE.json',
      'skills/uefn-performance-audit/references/RESULTS_CONTRACT.md',
      'skills/island-performance-audit/SKILL.md',
    ]) {
      assert.equal(existsSync(join(ROOT, gone)), false, gone);
    }
    for (const rel of ['README.md', 'AGENTS.md', 'CLAUDE.md', 'src/server.js', 'scripts/print-mcp-config.mjs']) {
      const index = read(rel);
      assert.match(index, /get_skill\('uefn-performance-audit'\)/, rel);
      assert.doesNotMatch(index, /island-performance-audit/, rel);
    }
  });

  it('launch_editor is a registered CLIENT tool wrapping relaunch_editor.ps1', () => {
    assert.match(serverJs, /server\.tool\(\s*'launch_editor'/);
    assert.match(serverJs, /client\/relaunch_editor\.ps1/);
    assert.match(read('scripts/smoke.js'), /'launch_editor'/);
  });


});

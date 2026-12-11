import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import {
  CORE_TOOLS,
  TOOLSET_IDS,
  TOOLSETS,
  classifiedToolNames,
  describeToolset,
  duplicateExclusiveTools,
  enableToolsetOnServer,
  inputSchemaJson,
  listToolsetCatalog,
  parseToolsetBoot,
  unclassifiedRegisteredTools,
} from '../src/toolsets.js';
import { z } from 'zod';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function parseText(result) {
  const text = result.content?.find((c) => c.type === 'text')?.text;
  assert.ok(text, 'tool result missing text');
  return JSON.parse(text);
}

async function connectServer(options) {
  const server = createUeFnMcpServer(options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'toolsets-test', version: '0' }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { server, client };
}

describe('VISL-450 toolset catalog', () => {
  it('lists the suggested groups plus core / p4 / session', () => {
    for (const id of ['core', 'verse', 'scene', 'skeletal', 'ui', 'digests', 'hosted', 'epic-peer', 'concept', 'p4', 'session', 'fab', 'materials', 'audio', 'epic-update', 'graph']) {
      assert.ok(TOOLSET_IDS.includes(id), `missing toolset ${id}`);
    }
    const catalog = listToolsetCatalog();
    assert.equal(catalog.ok, true);
    assert.equal(catalog.visibility, 'sdk-enable');
    for (const row of catalog.toolsets) {
      assert.ok(row.id && row.title && row.when_to_use);
      assert.equal(typeof row.tool_count, 'number');
      assert.equal(typeof row.enabled, 'boolean');
      assert.equal(typeof row.always_on, 'boolean');
    }
    const core = catalog.toolsets.find((t) => t.id === 'core');
    assert.equal(core.always_on, true);
    assert.equal(core.enabled, true);
    assert.ok(core.tool_count >= 15);
    assert.equal(catalog.toolsets.find((t) => t.id === 'skeletal').tool_count, 0);
  });

  it('exclusive tools are unique and core is always-on', () => {
    assert.deepEqual(duplicateExclusiveTools(), []);
    const core = TOOLSETS.find((t) => t.id === 'core');
    assert.deepEqual([...core.tools], [...CORE_TOOLS]);
    for (const name of ['list_toolsets', 'enable_toolset', 'get_toolset', 'compile_project', 'search_digest', 'search_hosted_kb']) {
      assert.ok(CORE_TOOLS.includes(name), name);
    }
    assert.ok(CORE_TOOLS.includes('run_editor_python'));
    assert.ok(CORE_TOOLS.includes('call_epic_mcp'));
    assert.ok(!TOOLSETS.find((t) => t.id === 'verse').tools.includes('run_editor_python'));
    assert.deepEqual(parseToolsetBoot({}, {}).enabledIds, ['core', 'verse', 'scene', 'session', 'ui']);
    assert.deepEqual(parseToolsetBoot({}, { UEFN_MCP_TOOLSETS: 'core' }).enabledIds, ['core']);
    assert.ok(TOOLSETS.find((t) => t.id === 'p4').tools.includes('p4'));
    assert.ok(TOOLSETS.find((t) => t.id === 'concept').tools.includes('write_project_doc'));
    assert.ok(!CORE_TOOLS.includes('write_project_doc'));
    assert.ok(TOOLSETS.find((t) => t.id === 'fab').tools.includes('prepare_fab_source'));
    assert.ok(!CORE_TOOLS.includes('prepare_fab_source'));
    assert.ok(TOOLSETS.find((t) => t.id === 'materials').tools.includes('convert_mesh_to_vcol'));
    assert.ok(TOOLSETS.find((t) => t.id === 'materials').hosted_skills.includes('uefn-vcol-items'));
    assert.ok(TOOLSETS.find((t) => t.id === 'audio').tools.includes('optimize_audio'));
    assert.ok(TOOLSETS.find((t) => t.id === 'audio').tools.includes('measure_audio_loudness'));
    assert.ok(TOOLSETS.find((t) => t.id === 'audio').tools.includes('audio_to_midi'));
    assert.ok(!CORE_TOOLS.includes('optimize_audio'));
    assert.ok(!CORE_TOOLS.includes('measure_audio_loudness'));
    assert.ok(!CORE_TOOLS.includes('audio_to_midi'));
    assert.ok(TOOLSETS.find((t) => t.id === 'epic-update').tools.includes('epic_update_state'));
    assert.ok(TOOLSETS.find((t) => t.id === 'epic-update').hosted_skills.includes('uefn-epic-update-troubleshooting'));
    assert.ok(!CORE_TOOLS.includes('epic_update_state'));
    const hosted = TOOLSETS.find((t) => t.id === 'hosted');
    for (const id of ['uefn-itemization', 'uefn-inventory', 'uefn-custom-weapons', 'uefn-welcome', 'uefn-in-island-transactions', 'uefn-ui-artist', 'uefn-characters', 'uefn-character-import', 'blender-to-uefn', 'blender-character-interchange', 'uefn-character-animation', 'uefn-stylized-characters', 'uefn-modular-characters', 'uefn-npc-personas', 'uefn-creator-publishing', 'uefn-upload-moderation-gate', 'uefn-scene-graph-vehicles', 'uefn-geometry-bake-and-prune', 'uefn-ai-crew-production', 'uefn-tag-driven-gameplay', 'uefn-scene-graph-props', 'uefn-editor-production-pitfalls', 'uefn-ai-generated-heads']) {
      assert.ok(hosted.hosted_skills.includes(id), `hosted missing ${id}`);
    }
    const skeletal = TOOLSETS.find((t) => t.id === 'skeletal');
    for (const id of ['uefn-characters', 'uefn-character-import', 'blender-to-uefn', 'blender-character-interchange', 'uefn-character-animation', 'uefn-stylized-characters', 'uefn-modular-characters', 'uefn-npc-personas', 'uefn-ai-generated-heads']) {
      assert.ok(skeletal.hosted_skills.includes(id), `skeletal missing ${id}`);
    }
    assert.ok(TOOLSETS.find((t) => t.id === 'scene').hosted_skills.includes('uefn-scene-graph-vehicles'));
    assert.ok(TOOLSETS.find((t) => t.id === 'scene').hosted_skills.includes('uefn-scene-graph-props'));
    assert.ok(TOOLSETS.find((t) => t.id === 'verse').hosted_skills.includes('uefn-tag-driven-gameplay'));
    assert.ok(TOOLSETS.find((t) => t.id === 'ui').hosted_skills.includes('uefn-editor-production-pitfalls'));
    assert.ok(TOOLSETS.find((t) => t.id === 'p4').hosted_skills.includes('uefn-ai-crew-production'));
    assert.ok(TOOLSETS.find((t) => t.id === 'performance').hosted_skills.includes('uefn-geometry-bake-and-prune'));
    assert.match(skeletal.when_to_use, /get_skill\('uefn-characters'\)/);
    assert.ok(hosted.hosted_skills.includes('uefn-canvas'));
    assert.ok(skeletal.hosted_skills.includes('uefn-canvas'));
    assert.match(skeletal.when_to_use, /get_skill\('uefn-canvas'\)/);
    assert.ok(hosted.hosted_skills.includes('uefn-island-metrics'));
    assert.ok(hosted.hosted_skills.includes('uefn-publishing-package'));
    assert.match(hosted.when_to_use, /get_skill\('uefn-island-metrics'\)/);
    assert.ok(TOOLSETS.find((t) => t.id === 'ui').hosted_skills.includes('uefn-ui-artist'));
    assert.ok(TOOLSETS.find((t) => t.id === 'ui').hosted_skills.includes('uefn-umg-ui'));
    assert.ok(hosted.hosted_skills.includes('uefn-umg-ui'));
    assert.ok(TOOLSETS.find((t) => t.id === 'ui').hosted_skills.includes('uefn-in-island-transactions'));
    assert.ok(TOOLSETS.find((t) => t.id === 'ui').hosted_skills.includes('uefn-inventory'));
    assert.ok(TOOLSETS.find((t) => t.id === 'scene').hosted_skills.includes('uefn-itemization'));
    assert.ok(TOOLSETS.find((t) => t.id === 'scene').hosted_skills.includes('uefn-building'));
    assert.ok(hosted.hosted_skills.includes('uefn-building'));
    assert.ok(TOOLSETS.find((t) => t.id === 'scene').hosted_skills.includes('uefn-scene-graph-kits'));
    assert.ok(hosted.hosted_skills.includes('uefn-scene-graph-kits'));
    assert.ok(TOOLSETS.find((t) => t.id === 'verse').hosted_skills.includes('uefn-custom-weapons'));
    assert.ok(!CORE_TOOLS.includes('convert_mesh_to_vcol'));
    assert.ok(TOOLSETS.find((t) => t.id === 'scene').tools.includes('author_scene_graph_entities'));
    assert.ok(!CORE_TOOLS.includes('author_scene_graph_entities'));
    assert.ok(TOOLSETS.find((t) => t.id === 'scene').tools.includes('audit_textures'));
    assert.ok(TOOLSETS.find((t) => t.id === 'scene').hosted_skills.includes('uefn-asset-validation'));
    assert.ok(TOOLSETS.find((t) => t.id === 'scene').tools.includes('share_screenshot'));
    assert.ok(TOOLSETS.find((t) => t.id === 'scene').tools.includes('delete_shared_screenshot'));
    assert.ok(!CORE_TOOLS.includes('share_screenshot'));
    assert.ok(!CORE_TOOLS.includes('delete_shared_screenshot'));
    const playtest = TOOLSETS.find((t) => t.id === 'playtest');
    assert.ok(playtest.tools.includes('check_clip'));
    assert.equal(TOOLSETS.filter((t) => t.tools.includes('check_clip')).length, 1);
    assert.ok(!CORE_TOOLS.includes('check_clip'));
    assert.ok(playtest.hosted_skills.includes('uefn-recording'));
    assert.match(playtest.when_to_use, /check_clip/);
    assert.match(playtest.when_to_use, /finalized local recording/);
    assert.match(playtest.notes, /check_clip/);
    assert.match(playtest.notes, /finalized-recording/);
    assert.match(playtest.notes, /missing/);
  });

  it('parseToolsetBoot reads options and env', () => {
    assert.deepEqual(parseToolsetBoot({}, {}).mode, 'filter');
    assert.deepEqual(parseToolsetBoot({ toolsets: 'all' }, {}).mode, 'all');
    assert.deepEqual(parseToolsetBoot({}, { UEFN_MCP_TOOLSETS: 'verse,ui' }).enabledIds, ['core', 'verse', 'ui']);
    assert.deepEqual(parseToolsetBoot({ toolsets: ['scene'] }, { UEFN_MCP_TOOLSETS: 'all' }).enabledIds, ['core', 'scene']);
    assert.deepEqual(parseToolsetBoot({}, { UEFN_MCP_TOOLSETS: 'verse,nope' }).unknown, ['nope']);
  });

  it('get_toolset rejects unknown ids and describes verse', () => {
    const bad = describeToolset('nope');
    assert.equal(bad.ok, false);
    assert.match(bad.error, /unknown toolset/);
    const verse = describeToolset('verse');
    assert.equal(verse.ok, true);
    assert.ok(verse.tools.some((t) => t.name === 'get_verse_errors'));
    assert.ok(verse.hosted_skills.includes('uefn-verse-pitfalls'));
  });

  it('inputSchemaJson uses Zod 4 toJSONSchema', () => {
    const json = inputSchemaJson(z.object({
      id: z.string().describe('Toolset id'),
      n: z.number().optional(),
    }));
    assert.equal(json.type, 'object');
    assert.equal(json.properties.id.type, 'string');
    assert.ok(json.required.includes('id'));
  });
});

describe('VISL-450 MCP enable (SDK RegisteredTool)', () => {
  it('playtest discovery exposes the canonical task and its compatible deprecated alias', async () => {
    const { client } = await connectServer({ toolsets: 'core' });
    try {
      const group = parseText(await client.callTool({ name: 'get_toolset', arguments: { id: 'playtest' } }));
      assert.ok(group.hosted_skills.includes('uefn-playtesting'));
      assert.doesNotMatch(`${group.title} ${group.when_to_use} ${group.notes}`, /\b(?:Jev|TypeSafe|Sol)\b/i);
      const enabled = parseText(await client.callTool({ name: 'enable_toolset', arguments: { id: 'playtest' } }));
      assert.ok(enabled.newly_enabled.includes('playtest'));
      assert.ok(enabled.newly_enabled.includes('run_playtest'));
      const tools = (await client.listTools()).tools;
      const canonical = tools.find((tool) => tool.name === 'playtest');
      const alias = tools.find((tool) => tool.name === 'run_playtest');
      assert.ok(canonical);
      assert.match(alias.description, /deprecated compatibility alias for playtest/i);
      assert.deepEqual(alias.inputSchema, canonical.inputSchema);
    } finally {
      await client.close();
    }
  });

  it('default list_tools is core plus verse/scene/session/ui, not the flat dump', async () => {
    const { client } = await connectServer();
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      for (const name of CORE_TOOLS) assert.ok(names.includes(name), `core missing ${name}`);
      assert.ok(names.includes('run_editor_python'));
      assert.ok(names.includes('call_epic_mcp'));
      assert.ok(names.includes('list_level_actors'));
      assert.ok(names.includes('cu_click'));
      assert.ok(!names.includes('p4'));
      assert.ok(!names.includes('write_project_doc'));
      assert.ok(!names.includes('prepare_fab_source'));
    } finally {
      await client.close();
    }
  });

  it('UEFN_MCP_TOOLSETS=core lists only the always-on core', async () => {
    const { client } = await connectServer({ toolsets: 'core' });
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      for (const name of CORE_TOOLS) assert.ok(names.includes(name), `core missing ${name}`);
      assert.ok(!names.includes('list_level_actors'));
      assert.ok(!names.includes('cu_click'));
      assert.deepEqual([...names].sort(), [...CORE_TOOLS].sort(), 'core must list exactly the declared always-on tools');
    } finally {
      await client.close();
    }
  });

  it('list_toolsets / get_toolset / enable_toolset work over MCP', async () => {
    const { client } = await connectServer({ toolsets: 'core' });
    try {
      const listed = parseText(await client.callTool({ name: 'list_toolsets', arguments: {} }));
      assert.equal(listed.ok, true);
      assert.equal(listed.visibility, 'sdk-enable');
      assert.equal(listed.toolsets.find((t) => t.id === 'scene').enabled, false);

      const preview = parseText(await client.callTool({ name: 'get_toolset', arguments: { id: 'scene' } }));
      assert.equal(preview.ok, true);
      assert.ok(preview.tools.some((t) => t.name === 'list_level_actors' && t.enabled === false));
      assert.ok(preview.tools[0].inputSchema);

      const before = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(!before.includes('list_level_actors'));

      const enabled = parseText(await client.callTool({ name: 'enable_toolset', arguments: { id: 'scene' } }));
      assert.equal(enabled.ok, true);
      assert.equal(enabled.visibility, 'sdk-enable');
      assert.ok(enabled.newly_enabled.includes('list_level_actors'));
      assert.ok(enabled.tools.find((t) => t.name === 'list_level_actors').inputSchema);

      const after = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(after.includes('list_level_actors'));
      assert.ok(after.includes('compile_project'));
      assert.ok(!after.includes('get_verse_errors'));

      const catalog2 = parseText(await client.callTool({ name: 'list_toolsets', arguments: {} }));
      assert.equal(catalog2.toolsets.find((t) => t.id === 'scene').enabled, true);

      const unknown = parseText(await client.callTool({ name: 'enable_toolset', arguments: { id: 'nope' } }));
      assert.equal(unknown.ok, false);
    } finally {
      await client.close();
    }
  });

  it('disabled tools cannot be called until enable_toolset', async () => {
    const { client } = await connectServer({ toolsets: 'core' });
    try {
      let blocked = false;
      try {
        const denied = await client.callTool({ name: 'get_verse_errors', arguments: {} });
        const text = denied.content?.map((c) => c.text || '').join('\n') || '';
        blocked = Boolean(denied.isError) || /disabled|not found/i.test(text);
      } catch (err) {
        blocked = /disabled|not found/i.test(String(err.message || err));
      }
      assert.equal(blocked, true, 'disabled get_verse_errors should not execute');

      const en = parseText(await client.callTool({ name: 'enable_toolset', arguments: { id: 'verse' } }));
      assert.ok(en.newly_enabled.includes('get_verse_errors'));
      // Tool is callable (editor may be offline — we only care it is not "disabled").
      const result = await client.callTool({ name: 'get_verse_errors', arguments: {} });
      assert.ok(result.content?.[0]?.text);
      assert.notEqual(result.isError && /disabled/i.test(result.content[0].text), true);
    } finally {
      await client.close();
    }
  });

  it('enable_toolset(all) and toolsets:"all" restore the flat dump', async () => {
    const { client, server } = await connectServer();
    try {
      const dump = parseText(await client.callTool({ name: 'enable_toolset', arguments: { id: 'all' } }));
      assert.equal(dump.ok, true);
      const names = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(names.includes('run_editor_python'));
      assert.ok(names.includes('cu_click'));
      assert.ok(names.includes('p4'));
      assert.ok(names.includes('write_project_doc'));
      assert.deepEqual(unclassifiedRegisteredTools(server), []);
    } finally {
      await client.close();
    }

    const { client: allClient, server: allServer } = await connectServer({ toolsets: 'all' });
    try {
      const names = (await allClient.listTools()).tools.map((t) => t.name);
      // These playtest tools are only registered in stdio.
      for (const name of classifiedToolNames()) {
        if (['check_clip', 'check_virtual_mic_loopback', 'install_recorder', 'install_virtual_audio_cable', 'link_editor_frame', 'record_playtest_clip', 'recording_status', 'share_playtest_clip', 'start_recording', 'stop_recording'].includes(name)) {
          assert.ok(!names.includes(name), `LAN/default all-mode must not list stdio-only ${name}`);
          continue;
        }
        assert.ok(names.includes(name), `all-mode missing ${name}`);
      }
      assert.deepEqual(unclassifiedRegisteredTools(allServer), []);
    } finally {
      await allClient.close();
    }
  });

  it('empty groups return hosted pointers without hiding core', async () => {
    const { client } = await connectServer();
    try {
      const skel = parseText(await client.callTool({ name: 'enable_toolset', arguments: { id: 'skeletal' } }));
      assert.equal(skel.ok, true);
      assert.deepEqual(skel.newly_enabled, []);
      assert.ok(skel.hosted_skills.length > 0);
      assert.match(skel.notes, /Comfy/);

      const hosted = parseText(await client.callTool({ name: 'enable_toolset', arguments: { id: 'hosted' } }));
      assert.ok(hosted.already_in_core.some((t) => t.name === 'search_hosted_kb'));
      assert.ok(hosted.hosted_tools.includes('list_skills'));

      const names = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(names.includes('search_hosted_kb'));
      assert.ok(names.includes('compile_project'));
    } finally {
      await client.close();
    }
  });

  it('boot UEFN_MCP_TOOLSETS=verse enables that group only', async () => {
    const { client } = await connectServer({ toolsets: 'verse' });
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(names.includes('run_editor_python'));
      assert.ok(names.includes('compile_project'));
      assert.ok(!names.includes('list_level_actors'));
    } finally {
      await client.close();
    }
  });

  it('check_clip is disabled by default and enable_toolset(playtest) turns it on only when registered', async () => {
    const { client, server } = await connectServer({
      localClipInspection: true,
      toolsets: ['verse', 'scene', 'session', 'ui'],
    });
    try {
      assert.equal(server._registeredTools.check_clip.enabled, false);
      const before = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(!before.includes('check_clip'), 'default visibility must hide check_clip');
      const enabled = parseText(await client.callTool({ name: 'enable_toolset', arguments: { id: 'playtest' } }));
      assert.equal(enabled.ok, true);
      assert.ok(enabled.newly_enabled.includes('check_clip'));
      assert.deepEqual(enabled.missing, []);
      assert.equal(server._registeredTools.check_clip.enabled, true);
      const after = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(after.includes('check_clip'));
    } finally {
      await client.close();
    }

    const lan = createUeFnMcpServer();
    const missing = enableToolsetOnServer(lan, 'playtest');
    assert.equal(missing.ok, true);
    assert.deepEqual(missing.missing, ['link_editor_frame', 'record_playtest_clip', 'share_playtest_clip', 'check_clip', 'check_virtual_mic_loopback', 'install_virtual_audio_cable', 'install_recorder', 'start_recording', 'stop_recording', 'recording_status']);
    assert.ok(!missing.newly_enabled.includes('check_clip'));
    assert.equal(lan._registeredTools.check_clip, undefined);
  });

  it('every stdio-registered tool belongs to core or a toolset', () => {
    const server = createUeFnMcpServer({ localClipInspection: true });
    const meta = new Set(['list_toolsets', 'get_toolset', 'enable_toolset']);
    const classified = classifiedToolNames();
    const stray = Object.entries(server._registeredTools)
      .filter(([name, tool]) => !classified.has(name) && tool?._meta?.['uefn.native.generated'] !== true && !meta.has(name))
      .map(([name]) => name)
      .sort();
    assert.deepEqual(stray, []);
  });

  it('enableToolsetOnServer is the same helper the MCP tool uses', () => {
    const server = createUeFnMcpServer();
    const out = enableToolsetOnServer(server, 'p4');
    assert.equal(out.ok, true);
    assert.ok(out.newly_enabled.includes('p4'));
    const concept = enableToolsetOnServer(server, 'concept');
    assert.equal(concept.ok, true);
    assert.ok(concept.newly_enabled.includes('write_project_doc'));
  });
});

describe('VISL-450 instructions + onboard', () => {
  it('routes playtesting through plain task names and the canonical skill', () => {
    const instructions = read('src/server.js').match(/instructions:\s*`([\s\S]*?)`/)[1];
    assert.match(instructions, /enable_toolset\('playtest'\) for playtest, review_scene/);
    assert.match(instructions, /run_playtest is a deprecated compatibility alias for playtest/);
    assert.match(instructions, /get_skill\('uefn-playtesting'\)/);
    assert.doesNotMatch(instructions, /\b(?:Jev|TypeSafe|Sol)\b|uefn-jev-playtesting/i);
  });

  it('tells agents to list_toolsets before inventing Python; LOOKUP ORDER stays hosted-first', () => {
    const serverJs = read('src/server.js');
    assert.match(serverJs, /Call list_toolsets before/);
    assert.match(serverJs, /inventing Python/);
    assert.match(serverJs, /RegisteredTool\.enable/);
    assert.match(serverJs, /not Epic empty-until-get_tools/);
    assert.match(serverJs, /LOOKUP ORDER/);
    assert.match(serverJs, /search_hosted_kb and\/or call_hosted_mcp with list_skills/);

    const agents = read('AGENTS.md');
    assert.match(agents, /Prefer `list_toolsets` \/ `enable_toolset` before inventing Python/);
    assert.match(agents, /src\/toolsets\.js/);

    const connect = read('scripts/print-mcp-config.mjs');
    assert.match(connect, /Prefer list_toolsets \/ enable_toolset before inventing Python/);
  });
});

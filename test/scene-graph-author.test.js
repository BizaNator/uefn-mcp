import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import {
  ASSETS_TEXTURE_CLASS,
  ENTITY_CLASS,
  ENTITY_TOOLSET,
  authorSceneGraphEntities,
  buildPrefabPython,
  buildTextureWrapperPython,
  nameAlreadyExists,
  validateSpec,
} from '../src/scene-graph-author.js';
import { EpicMcpClient, defaultEpicMcpUrl } from '../src/epic-mcp-client.js';

const ICON = '/EntityFramework/_Verse/VNI/Entity.icon_component';
const DESCRIPTION = '/VersePresentation/_Verse/VNI/VersePresentation.description_component';
const IDENTITY = '/Island/_Verse.Verse-Scripts-resource_identity_component';

/** Records EntityToolset calls; returns the fields the real toolset returns (UEFN 42.30). */
class FakeEpic {
  constructor({ existing = [] } = {}) {
    this.calls = [];
    this.existing = existing;
  }

  async callToolset(toolset, tool, args) {
    assert.equal(toolset, ENTITY_TOOLSET);
    this.calls.push([tool, args]);
    if (tool === 'FindEntities') return this.existing;
    if (tool === 'CreateEntity') {
      return { entity: { refPath: `/L.L:PersistentLevel.LevelEntity.LevelEntity.${args.name}_abc_1` } };
    }
    if (tool === 'AddComponent') return { component: { refPath: `${args.entity.refPath}.c${this.calls.length}` } };
    if (tool === 'GetComponentProperty') return '42';
    return null;
  }
}

function fakeRelay() {
  const calls = [];
  const relay = async (code, timeoutSec) => {
    calls.push({ code, timeoutSec });
    if (code.includes('Assets_texture_')) {
      const args = JSON.parse(JSON.parse(code.match(/json\.loads\((".*")\)/)[1]));
      return { wrapper: `${args.component}.Assets_texture_${args.field}`, asset: args.texture };
    }
    return { prefab: '/Island/PF_X.PF_X', saved: true, instance: { name: 'PF_X', children: [] } };
  };
  relay.calls = calls;
  return relay;
}

describe('author_scene_graph_entities loop', () => {
  it('messages go to manual_messages; plain values are set as JSON and read back', async () => {
    const spec = {
      schema_version: 1,
      entities: [{
        name: 'ITEM_T',
        components: [
          { class: DESCRIPTION, properties: { Name: { $message: 'T' } } },
          { class: IDENTITY, properties: { ResourceId: 42 } },
        ],
      }],
    };
    const epic = new FakeEpic();
    const relay = fakeRelay();
    const rec = await authorSceneGraphEntities(spec, { epic, relay });
    assert.equal(rec.ok, true, JSON.stringify(rec.errors));
    assert.deepEqual(rec.manual_messages.map((m) => [m.property, m.text]), [['Name', 'T']]);
    const sets = epic.calls.filter(([t]) => t === 'SetComponentProperty').map(([, a]) => [a.propertyName, a.value]);
    assert.deepEqual(sets, [['ResourceId', '42']]);
    const comps = rec.entities[0].components;
    assert.deepEqual(comps[0].properties.Name, { manual: 'T' });
    assert.deepEqual(comps[1].properties.ResourceId, { set: 42, readback: '42' });
    assert.equal(relay.calls.length, 0, 'no relay without texture or prefab');
    const create = epic.calls.find(([t]) => t === 'CreateEntity')[1];
    assert.deepEqual(create.entityClass, { refPath: ENTITY_CLASS });
    assert.deepEqual(create.transform, {
      location: { x: 0, y: 0, z: 0 },
      rotation: { pitch: 0, yaw: 0, roll: 0 },
      scale: { x: 1, y: 1, z: 1 },
    });
  });

  it('a material refPath object is plain JSON; $material is not a wrapper or a manual step', async () => {
    const epic = new FakeEpic();
    const relay = fakeRelay();
    const material = { refPath: '/MyIsland/Materials/MI_Shared' };
    const shorthand = { $material: '/MyIsland/Materials/MI_Shared' };
    const rec = await authorSceneGraphEntities({
      entities: [{
        name: 'ITEM_Mat',
        components: [{ class: IDENTITY, properties: { Material: material, Tint: shorthand } }],
      }],
    }, { epic, relay });
    assert.equal(rec.ok, true, JSON.stringify(rec.errors));
    assert.deepEqual(rec.manual_messages, []);
    assert.equal(relay.calls.length, 0, 'no material wrapper is built');
    const sets = epic.calls.filter(([t]) => t === 'SetComponentProperty').map(([, a]) => [a.propertyName, a.value]);
    assert.deepEqual(sets, [
      ['Material', JSON.stringify(material)],
      ['Tint', JSON.stringify(shorthand)],
    ]);
    const props = rec.entities[0].components[0].properties;
    assert.deepEqual(props.Material, { set: material, readback: '42' });
    assert.deepEqual(props.Tint, { set: shorthand, readback: '42' });
  });

  it('$texture builds an Assets_texture wrapper via the relay and sets {refPath: wrapper}', async () => {
    const spec = {
      entities: [{
        name: 'ITEM_Icon',
        transform: { location: [1, 2, 3], rotation: [10, 20, 30], scale: [2, 2, 2] },
        components: [{ class: ICON, properties: { Icon: { $texture: '/Island/T_Icon' } } }],
      }],
    };
    const epic = new FakeEpic();
    const relay = fakeRelay();
    const rec = await authorSceneGraphEntities(spec, { epic, relay });
    assert.equal(rec.ok, true, JSON.stringify(rec.errors));
    assert.equal(relay.calls.length, 1);
    const { code } = relay.calls[0];
    assert.match(code, new RegExp(ASSETS_TEXTURE_CLASS.replace(/[.]/g, '\\.')));
    assert.match(code, /unreal\.new_object\(cls, comp, name\)/);
    assert.match(code, /set_editor_property\("assetForEditor", tex\)/);
    const set = epic.calls.find(([t]) => t === 'SetComponentProperty')[1];
    const cpath = rec.entities[0].components[0].component;
    assert.equal(set.propertyName, 'Icon');
    assert.deepEqual(JSON.parse(set.value), { refPath: `${cpath}.Assets_texture_Icon` });
    const prop = rec.entities[0].components[0].properties.Icon;
    assert.equal(prop.wrapper, `${cpath}.Assets_texture_Icon`);
    assert.equal(prop.readback, '42');
    const create = epic.calls.find(([t]) => t === 'CreateEntity')[1];
    assert.deepEqual(create.transform.rotation, { pitch: 10, yaw: 20, roll: 30 });
  });

  it('dry run touches nothing (no Epic, no relay) and skips the prefab', async () => {
    const spec = {
      entities: [{ name: 'ITEM_D', components: [{ class: ICON, properties: { Icon: { $texture: '/Island/T' } } }] }],
      prefab: { name: 'PF_D', package_path: '/Island/PF_D' },
    };
    const epic = new FakeEpic();
    const relay = fakeRelay();
    const rec = await authorSceneGraphEntities(spec, { epic, relay, dryRun: true });
    assert.deepEqual(epic.calls, []);
    assert.equal(relay.calls.length, 0);
    assert.equal(rec.dry_run, true);
    assert.equal(rec.entities[0].would_create.name, 'ITEM_D');
    assert.equal(rec.entities[0].would_add[0].class, ICON);
    assert.match(String(rec.prefab), /^skipped/);
    assert.equal(rec.ok, true);
  });

  it('duplicate guard refuses an existing name and creates nothing', async () => {
    const epic = new FakeEpic({ existing: [{ displayName: 'ITEM_Dup_abc_1' }] });
    const relay = fakeRelay();
    const rec = await authorSceneGraphEntities({
      entities: [{ name: 'ITEM_Dup', components: [{ class: IDENTITY, properties: { ResourceId: 1 } }] }],
      prefab: { name: 'PF_Dup', package_path: '/Island/PF_Dup' },
    }, { epic, relay });
    assert.equal(rec.ok, false);
    assert.deepEqual(rec.errors, ['ITEM_Dup: exists']);
    assert.match(rec.entities[0].note, /refusing to create a duplicate/);
    assert.deepEqual(epic.calls.map(([t]) => t), ['FindEntities']);
    assert.deepEqual(epic.calls[0][1], { nameFilter: 'ITEM_Dup' });
    assert.match(String(rec.prefab), /^skipped/);
    assert.equal(relay.calls.length, 0);
  });

  it('nameAlreadyExists matches on leading "_" tokens only', () => {
    assert.equal(nameAlreadyExists('ITEM_Dog', [{ displayName: 'ITEM_Dog_abc_1' }]), true);
    assert.equal(nameAlreadyExists('ITEM_Dog', [{ displayName: 'ITEM_DogHouse_1' }]), false);
    assert.equal(nameAlreadyExists('ITEM_Dog', [{ displayName: 'ITEM' }]), false);
    assert.equal(nameAlreadyExists('ITEM_Dog', null), false);
  });

  it('property errors are recorded, the run continues, and the prefab is skipped', async () => {
    const epic = new FakeEpic();
    const orig = epic.callToolset.bind(epic);
    epic.callToolset = async (ts, tool, args) => {
      if (tool === 'SetComponentProperty' && args.propertyName === 'Bad') throw new Error('Bad: no such property');
      return orig(ts, tool, args);
    };
    const relay = fakeRelay();
    const rec = await authorSceneGraphEntities({
      entities: [{ name: 'ITEM_E', components: [{ class: IDENTITY, properties: { Bad: 1, ResourceId: 2 } }] }],
      prefab: { name: 'PF_E', package_path: '/Island/PF_E' },
    }, { epic, relay });
    assert.equal(rec.ok, false);
    assert.match(rec.errors[0], /^ITEM_E\.Bad: /);
    assert.deepEqual(rec.entities[0].components[0].properties.ResourceId, { set: 2, readback: '42' });
    assert.match(String(rec.prefab), /^skipped/);
    assert.equal(relay.calls.length, 0);
  });

  it('prefab step resolves created + spec names and returns the instance tree', async () => {
    const epic = new FakeEpic();
    const relay = fakeRelay();
    const rec = await authorSceneGraphEntities({
      entities: [{ name: 'ITEM_P' }],
      prefab: { name: 'PF_P', package_path: '/Island/PF_P' },
    }, { epic, relay });
    assert.equal(rec.ok, true, JSON.stringify(rec.errors));
    assert.equal(relay.calls.length, 1);
    assert.equal(relay.calls[0].timeoutSec, 180);
    const args = JSON.parse(JSON.parse(relay.calls[0].code.match(/json\.loads\((".*")\)/)[1]));
    assert.deepEqual(args, { name: 'PF_P', package_path: '/Island/PF_P', entities: [['ITEM_P_abc_1', 'ITEM_P']] });
    assert.equal(rec.prefab.saved, true);
  });

  it('a CreateEntity transport failure throws with the partial receipt attached', async () => {
    const epic = { callToolset: async (ts, tool) => { if (tool === 'CreateEntity') throw new Error('Epic down'); return []; } };
    await assert.rejects(
      authorSceneGraphEntities({ entities: [{ name: 'ITEM_X' }] }, { epic, relay: fakeRelay() }),
      (err) => err.message === 'Epic down' && err.receipt?.ok === false && /fatal: Epic down/.test(err.receipt.errors[0]),
    );
  });

  it('validateSpec rejects bad shapes', () => {
    assert.throws(() => validateSpec(null), /object/);
    assert.throws(() => validateSpec({ entities: [] }), /non-empty/);
    assert.throws(() => validateSpec({ schema_version: 2, entities: [{ name: 'A' }] }), /schema_version/);
    assert.throws(() => validateSpec({ entities: [{}] }), /name/);
    assert.throws(() => validateSpec({ entities: [{ name: 'A', components: [{}] }] }), /class/);
    assert.throws(() => validateSpec({ entities: [{ name: 'A' }], prefab: { name: 'P' } }), /package_path/);
  });
});

describe('editor python payloads', () => {
  it('embed args as a Python-safe JSON literal', () => {
    const code = buildTextureWrapperPython({ component: '/A.B:C."q"', texture: '/T\\x', field: 'Icon' });
    const lit = code.match(/json\.loads\((".*")\)/)[1];
    assert.deepEqual(JSON.parse(JSON.parse(lit)), { component: '/A.B:C."q"', texture: '/T\\x', field: 'Icon' });
    assert.match(code, /RESULT = /);
  });

  it('prefab payload refuses overwrite and checks can_create first', () => {
    const code = buildPrefabPython({ name: 'PF', packagePath: '/I/PF', entities: [['a', 'b']] });
    assert.match(code, /does_asset_exist\(A\["package_path"\]\)/);
    assert.match(code, /refusing to overwrite/);
    assert.match(code, /can_create_prefab_from_entities/);
    assert.match(code, /create_empty_prefab\(A\["name"\], A\["package_path"\]\)/);
    assert.match(code, /create_prefab_from_entities\(handles, p\)/);
    assert.match(code, /":PersistentLevel"/);
    assert.ok(code.indexOf('does_asset_exist') < code.indexOf('create_empty_prefab('));
  });
});

describe('EpicMcpClient (Streamable HTTP, call_tool envelope)', () => {
  function fakeFetch(handler) {
    const seen = [];
    const impl = async (url, init) => {
      const body = JSON.parse(init.body);
      seen.push({ url, headers: init.headers, body });
      const { status = 200, json, sse, headers = {} } = handler(body) || {};
      const text = sse ? `event: message\ndata: ${JSON.stringify(json)}\n\n` : (json === undefined ? '' : JSON.stringify(json));
      const h = new Headers({ 'content-type': sse ? 'text/event-stream' : 'application/json', ...headers });
      return { ok: status >= 200 && status < 300, status, headers: h, text: async () => text };
    };
    impl.seen = seen;
    return impl;
  }

  it('initializes, carries the session id, and unwraps returnValue', async () => {
    const fetchImpl = fakeFetch((body) => {
      if (body.method === 'initialize') {
        return { json: { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }, headers: { 'mcp-session-id': 'S1' } };
      }
      if (body.method === 'notifications/initialized') return { status: 202 };
      return {
        sse: true,
        json: { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ returnValue: { entity: { refPath: '/E' } } }) }] } },
      };
    });
    const epic = new EpicMcpClient({ url: 'http://127.0.0.1:8010/mcp', fetchImpl });
    const out = await epic.callToolset(ENTITY_TOOLSET, 'CreateEntity', { name: 'X' });
    assert.deepEqual(out, { entity: { refPath: '/E' } });
    const call = fetchImpl.seen.at(-1);
    assert.equal(call.headers['mcp-session-id'], 'S1');
    assert.equal(call.body.method, 'tools/call');
    assert.deepEqual(call.body.params, {
      name: 'call_tool',
      arguments: { toolset_name: ENTITY_TOOLSET, tool_name: 'CreateEntity', arguments: { name: 'X' } },
    });
  });

  it('isError and JSON-RPC errors throw with the tool name', async () => {
    const fetchImpl = fakeFetch((body) => {
      if (body.method === 'initialize') return { json: { jsonrpc: '2.0', id: body.id, result: {} } };
      if (body.method === 'notifications/initialized') return { status: 202 };
      if (body.params.arguments.tool_name === 'Bad') {
        return { json: { jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: 'no such property' }] } } };
      }
      return { json: { jsonrpc: '2.0', id: body.id, error: { code: -32000, message: 'boom' } } };
    });
    const epic = new EpicMcpClient({ url: 'http://127.0.0.1:8010/mcp', fetchImpl });
    await assert.rejects(epic.callToolset(ENTITY_TOOLSET, 'Bad', {}), /Bad: no such property/);
    await assert.rejects(epic.callToolset(ENTITY_TOOLSET, 'Other', {}), /Other: boom/);
  });

  it('URL resolution: explicit > UEFN_EPIC_MCP_URL > default', () => {
    assert.equal(defaultEpicMcpUrl('http://127.0.0.1:9000/mcp', {}), 'http://127.0.0.1:9000/mcp');
    assert.equal(defaultEpicMcpUrl('', { UEFN_EPIC_MCP_URL: 'http://127.0.0.1:8011/mcp' }), 'http://127.0.0.1:8011/mcp');
    assert.equal(defaultEpicMcpUrl(undefined, {}), 'http://127.0.0.1:8010/mcp');
  });
});

describe('author_scene_graph_entities MCP registration', () => {
  it('is in the scene toolset and dry-runs through the real server without an editor', async () => {
    const server = createUeFnMcpServer({ toolsets: 'all' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'sg-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const { tools } = await client.listTools();
      assert.ok(tools.some((t) => t.name === 'author_scene_graph_entities'));
      const res = await client.callTool({
        name: 'author_scene_graph_entities',
        arguments: {
          schema_version: 1,
          entities: [{ name: 'ITEM_Dry', transform: { location: [0, 0, 50] }, components: [{ class: DESCRIPTION, properties: { Name: { $message: 'Dry' } } }] }],
          prefab: { name: 'PF_Dry', package_path: '/Island/PF_Dry' },
          dry_run: true,
          epic_url: 'http://127.0.0.1:1/mcp',
        },
      });
      assert.equal(res.isError, false);
      const rec = JSON.parse(res.content[0].text);
      assert.equal(rec.dry_run, true);
      assert.equal(rec.entities[0].would_create.transform.location.z, 50);
      assert.match(rec.prefab, /^skipped/);
    } finally {
      await client.close();
    }
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { EpicMcpClient } from '../src/epic-mcp-client.js';

test('initialize preserves instance identity so a different editor cannot reuse a catalog', async () => {
  const client = new EpicMcpClient({ fetchImpl: async (_url, options) => {
    const msg = JSON.parse(options.body);
    return { ok: true, headers: { get: () => null }, text: async () => JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
      serverInfo: { name: 'epic', version: '43.00' }, protocolVersion: '2025-03-26',
      _meta: { 'com.epicgames.unrealengine/instance': { processId: 42, projectName: 'Example' } },
    } }) };
  } });
  await client.connect();
  assert.equal(client.instance?.processId, 42);
});

const textResult = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
function fixture() {
  const state = { pid: 42, version: '43.00', fail: false, described: 0 };
  const clientFactory = () => ({
    url: 'http://127.0.0.1:8010/mcp', sessionId: 's1',
    async connect() { this.serverInfo = { name: 'epic', version: state.version }; this.instance = { processId: state.pid }; this.instructions = 'Inspect before edit.'; },
    async request(method, args) {
      if (state.fail) throw new Error('fixture offline');
      if (method === 'tools/list') return { tools: [
        { name: 'list_toolsets', inputSchema: { type: 'object', properties: {} } },
        { name: 'describe_toolset', inputSchema: { type: 'object', properties: { toolset_name: { type: 'string' } }, required: ['toolset_name'] } },
      ] };
      if (args.name === 'list_toolsets') return textResult([{ name: 'InstalledPCG', description: 'PCG graph tools' }, { name: 'Unrelated', description: 'Audio' }]);
      assert.equal(args.name, 'describe_toolset');
      assert.equal(args.arguments.toolset_name, 'InstalledPCG');
      state.described++;
      return textResult({ tools: [{ name: 'GetGraph', description: 'Inspect a PCG graph', inputSchema: { type: 'object', properties: { graph: { type: 'string' } } } }] });
    },
  });
  return { state, deps: { clientFactory, cache: new Map() } };
}

test('catalog discovery caches descriptions only while identity stays current and checks reachability', async () => {
  const { discoverEditorCapabilities } = await import('../src/editor-capabilities.js');
  const { state, deps } = fixture();
  const first = await discoverEditorCapabilities({ query: 'pcg' }, deps);
  assert.equal(first.connectivity.state, 'reachable');
  assert.equal(first.catalog.toolsets[0].tools[0].name, 'GetGraph');
  assert.equal(first.workflows.find(w => w.id === 'pcg').state, 'catalog_match');
  await discoverEditorCapabilities({ query: 'pcg' }, deps);
  assert.equal(state.described, 1);
  state.pid = 43;
  await discoverEditorCapabilities({ query: 'pcg' }, deps);
  assert.equal(state.described, 2);
  state.version = '43.10';
  await discoverEditorCapabilities({ query: 'pcg' }, deps);
  assert.equal(state.described, 3);
  await discoverEditorCapabilities({ query: 'pcg', refresh: true }, deps);
  assert.equal(state.described, 4);
  state.fail = true;
  const failed = await discoverEditorCapabilities({ query: 'pcg' }, deps);
  assert.equal(failed.connectivity.state, 'unreachable');
  assert.equal(failed.catalog.state, 'unavailable');
  assert.equal(deps.cache.size, 0);
});

test('discovery never invents toolsets from workflow names and rejects remote targets', async () => {
  const { discoverEditorCapabilities } = await import('../src/editor-capabilities.js');
  const { deps } = fixture();
  const result = await discoverEditorCapabilities({ query: 'cinematic' }, deps);
  assert.equal(result.catalog.toolsets.length, 0);
  assert.equal(result.workflows.find(w => w.id === 'cinematics').state, 'not_discovered');
  await assert.rejects(discoverEditorCapabilities({ url: 'https://example.com/mcp' }, deps), /loopback/);
});

test('discovery lists toolsets undescribed when the description tool wants arguments it does not send', async () => {
  const { describeToolFits, discoverEditorCapabilities } = await import('../src/editor-capabilities.js');
  assert.equal(describeToolFits({ name: 'describe_toolset', inputSchema: { type: 'object', properties: { toolset_name: {} }, required: ['toolset_name'] } }), true);
  assert.equal(describeToolFits({ name: 'describe_toolset', inputSchema: { type: 'object', properties: { toolset_name: {}, depth: {} }, required: ['toolset_name', 'depth'] } }), false);
  assert.equal(describeToolFits({ name: 'describe_toolset' }), false);
  assert.equal(describeToolFits({ name: 'describe_toolsets', inputSchema: { type: 'object' } }), true);
  assert.equal(describeToolFits({ name: 'describe_toolsets', inputSchema: { type: 'object', properties: { toolset_names: {}, include_schemas: {} }, required: ['toolset_names'] } }), true);
  assert.equal(describeToolFits({ name: 'describe_toolsets', inputSchema: { type: 'object', properties: { names: {} }, required: ['names'] } }), false);
  assert.equal(describeToolFits({ name: 'describe_toolsets', inputSchema: { type: 'object', properties: { toolset_names: {}, session: {} }, required: ['toolset_names', 'session'] } }), false);
  let described = 0;
  const clientFactory = () => ({
    url: 'http://127.0.0.1:8010/mcp', sessionId: 's1',
    async connect() { this.serverInfo = { name: 'epic', version: '44.00' }; this.instance = { processId: 9 }; },
    async request(method, args) {
      if (method === 'tools/list') return { tools: [
        { name: 'list_toolsets', inputSchema: { type: 'object', properties: {} } },
        { name: 'describe_toolsets', inputSchema: { type: 'object', properties: { toolset_names: {}, session: {} }, required: ['toolset_names', 'session'] } },
      ] };
      if (args.name === 'list_toolsets') return textResult([{ name: 'InstalledPCG', description: 'PCG graph tools' }]);
      described++;
      throw new Error('session is required');
    },
  });
  const result = await discoverEditorCapabilities({ query: 'pcg' }, { clientFactory, cache: new Map() });
  assert.equal(result.ok, true);
  assert.deepEqual(result.catalog.toolsets.map(set => [set.name, set.described]), [['InstalledPCG', false]]);
  assert.equal(described, 0);
});

test('unreal-mcp 6 discovery: text toolset list and describe_toolsets', async () => {
  const { describeEditorToolset, editorDescribeTool, editorDiscoveryPayload, parseToolsetListText } = await import('../src/editor-capabilities.js');
  const listed = parseToolsetListText('- EditorToolset.LevelToolset: Level tools,\nincluding actors.\n- Graph: a bullet inside the description\n- ValkyrieFortniteToolset.SessionToolset: Sessions');
  assert.deepEqual(listed.toolsets.map(s => s.name), ['EditorToolset.LevelToolset', 'ValkyrieFortniteToolset.SessionToolset']);
  assert.match(listed.toolsets[0].description, /including actors[\s\S]*- Graph: a bullet/);
  assert.deepEqual(editorDiscoveryPayload({ content: [{ type: 'text', text: '- A.B: one' }] }), { toolsets: [{ name: 'A.B', description: 'one' }] });
  assert.equal(editorDescribeTool([{ name: 'call_tool' }, { name: 'describe_toolsets' }]), 'describe_toolsets');
  assert.equal(editorDescribeTool([{ name: 'describe_toolset' }]), 'describe_toolset');
  assert.equal(editorDescribeTool([{ name: 'call_tool' }]), null);
  const calls = [];
  const request = async (method, params) => {
    calls.push(params);
    return { content: [{ type: 'text', text: JSON.stringify({ toolsets: { 'S.T': { name: 'S.T', tools: [{ name: 'S.T.Run', inputSchema: { type: 'object' } }] } } }) }] };
  };
  const tools = await describeEditorToolset(request, 'describe_toolsets', 'S.T');
  assert.deepEqual(tools.map(t => t.name), ['S.T.Run']);
  assert.deepEqual(calls[0], { name: 'describe_toolsets', arguments: { toolset_names: ['S.T'], include_schemas: true } });
  await assert.rejects(() => describeEditorToolset(request, null, 'S.T'), /no toolset description tool/);
});

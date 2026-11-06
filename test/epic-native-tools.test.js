import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditorNativeToolManager, normalizeNativeCatalog, nativeToolName, nativeInputSchema } from '../src/epic-native-tools.js';

const schema = { type: 'object', properties: { label: { type: 'string' }, count: { type: 'integer', default: 2 } }, required: ['label'] };
const toolset = 'EditorToolset.ActorToolset';
const text = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
function fixture() {
  const state = { pid: 10, fail: false, calls: [], tools: [{ name: `${toolset}.SetLabel`, description: 'Set label', inputSchema: schema }] };
  const client = { url: 'http://127.0.0.1:8010/mcp', sessionId: 'same', async connect() { this.instance = { processId: state.pid }; this.serverInfo = { name: 'Epic', version: '43.00' }; }, async request(method, args) {
    if (state.fail) throw new Error('offline');
    if (method === 'tools/list') return { tools: [{ name: 'list_toolsets', inputSchema: { type: 'object' } }, { name: 'describe_toolset', inputSchema: { type: 'object', properties: { toolset_name: { type: 'string' } }, required: ['toolset_name'] } }, { name: 'call_tool', inputSchema: { type: 'object' } }] };
    if (args.name === 'list_toolsets') return text([{ name: toolset }]);
    if (args.name === 'describe_toolset') return text({ tools: state.tools });
    state.calls.push(args); return text({ returnValue: true });
  } };
  const server = { _registeredTools: {}, registerTool(name, config, callback) { assert.equal(this._registeredTools[name], undefined); const row = { ...config, callback, enabled: true, remove: () => { delete this._registeredTools[name]; } }; this._registeredTools[name] = row; return row; } };
  return { state, server, manager: createEditorNativeToolManager(server, { engines: ['uefn'], clientFactory: () => client }) };
}
test('names are stable, collision-safe and shared with captured full-name identity', () => {
  assert.equal(nativeToolName('uefn', toolset, 'SetLabel'), nativeToolName('uefn', toolset, `${toolset}.SetLabel`));
  assert.notEqual(nativeToolName('uefn', '', 'A-B'), nativeToolName('uefn', '', 'A.B'));
  assert.match(nativeToolName('unreal', toolset, 'SetLabel'), /^unreal_[a-z0-9_]{1,57}$/);
  assert.deepEqual(nativeInputSchema(schema).parse({ label: 'Counter' }), { label: 'Counter' });
});
test('refresh publishes actual schemas and direct call routes through current exact toolset', async () => {
  const { state, server, manager } = fixture();
  assert.deepEqual(Object.keys(server._registeredTools), ['refresh_editor_tools']);
  const refreshed = await manager.refresh({ engine: 'uefn' });
  assert.equal(refreshed.engines[0].tool_count, 4);
  const name = nativeToolName('uefn', toolset, 'SetLabel');
  const tool = server._registeredTools[name];
  assert.equal(tool.enabled, true);
  assert.equal(tool._meta['uefn.native.generated'], true);
  const reply = await tool.callback({ label: 'Counter' });
  assert.equal(reply.isError, undefined);
  assert.deepEqual(state.calls[0], { name: 'call_tool', arguments: { toolset_name: toolset, tool_name: 'SetLabel', arguments: { label: 'Counter' } } });
});
test('changed editor/schema or failed discovery removes generated tools and never forwards stale calls', async () => {
  const { state, server, manager } = fixture();
  await manager.refresh({ engine: 'uefn' });
  const name = nativeToolName('uefn', toolset, 'SetLabel');
  const callback = server._registeredTools[name].callback;
  state.pid++;
  assert.equal((await callback({ label: 'No' })).isError, true);
  assert.equal(state.calls.length, 0);
  assert.equal(server._registeredTools[name], undefined);
  await manager.refresh({ engine: 'uefn' });
  state.tools[0].inputSchema = { ...schema, required: ['label', 'count'] };
  assert.equal((await server._registeredTools[name].callback({ label: 'No' })).isError, true);
  assert.equal(state.calls.length, 0);
  state.fail = true;
  assert.equal((await manager.refresh({ engine: 'uefn' })).engines[0].state, 'unavailable');
  assert.deepEqual(Object.keys(server._registeredTools), ['refresh_editor_tools']);
});

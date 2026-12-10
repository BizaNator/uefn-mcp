import test from 'node:test';
import assert from 'node:assert/strict';
import { schemaSha256 } from '../src/epic-native-tools.js';
import { startEditorRelay, stopEditorRelay, editorRelayStatus, relayCatalog } from '../src/editor-hosted-relay.js';
const discovery = { ok: true, endpoint: 'http://127.0.0.1:8010/mcp', identity: { instance: { processId: 42, projectName: 'City' }, serverInfo: { name: 'Epic' } }, catalog: { toolsets: [{ name: 'Test.Tools', described: true, tools: [{ name: 'Test.Tools.Act', inputSchema: { type: 'object', properties: {} } }] }] } };
const schema = discovery.catalog.toolsets[0].tools[0].inputSchema;
const makeClient = (act, connect) => ({ url: discovery.endpoint, instance: discovery.identity.instance, serverInfo: discovery.identity.serverInfo, connect: connect || (async () => {}), request: async (method, args) => { if (method === 'tools/list') return { tools: [{ name: 'describe_toolset' }, { name: 'call_tool' }] }; if (args.name === 'describe_toolset') return { structuredContent: { tools: discovery.catalog.toolsets[0].tools } }; return act(); } });
const project = { found: true, org_id: 'personal_owner', project: { canonical_id: 'city', display_name: 'City' } };
const done = async () => { for (let n = 0; n < 100 && editorRelayStatus().state === 'running'; n++) await new Promise(r => setTimeout(r, 2)); return editorRelayStatus(); };

test('relay catalog rejects incomplete discovery instead of publishing guessed schemas', () => {
  assert.deepEqual(relayCatalog(discovery).map(t => [t.toolset,t.tool]), [['Test.Tools','Act']]);
  assert.throws(() => relayCatalog({ ...discovery, catalog: { ...discovery.catalog, truncated: true } }), /complete_live/);
});

test('outbound connector sends one native call and one completion without exposing session nonce', async () => {
  const calls = []; let native = 0;
  const hosted = { call: async (name, args) => { calls.push({ name, args }); if (name === 'project_identify') return project; if (name === 'editor_relay_register') return { catalog_sha256: 'hash' }; if (name === 'editor_relay_poll') return { command: { call_id: 'call1', dispatch_token: 'dispatch', toolset: 'Test.Tools', tool: 'Act', arguments: {}, catalog_sha256: 'hash', schema_sha256: schemaSha256(schema) } }; return {}; } };
  const client = makeClient(async () => { native++; stopEditorRelay(); return { content: [{ type: 'text', text: 'native receipt' }] }; });
  const started = await startEditorRelay({ project_id: 'city' }, { hosted, client, discover: async () => discovery });
  assert.equal(started.tools, 9); assert.equal(started.session_nonce, undefined);
  assert.equal((await done()).state, 'stopped'); assert.equal(native, 1);
  assert.equal(calls.filter(c => c.name === 'editor_relay_complete').length, 1);
});

test('ambiguous native transport stops connector and records uncertainty without replay', async () => {
  let native = 0; const completed = [];
  const hosted = { call: async (name, args) => { if (name === 'project_identify') return project; if (name === 'editor_relay_register') return { catalog_sha256: 'hash' }; if (name === 'editor_relay_poll') return { command: { call_id: 'call2', dispatch_token: 'dispatch', toolset: 'Test.Tools', tool: 'Act', arguments: {}, catalog_sha256: 'hash', schema_sha256: schemaSha256(schema) } }; completed.push(args); return {}; } };
  const client = makeClient(async () => { native++; throw new Error('connection disappeared'); });
  await startEditorRelay({ project_id: 'city' }, { hosted, client, discover: async () => discovery });
  assert.equal((await done()).state, 'stopped'); assert.equal(native, 1); assert.equal(completed[0].status, 'uncertain');
});

test('fresh initialize rejects an editor project switch before native execution', async () => {
  let native = 0, connects = 0; const completed = [];
  const hosted = { call: async (name, args) => { if (name === 'project_identify') return project; if (name === 'editor_relay_register') return { catalog_sha256: 'hash' }; if (name === 'editor_relay_poll') return { command: { call_id: 'changed', dispatch_token: 'dispatch', toolset: 'Test.Tools', tool: 'Act', arguments: {}, catalog_sha256: 'hash', schema_sha256: schemaSha256(schema) } }; completed.push(args); return {}; } };
  const client = makeClient(async () => { native++; });
  client.connect = async () => { if (++connects > 1) client.instance = { processId: 99, projectName: 'Other' }; };
  await startEditorRelay({ project_id: 'city' }, { hosted, client, discover: async () => discovery });
  assert.equal((await done()).state, 'stopped'); assert.equal(native, 0); assert.equal(completed[0].status, 'error');
});

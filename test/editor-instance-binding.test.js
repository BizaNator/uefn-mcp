import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schemaSha256 } from '../src/epic-native-tools.js';
import { startEditorRelay, editorRelayStatus } from '../src/editor-hosted-relay.js';
import { placementProbe } from '../src/placement-review.js';
import { reviewScene, runPlaytest } from '../src/playtest-runner.js';
import {
  RELAY_IDENTITY_PROBE, assertClientToolSupported, assertRunProject, boundPreflightPath,
  clientToolsForEngine, pythonRelayMatches, refusal,
} from '../src/editor-instance-binding.js';

const remote = JSON.parse(readFileSync(new URL('../src/data/remote-client-catalog.json', import.meta.url), 'utf8'));
const toolSchema = name => remote.tools.find(tool => tool.name === name).inputSchema;
const discovery = { ok: true, endpoint: 'http://127.0.0.1:8010/mcp', identity: { instance: { processId: 42, projectName: 'City', projectDirectory: 'D:/Projects/City' }, serverInfo: { name: 'Epic' } }, catalog: { toolsets: [{ name: 'Test.Tools', described: true, tools: [{ name: 'Test.Tools.Act', inputSchema: { type: 'object', properties: {} } }] }] } };
const project = { found: true, org_id: 'personal_owner', project: { canonical_id: 'city', display_name: 'City' } };
const binding = { processId: 42, projectDirectory: 'D:/Projects/City', project_id: 'city' };
const done = async () => { for (let n = 0; n < 100 && editorRelayStatus().state === 'running'; n++) await new Promise(r => setTimeout(r, 2)); return editorRelayStatus(); };
const makeClient = () => ({ url: discovery.endpoint, instance: { ...discovery.identity.instance }, serverInfo: discovery.identity.serverInfo, connect: async () => {}, request: async () => ({ content: [] }) });

function hostedQueue(command) {
  const calls = [];
  const hosted = { call: async (name, args) => {
    calls.push({ name, args });
    if (name === 'project_identify') return project;
    if (name === 'editor_relay_register') return { catalog_sha256: 'hash' };
    if (name === 'editor_relay_poll') return command ? { command } : {};
    return {};
  } };
  return { calls, hosted };
}

test('an Unreal connector does not advertise UEFN placement, capture, or playtest tools', () => {
  const names = clientToolsForEngine(remote.tools, 'unreal').map(tool => tool.name).sort();
  assert.deepEqual(names, ['project_preflight', 'triage_project']);
  assert.throws(() => assertClientToolSupported('unreal', 'placement_probe'), /client_tool_unsupported_for_editor/);
  assert.equal(clientToolsForEngine(remote.tools, 'uefn').length, 8);
});

test('Unreal registration omits UEFN callbacks and a queued placement probe never runs', async () => {
  const { calls, hosted } = hostedQueue({ call_id: 'probe', dispatch_token: 'dispatch', toolset: 'UEFNMCP.Client', tool: 'placement_probe', arguments: { actors: ['Other'] }, catalog_sha256: 'hash', schema_sha256: schemaSha256(toolSchema('placement_probe')) });
  let probed = 0;
  await startEditorRelay({ project_id: 'city', engine: 'unreal' }, { hosted, client: makeClient(), discover: async () => discovery, clientTools: { placement_probe: async () => { probed++; } } });
  const status = await done();
  assert.equal(status.state, 'stopped');
  assert.equal(probed, 0);
  const published = calls.find(call => call.name === 'editor_relay_register').args.catalog.filter(tool => tool.toolset === 'UEFNMCP.Client').map(tool => tool.tool);
  assert.deepEqual(published.sort(), ['project_preflight', 'triage_project']);
  assert.equal(calls.find(call => call.name === 'editor_relay_complete').args.status, 'error');
});

test('a UEFN connector refuses a Python relay bound to another process before the probe', async () => {
  const { calls, hosted } = hostedQueue({ call_id: 'probe', dispatch_token: 'dispatch', toolset: 'UEFNMCP.Client', tool: 'placement_probe', arguments: { actors: ['Chair'] }, catalog_sha256: 'hash', schema_sha256: schemaSha256(toolSchema('placement_probe')) });
  const scripts = [];
  let probed = 0;
  await startEditorRelay({ project_id: 'city' }, {
    hosted, client: makeClient(), discover: async () => discovery,
    runEditorPython: async code => { scripts.push(code); return { ok: true, result: { pid: 99, project_dir: 'D:/Projects/Other' } }; },
    clientTools: { placement_probe: async () => { probed++; } },
  });
  assert.equal((await done()).state, 'stopped');
  assert.equal(probed, 0);
  assert.equal(scripts.length, 1);
  assert.match(scripts[0], /getpid/);
  assert.equal(calls.find(call => call.name === 'editor_relay_complete').args.status, 'error');
  assert.match(calls.find(call => call.name === 'editor_relay_complete').args.result.error, /editor_transport_not_bound/);
});

test('a UEFN connector refuses a capture whose pid is not the registered editor', async () => {
  const { calls, hosted } = hostedQueue({ call_id: 'shot', dispatch_token: 'dispatch', toolset: 'UEFNMCP.Client', tool: 'review_scene', arguments: { source: 'fortnite' }, catalog_sha256: 'hash', schema_sha256: schemaSha256(toolSchema('review_scene')) });
  let reviewed = 0;
  await startEditorRelay({ project_id: 'city' }, {
    hosted, client: makeClient(), discover: async () => discovery,
    capturePlaytestFrame: async () => { throw new Error('capture should not run for an unbound source'); },
    clientTools: { review_scene: async () => { reviewed++; } },
  });
  assert.equal((await done()).state, 'stopped');
  assert.equal(reviewed, 0);
  assert.match(calls.find(call => call.name === 'editor_relay_complete').args.result.error, /capture_not_bound_to_editor/);
});

test('capture of a different UEFN pid is refused before the review callback', async () => {
  const { calls, hosted } = hostedQueue({ call_id: 'shot', dispatch_token: 'dispatch', toolset: 'UEFNMCP.Client', tool: 'review_scene', arguments: { source: 'uefn' }, catalog_sha256: 'hash', schema_sha256: schemaSha256(toolSchema('review_scene')) });
  let reviewed = 0;
  await startEditorRelay({ project_id: 'city' }, {
    hosted, client: makeClient(), discover: async () => discovery,
    capturePlaytestFrame: async () => ({ image: Buffer.from('png'), mimeType: 'image/png', out: { window: { hwnd: '7', pid: 99, process_started: '5' } } }),
    clientTools: { review_scene: async () => { reviewed++; } },
  });
  assert.equal((await done()).state, 'stopped');
  assert.equal(reviewed, 0);
  assert.match(calls.find(call => call.name === 'editor_relay_complete').args.result.error, /capture_process_not_bound/);
});

test('preflight against another project directory is refused before the callback', async () => {
  const { calls, hosted } = hostedQueue({ call_id: 'files', dispatch_token: 'dispatch', toolset: 'UEFNMCP.Client', tool: 'project_preflight', arguments: { projectPath: 'D:/Projects/Other' }, catalog_sha256: 'hash', schema_sha256: schemaSha256(toolSchema('project_preflight')) });
  let ran = 0;
  await startEditorRelay({ project_id: 'city' }, {
    hosted, client: makeClient(), discover: async () => discovery,
    clientTools: { project_preflight: async () => { ran++; } },
  });
  assert.equal((await done()).state, 'stopped');
  assert.equal(ran, 0);
  assert.match(calls.find(call => call.name === 'editor_relay_complete').args.result.error, /preflight_project_not_bound/);
});

test('placement probe does not send the trace script when the Python relay is another project', async () => {
  const scripts = [];
  await assert.rejects(() => placementProbe({ actors: ['Chair'] }, {
    editorBinding: binding,
    runEditorPython: async code => { scripts.push(code); return { ok: true, result: { pid: 42, project_dir: 'D:/Projects/Other/' } }; },
  }), /editor_transport_not_bound/);
  assert.deepEqual(scripts, [RELAY_IDENTITY_PROBE]);
  assert.equal(pythonRelayMatches({ pid: 42, project_dir: 'D:/Projects/City/' }, binding), true);
});

test('scene review and playtest startup do not call hosted judgment for another window', async () => {
  let hostedCalls = 0;
  const hosted = { call: async () => { hostedCalls++; return {}; } };
  const capture = async () => ({ image: Buffer.from('png'), mimeType: 'image/png', out: { window: { hwnd: '7', pid: 99, process_started: '5' } } });
  await assert.rejects(() => reviewScene({ project_id: 'city', source: 'uefn' }, { editorBinding: binding, capture, hosted }), /capture_process_not_bound/);
  await assert.rejects(() => runPlaytest({ project_id: 'city', source: 'fortnite', mode: 'observe' }, { editorBinding: binding, capture, hosted }), /capture_not_bound_to_editor/);
  await assert.rejects(() => runPlaytest({ project_id: 'city', source: 'uefn', mode: 'observe' }, { editorBinding: binding, capture, hosted }), /capture_process_not_bound/);
  assert.equal(hostedCalls, 0);
});

test('status for another project run is refused', () => {
  assert.throws(() => assertRunProject({ project_id: 'other' }, binding), /run_project_mismatch/);
  assert.throws(() => boundPreflightPath('D:/Projects/Other', binding), /preflight_project_not_bound/);
  assert.equal(boundPreflightPath('D:\\Projects\\City\\', binding), 'D:/Projects/City');
  assert.equal(refusal('editor_transport_not_bound').refusedBeforeEffect, true);
});

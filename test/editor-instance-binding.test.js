import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schemaSha256 } from '../src/epic-native-tools.js';
import { startEditorRelay, stopEditorRelay, editorRelayStatus } from '../src/editor-hosted-relay.js';
import { buildPlacementProbe, placementProbe } from '../src/placement-review.js';
import { reviewScene, runPlaytest } from '../src/playtest-runner.js';
import { captureWindow, captureWindowSelector } from '../src/window-capture.js';
import {
  assertBoundCapture, assertClientToolSupported, assertRunProject, boundPreflightPath, clientToolsForEngine,
  projectCaptureWindow, pythonRelayMatches, refusal,
} from '../src/editor-instance-binding.js';

const remote = JSON.parse(readFileSync(new URL('../src/data/remote-client-catalog.json', import.meta.url), 'utf8'));
const toolSchema = name => remote.tools.find(tool => tool.name === name).inputSchema;
const discovery = { ok: true, endpoint: 'http://127.0.0.1:8010/mcp', identity: { instance: { processId: 42, projectName: 'City', projectDirectory: 'D:/Projects/City' }, serverInfo: { name: 'Epic' } }, catalog: { toolsets: [{ name: 'Test.Tools', described: true, tools: [{ name: 'Test.Tools.Act', inputSchema: { type: 'object', properties: {} } }] }] } };
const project = { found: true, org_id: 'personal_owner', project: { canonical_id: 'city', display_name: 'City' } };
const binding = { processId: 42, projectDirectory: 'D:/Projects/City', project_id: 'city' };
const fullWindow = { hwnd: '42', pid: 42, process_started: '100', executable: 'UnrealEditorFortnite-Win64-Shipping.exe', rect: [0, 0, 1280, 720], owner_chain: ['42'] };
const done = async () => { for (let n = 0; n < 100 && editorRelayStatus().state === 'running'; n++) await new Promise(r => setTimeout(r, 2)); return editorRelayStatus(); };
const makeClient = () => ({ url: discovery.endpoint, instance: { ...discovery.identity.instance }, serverInfo: discovery.identity.serverInfo, connect: async () => {}, request: async () => ({ content: [] }) });

function hostedQueue(command) {
  const calls = [];
  let delivered = false;
  const hosted = { call: async (name, args) => {
    calls.push({ name, args });
    if (name === 'project_identify') return project;
    if (name === 'editor_relay_register') return { catalog_sha256: 'hash' };
    if (name === 'editor_relay_poll') {
      if (command && !delivered) { delivered = true; return { command }; }
      return {};
    }
    if (name === 'editor_relay_complete') stopEditorRelay();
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

test('a UEFN connector sends pid and project in the same Python payload, before any actor query', async () => {
  const { calls, hosted } = hostedQueue({ call_id: 'probe', dispatch_token: 'dispatch', toolset: 'UEFNMCP.Client', tool: 'placement_probe', arguments: { actors: ['Chair'] }, catalog_sha256: 'hash', schema_sha256: schemaSha256(toolSchema('placement_probe')) });
  const scripts = [];
  await startEditorRelay({ project_id: 'city' }, {
    hosted, client: makeClient(), discover: async () => discovery,
    runEditorPython: async code => { scripts.push(code); return { ok: false, error: 'RuntimeError: editor_transport_not_bound' }; },
    clientTools: { placement_probe: placementProbe },
  });
  assert.equal((await done()).state, 'stopped');
  assert.equal(scripts.length, 1);
  const guardAt = scripts[0].indexOf('editor_transport_not_bound');
  const actorAt = scripts[0].indexOf('get_selected_level_actors');
  assert.ok(guardAt > 0 && actorAt > guardAt);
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

test('placement identity check is in the probe payload and a full capture window is narrowed before reuse', async () => {
  const code = buildPlacementProbe({ actors: ['Chair'] }, binding);
  const guardAt = code.indexOf('editor_transport_not_bound');
  const actorAt = code.indexOf('get_selected_level_actors');
  const traceAt = code.indexOf('line_trace_single_by_profile');
  assert.ok(guardAt > 0 && actorAt > guardAt && traceAt > guardAt);
  assert.equal(pythonRelayMatches({ pid: 42, project_dir: 'D:/Projects/City/' }, binding), true);
  await assert.rejects(captureWindow({ target: 'uefn', window: fullWindow }), /invalid_window_selector/);
  const selected = projectCaptureWindow(fullWindow);
  assert.deepEqual(selected, { hwnd: '42', pid: 42, process_started: '100' });
  assert.deepEqual(captureWindowSelector(selected), selected);
  let seen;
  await reviewScene({ project_id: 'city', source: 'uefn' }, {
    editorBinding: binding,
    boundWindow: fullWindow,
    capture: async ({ window }) => { seen = window; return { image: Buffer.from('png'), mimeType: 'image/png', out: { window: fullWindow, width: 280, height: 280, captured_at: new Date().toISOString(), sha256: 'abc' } }; },
    hosted: { call: async () => ({ status: 'reviewed', answers: {} }) },
  });
  assert.deepEqual(seen, selected);
});

test('capture and in-editor Python compare Windows creation time before reading the editor', async () => {
  const processStartedFileTime = '134415432000000000';
  const pinned = { ...binding, processStartedFileTime, editorRuntimeId: 'a'.repeat(64) };
  const frame = { out: { window: { ...fullWindow, process_started: processStartedFileTime } } };
  assert.doesNotThrow(() => assertBoundCapture(frame, pinned, 'uefn'));
  assert.throws(() => assertBoundCapture({ out: { window: fullWindow } }, pinned, 'uefn'), /capture_process_not_bound/);
  const code = buildPlacementProbe({ actors: ['Chair'] }, pinned);
  assert.match(code, /GetProcessTimes/);
  assert.ok(code.indexOf(processStartedFileTime) < code.indexOf('get_selected_level_actors'));
  let options;
  await placementProbe({ actors: ['Chair'] }, { editorBinding: pinned,
    runEditorPython: async (_script, opts) => { options = opts; return { ok: false }; },
  });
  assert.equal(options.expectedEditorRuntimeId, pinned.editorRuntimeId);
});

test('the relay reuses only the three capture selector fields from a realistic window', async () => {
  const { calls, hosted } = hostedQueue({ call_id: 'shot', dispatch_token: 'dispatch', toolset: 'UEFNMCP.Client', tool: 'review_scene', arguments: { source: 'uefn' }, catalog_sha256: 'hash', schema_sha256: schemaSha256(toolSchema('review_scene')) });
  const seen = [];
  await startEditorRelay({ project_id: 'city' }, {
    hosted, client: makeClient(), discover: async () => discovery,
    capturePlaytestFrame: async ({ window } = {}) => {
      seen.push(window);
      return { image: Buffer.from('png'), mimeType: 'image/png', out: { window: fullWindow, width: 280, height: 280, captured_at: new Date().toISOString(), sha256: 'abc' } };
    },
    reviewHosted: { call: async () => ({ status: 'reviewed', answers: {} }) },
    clientTools: { review_scene: reviewScene },
  });
  assert.equal((await done()).state, 'stopped');
  assert.equal(seen[0], undefined);
  assert.deepEqual(seen[1], { hwnd: '42', pid: 42, process_started: '100' });
  assert.equal(calls.find(call => call.name === 'editor_relay_complete').args.status, 'completed');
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

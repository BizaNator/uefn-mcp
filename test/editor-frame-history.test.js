import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { editorRelayStatus, startEditorRelay, stopEditorRelay } from '../src/editor-hosted-relay.js';
import { schemaSha256 } from '../src/epic-native-tools.js';
import { registerPlaytestClientTools } from '../src/playtest-tools.js';
import { runWithCaller } from '../src/request-context.js';

function tools(localClipInspection) {
  const registered = new Map();
  registerPlaytestClientTools({ registerTool() {}, tool(name, _description, schema, handler) {
    registered.set(name, { schema, handler });
  } }, { localClipInspection });
  return registered;
}

const name = 'link_editor_frame';
const scope = { org_id: 'personal_fixture', project_id: 'frame-fixture' };
const selection = { run_id: 'run-approved', evidence_id: 'frame-approved', sha256: '', consent: true };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XJ1sAAAAASUVORK5CYII=', 'base64');
selection.sha256 = createHash('sha256').update(png).digest('hex');
const boundWindow = { hwnd: '100', pid: 42, process_started: '200' };

async function fixture(t, { wrongWindow = false } = {}) {
  const staged = { ...selection, ...(wrongWindow ? { run_id: 'run-window-drift' } : {}) };
  const prior = process.env.UEFN_PLAYTEST_STATE_DIR;
  const dir = await mkdtemp(join(tmpdir(), 'uefn-frame-history-'));
  process.env.UEFN_PLAYTEST_STATE_DIR = dir;
  t.after(async () => {
    stopEditorRelay();
    for (let attempt = 0; attempt < 40 && editorRelayStatus().state === 'running'; attempt++) await delay(5);
    if (prior === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = prior;
    await rm(dir, { recursive: true, force: true });
  });
  const instance = { processId: 42, projectName: 'FrameFixture' };
  const serverInfo = { name: 'Epic' };
  const client = { url: 'http://127.0.0.1:8010/mcp', instance, serverInfo, connect: async () => {} };
  const discovery = { ok: true, identity: { instance, serverInfo }, catalog: {
    toolsets: [{ name: 'Editor.World', described: true, tools: [{ name: 'Editor.World.Inspect', inputSchema: { type: 'object' } }] }],
  } };
  const calls = [];
  const uploads = [];
  let registered, unconfirmed = false, polls = 0, captures = 0;
  let canonical;
  const hosted = {
    async call(tool, args) {
      calls.push({ tool, args });
      if (tool === 'project_identify') return { found: true, org_id: scope.org_id, project: { canonical_id: scope.project_id } };
      if (tool === 'editor_relay_register') { registered = args; return { catalog_sha256: 'catalog' }; }
      if (tool === 'editor_relay_poll' && polls++ === 0) {
        const playtest = registered.catalog.find(row => row.toolset === 'UEFNMCP.Client' && row.tool === 'run_playtest');
        return { command: {
          call_id: 'cmd', dispatch_token: 'dispatch', catalog_sha256: 'catalog', schema_sha256: schemaSha256(playtest.inputSchema),
          toolset: playtest.toolset, tool: playtest.tool,
          arguments: { scenario: 'observe', mode: 'observe', source: 'uefn', report: false, client_id: 'runner-one', limits: { max_steps: 1, max_seconds: 2 } },
        } };
      }
      if (tool === 'playtest_run_create') return { run: { id: staged.run_id, lifecycle: 'queued', revision: 1 } };
      if (tool === 'playtest_run_get') return { run: { revision: 1 } };
      if (tool === 'visual_review') return { answers: {} };
      if (tool === 'editor_relay_frame_link') {
        if (unconfirmed) throw new Error('synthetic failure after dispatch ' + args.session_nonce);
        return { frame: {
          ...scope, run_id: args.run_id, evidence_id: args.evidence_id, sha256: args.sha256, machine_id: args.machine_id,
          captured_at: uploads.find(upload => upload.data.kind === 'screenshot').scope.captured_at, source: 'connector-attested-playtest-evidence',
        } };
      }
      return {};
    },
    async upload(runScope, data) {
      uploads.push({ scope: runScope, data });
      return { revision: 2, evidence: { id: selection.evidence_id, sha256: selection.sha256, kind: data.kind,
        content_type: data.contentType, bytes: data.bytes.length, captured_at: runScope.captured_at } };
    },
  };
  await startEditorRelay({ ...scope, machine_id: 'workstation' }, {
    hosted, reviewHosted: hosted, client, discover: async () => discovery, pause: () => delay(5),
    capturePlaytestFrame: async () => {
      captures++;
      canonical ??= new Date().toISOString();
      return { image: png, mimeType: 'image/png', out: { target: 'uefn', backend: 'printwindow', captured_at: canonical.replace(/Z$/, '000+00:00'),
        sha256: selection.sha256, window: wrongWindow && captures >= 3 ? { ...boundWindow, hwnd: '101' } : boundWindow } };
    },
  });
  for (let attempt = 0; attempt < 250 && !calls.some(entry => entry.tool === 'playtest_run_update' && entry.args.lifecycle === 'completed'); attempt++) await delay(5);
  assert.ok(calls.some(entry => entry.tool === 'playtest_run_update' && entry.args.lifecycle === 'completed'));
  return { calls, uploads, client, registered, captureCount: () => captures, canonical, staged,
    failLink: () => { unconfirmed = true; } };
}

test('only local stdio can approve one previously staged bound editor frame', async t => {
  assert.equal(tools(false).has(name), false);
  const tool = tools(true).get(name);
  assert.ok(tool, 'stdio registers the explicit frame link action');
  assert.equal(tool.schema.consent.safeParse(false).success, false);
  const { calls, uploads, client, registered, captureCount, canonical, failLink } = await fixture(t);
  const screenshots = uploads.filter(upload => upload.data.kind === 'screenshot');
  assert.equal(screenshots.length, 1);
  assert.equal(screenshots[0].scope.captured_at, canonical);
  assert.equal(calls.some(entry => entry.tool === 'editor_relay_frame_link'), false);
  const capturedBefore = captureCount();
  const uploadedBefore = uploads.length;
  assert.equal((await tool.handler({ ...selection, consent: false })).isError, true);
  assert.equal((await tool.handler({ ...selection, run_id: 'foreign-run' })).isError, true);
  assert.equal((await tool.handler({ ...selection, sha256: 'a'.repeat(64) })).isError, true);
  assert.equal((await runWithCaller({ uid: 'untrusted' }, () => tool.handler(selection))).isError, true);
  const result = await tool.handler(selection);
  assert.equal(result.isError, false, result.content[0].text);
  assert.doesNotMatch(result.content[0].text, /session_nonce|workstation-private/);
  assert.deepEqual(calls.filter(entry => entry.tool === 'editor_relay_frame_link').map(entry => entry.args), [{
    ...scope, ...selection, machine_id: 'workstation', client_id: 'runner-one', session_nonce: registered.session_nonce,
  }]);
  failLink();
  const uncertain = await tool.handler(selection);
  assert.equal(uncertain.isError, true);
  assert.match(uncertain.content[0].text, /editor_frame_link_unconfirmed_check_hosted_frame_list/);
  assert.equal(uncertain.content[0].text.includes(registered.session_nonce), false);
  client.instance = { processId: 55, projectName: 'Different' };
  assert.equal((await tool.handler(selection)).isError, true);
  assert.equal(calls.filter(entry => entry.tool === 'editor_relay_frame_link').length, 2);
  assert.equal(captureCount(), capturedBefore);
  assert.equal(uploads.length, uploadedBefore);
});

test('a staged screenshot from a different window on the same PID is ineligible', async t => {
  const tool = tools(true).get(name);
  assert.ok(tool, 'stdio registers the explicit frame link action');
  const { calls, uploads, staged } = await fixture(t, { wrongWindow: true });
  assert.equal(uploads.filter(upload => upload.data.kind === 'screenshot').length, 1, 'the ordinary playtest evidence path remains available');
  assert.equal((await tool.handler(staged)).isError, true);
  assert.equal(calls.some(entry => entry.tool === 'editor_relay_frame_link'), false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schemaSha256 } from '../src/epic-native-tools.js';
import { createJobRelay, isTransientHostedError, backoffMs } from '../src/headless-job-relay.js';

const SCHEMA = { type: 'object', additionalProperties: false, properties: {} };
const fetchFailed = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) });

function makeRelay(runs) {
  return createJobRelay({
    engine: 'fake', toolset: 'T.Fake', machineSuffix: 'fake', machineEnv: 'FAKE_MACHINE_ID', envPrefix: 'FAKE',
    detect: async args => ({ version: args.version || '1.0', path: args.path || '/engine/a' }),
    catalog: () => [{ toolset: 'T.Fake', tool: 'job', inputSchema: SCHEMA }],
    runTool: async (r, command) => { runs.push(command.call_id); return { ok: true }; },
    summary: r => ({ version: r.tool.version }),
    label: tool => tool.version, target: tool => tool.path,
  });
}

/** Scripted hosted side: each poll takes the next step; a function step can throw or return. */
function hostedScript(steps, log = []) {
  return {
    log, resets: 0,
    resetSession() { this.resets++; },
    async call(name, args) {
      log.push({ name, args });
      if (name === 'editor_relay_register') return { catalog_sha256: 'hash' };
      if (name === 'editor_relay_complete') { const step = steps.complete?.shift(); if (step) return step(); return {}; }
      if (name === 'editor_relay_poll') { const step = steps.poll.shift(); if (!step) { steps.onEmpty?.(); return { status: 'idle', command: null }; } return step(); }
      return {};
    },
  };
}
const job = id => () => ({ status: 'dispatched', command: { call_id: id, dispatch_token: 'd', toolset: 'T.Fake', tool: 'job', arguments: {}, catalog_sha256: 'hash', schema_sha256: schemaSha256(SCHEMA) } });
const settle = async (relay, args) => { for (let n = 0; n < 500 && ['running', 'recovering'].includes(relay.status(args).state); n++) await new Promise(r => setTimeout(r, 2)); return relay.status(args); };

test('transport errors are told apart from refusals', () => {
  assert.equal(isTransientHostedError(fetchFailed()), true);
  assert.equal(isTransientHostedError(new Error('hosted_http_503')), true);
  assert.equal(isTransientHostedError(new Error('hosted_http_404')), true, 'an expired MCP session');
  assert.equal(isTransientHostedError(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })), true);
  assert.equal(isTransientHostedError(new Error('hosted_tool_failed: "Connector actor or session mismatch."')), false);
  assert.equal(isTransientHostedError(new Error('hosted_http_403')), false);
  assert.equal(isTransientHostedError(new Error('hosted_authentication_required')), false);
  assert.deepEqual([1, 2, 3, 6, 9].map(n => backoffMs(n, () => 0)), [2000, 4000, 8000, 60000, 60000]);
});

test('an idle poll that fails with "fetch failed" backs off and recovers; the status shows the fault', async () => {
  const runs = [], relay = makeRelay(runs), pauses = [];
  let midway;
  const steps = { poll: [() => { throw fetchFailed(); }, () => { midway = relay.status(); throw fetchFailed(); }, job('j1')], onEmpty: () => relay.stop() };
  const hosted = hostedScript(steps);
  const started = await relay.start({ project_id: 'p' }, { hosted, env: { FAKE_WORK_DIR: mkdtempSync(join(tmpdir(), 'fake-')) }, pause: async ms => { pauses.push(ms); } });
  assert.equal(started.machine_id.endsWith(':fake-1.0'), true);
  const final = await settle(relay);
  assert.equal(midway.state, 'recovering'); assert.equal(midway.fault.kind, 'poll'); assert.equal(midway.fault.attempts, 1); assert.match(midway.fault.error, /fetch failed \(ECONNRESET\)/);
  assert.equal(final.state, 'stopped', JSON.stringify(final));
  assert.equal(final.fault, null); assert.equal(final.recoveries, 1); assert.equal(final.last_fault.attempts, 2); assert.ok(final.last_fault.recovered_at);
  assert.deepEqual(runs, ['j1']);
  assert.equal(hosted.resets, 2, 'a fresh MCP session after each failure');
  assert.ok(pauses[0] >= 2000 && pauses[1] >= 4000);
});

test('a lost poll reply is reconciled by a new session; the lost command is never run or replayed', async () => {
  const runs = [], relay = makeRelay(runs);
  const steps = { poll: [() => ({ status: 'busy', command: null }), job('j2')], onEmpty: () => relay.stop() };
  const hosted = hostedScript(steps);
  await relay.start({ project_id: 'p' }, { hosted, env: { FAKE_WORK_DIR: mkdtempSync(join(tmpdir(), 'fake-')) }, pause: async () => {} });
  const final = await settle(relay);
  const registers = hosted.log.filter(c => c.name === 'editor_relay_register');
  assert.equal(registers.length, 2); assert.notEqual(registers[0].args.session_nonce, registers[1].args.session_nonce);
  const polls = hosted.log.filter(c => c.name === 'editor_relay_poll');
  assert.equal(polls.at(-1).args.session_nonce, registers[1].args.session_nonce, 'later polls use the new session');
  assert.equal(final.reconciliations, 1); assert.match(final.last_reconciliation.outcome, /will not be replayed/);
  assert.deepEqual(runs, ['j2'], 'only the newly dispatched job ran');
});

test('a failed completion is re-sent unchanged; the job itself runs once', async () => {
  const runs = [], relay = makeRelay(runs);
  const steps = { poll: [job('j3')], complete: [() => { throw new Error('hosted_http_502'); }], onEmpty: () => relay.stop() };
  const hosted = hostedScript(steps);
  await relay.start({ project_id: 'p' }, { hosted, env: { FAKE_WORK_DIR: mkdtempSync(join(tmpdir(), 'fake-')) }, pause: async () => {} });
  const final = await settle(relay);
  const completes = hosted.log.filter(c => c.name === 'editor_relay_complete');
  assert.equal(completes.length, 2); assert.deepEqual(completes[0].args, completes[1].args);
  assert.deepEqual(runs, ['j3']); assert.equal(final.completed, 1); assert.equal(final.last_fault.kind, 'complete');
});

test('a refusal from the server still stops the connector; a long outage stops it with the fault shown', async () => {
  const runs = [], relay = makeRelay(runs);
  const hosted = hostedScript({ poll: [() => { throw new Error('hosted_tool_failed: "Connector actor or session mismatch."'); }] });
  await relay.start({ project_id: 'p' }, { hosted, env: { FAKE_WORK_DIR: mkdtempSync(join(tmpdir(), 'fake-')) }, pause: async () => {} });
  const refused = await settle(relay);
  assert.equal(refused.state, 'failed'); assert.match(refused.error, /session mismatch/);

  const relay2 = makeRelay(runs);
  let clock = 0; const realNow = Date.now; Date.now = () => realNow() + clock;
  try {
    const down = hostedScript({ poll: Array.from({ length: 50 }, () => () => { throw fetchFailed(); }) });
    await relay2.start({ project_id: 'p' }, { hosted: down, env: { FAKE_WORK_DIR: mkdtempSync(join(tmpdir(), 'fake-')), FAKE_RECOVERY_SECONDS: '120' }, pause: async ms => { clock += ms; } });
    const gave = await settle(relay2);
    assert.equal(gave.state, 'failed'); assert.match(gave.error, /hosted_unreachable: poll failed \d+ times/);
    assert.equal(gave.fault.kind, 'poll'); assert.ok(gave.fault.attempts >= 3 && gave.fault.attempts < 10);
  } finally { Date.now = realNow; }
  assert.deepEqual(runs, []);
});

test('two engines on one host are two labelled connectors with their own status; one target cannot be connected twice', async () => {
  const runs = [], relay = makeRelay(runs);
  const env = { FAKE_WORK_DIR: mkdtempSync(join(tmpdir(), 'fake-')) };
  const a = await relay.start({ project_id: 'p', version: '5.8', path: '/engine/58' }, { hosted: hostedScript({ poll: [] }), env, pause: async () => { await new Promise(r => setTimeout(r, 5)); } });
  const b = await relay.start({ project_id: 'p', version: '5.9', path: '/engine/59' }, { hosted: hostedScript({ poll: [] }), env, pause: async () => { await new Promise(r => setTimeout(r, 5)); } });
  assert.notEqual(a.machine_id, b.machine_id); assert.match(a.machine_id, /:fake-5\.8$/); assert.match(b.machine_id, /:fake-5\.9$/);
  const all = relay.status();
  assert.equal(all.connectors.length, 2); assert.deepEqual(all.connectors.map(c => c.version).sort(), ['5.8', '5.9']);
  assert.equal(relay.status({ machine_id: a.machine_id }).version, '5.8');
  await assert.rejects(relay.start({ project_id: 'p', version: '5.8b', path: '/engine/58' }, { hosted: hostedScript({ poll: [] }), env }), /fake_target_already_connected/);
  assert.throws(() => relay.stop(), /fake_machine_id_required/);
  relay.stop({ machine_id: a.machine_id }); relay.stop({ machine_id: b.machine_id });
  assert.equal((await settle(relay, { machine_id: a.machine_id })).state, 'stopped');
  assert.equal((await settle(relay, { machine_id: b.machine_id })).state, 'stopped');
});

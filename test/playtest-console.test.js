// BMON-1313 (draft): console platform, typed controller choices and refusals.
// Fixtures stand in for the BMON-1312 console window source and the BMON-1311 reviewed action
// map; nothing here touches a real console, bridge or hosted service.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { runPlaytest, playtestStatus, stopPlaytest } from '../src/playtest-runner.js';
import { validateScenario } from '../src/playtest-rules.js';
import { capturePlaytestFrame, listPlaytestSources } from '../src/playtest-capture.js';
import {
  CONTROLLER_CHOICES, PC_TO_CONTROLLER, REFERENCE_PAD_STATES, CONSOLE_ACTION_MAP_SCHEMA,
  controllerLabel, parseConsoleSource, assertReviewedActionMap,
} from '../src/playtest-console.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
let directory, previousDirectory;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'jev-console-')); previousDirectory = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previousDirectory === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previousDirectory; await rm(directory, { recursive: true, force: true }); });

const limits = { max_steps: 2, max_seconds: 5, settle_ms: 0 };
const XBOX = { platform: 'xbox', route: 'xbox_remote_play' };
const reviewedMap = (platform = 'xbox', choices = REFERENCE_PAD_STATES, review = {}) => ({
  schema: CONSOLE_ACTION_MAP_SCHEMA, platform, choices: structuredClone(choices),
  review: { status: 'reviewed', ticket: 'BMON-1311', reviewer: 'fixture-reviewer', reviewed_at: '2026-12-01T00:00:00Z', receipt: 'fixture-receipt', ...review },
});
function frame({ hwnd = '77', consoleProof = { ...XBOX, window_only: true, verified: true }, captured_at = new Date().toISOString() } = {}) {
  return { image: png, mimeType: 'image/png', out: { ok: true, source: 'console:xbox_remote_play', captured_at, width: 280, height: 280, sha256: createHash('sha256').update(png).digest('hex'), shot: `shot-${randomUUID()}`, window: { hwnd, pid: 501, process_started: 'fixture-start' }, ...(consoleProof ? { console: consoleProof } : {}) } };
}
const verifiedHealth = (overrides = {}) => ({
  capabilities: { window_input: true, console_window_capture: true, console_window_input: true },
  console: { ...XBOX, window_only: true, verified: true, receipt: 'fixture-route-receipt' }, gamepad: { available: true }, ...overrides,
});

function harness(options = {}) {
  const { judge, health = verifiedHealth(), frames, env = { UEFN_PLAYTEST_CONSOLE: '1' } } = options;
  const map = Object.hasOwn(options, 'map') ? options.map : reviewedMap();
  const id = `console-${randomUUID()}`, calls = [], inputs = [], pings = [], captures = [];
  let revision = 0;
  const hosted = {
    call: async (name, args) => {
      calls.push({ name, args });
      if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
      if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
      if (name === 'playtest_run_update') return { run: { revision: ++revision } };
      if (name === 'playtest_run_stop') return { run: { revision: ++revision, stop_requested: true } };
      if (name === 'visual_review') {
        if (judge) return judge(args);
        return { status: 'reviewed', answers: Object.fromEntries(Object.entries(args.questions).map(([qid]) => [qid, { type: 'noul', noul: qid.startsWith('runner_') ? .01 : .95 }])) };
      }
      return { status: 'ok' };
    },
    upload: async () => ({ revision: ++revision, evidence: { id: `evidence-${revision}` } }),
  };
  const deps = { env, hosted, consoleActionMap: map, evidence: { resolve: () => null },
    capture: async request => { captures.push(request); return frames ? frames(captures.length) : frame(); },
    bridge: async request => {
      if (request.cmd === 'ping') { pings.push(request); return health; }
      inputs.push(request); return { ok: true, window: request.window };
    } };
  return { id, calls, inputs, pings, captures, deps };
}
async function completed(run_id) {
  for (let i = 0; i < 400; i++) {
    const state = await playtestStatus({ run_id });
    if (state.state !== 'running') return state;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('test runner did not terminate');
}
const pressScenario = (action = { type: 'controller', choice: 'a_button', ms: 120 }) => ({ name: 'Console press', initial: 'act', states: {
  act: { questions: {}, rules: [{ action, next: 'done' }] },
  done: { questions: {}, rules: [{ outcome: 'OBSERVED' }] },
} });
const consoleArgs = (extra = {}) => ({ project_id: 'fixture-project', platform: 'xbox', source: 'console:xbox_remote_play', mode: 'control', scenario: pressScenario(), limits, report: false, ...extra });
const noEffect = h => { assert.equal(h.calls.length, 0, 'no hosted call'); assert.equal(h.captures.length, 0, 'no capture'); assert.deepEqual(h.inputs, []); };

test('platform defaults to pc; an unknown platform is refused before any effect', async () => {
  const h = harness();
  await assert.rejects(runPlaytest(consoleArgs({ platform: 'switch' }), h.deps), /invalid_playtest_platform/);
  noEffect(h); assert.equal(h.pings.length, 0);
});

test('console runs are gated off by default (no client opt-in)', async () => {
  const h = harness({ env: {} });
  await assert.rejects(runPlaytest(consoleArgs(), h.deps), /console_playtest_disabled/);
  noEffect(h); assert.equal(h.pings.length, 0);
});

test('missing or mismatched console source is refused', async () => {
  for (const [source, code] of [[undefined, /console_source_required/], ['fortnite', /console_source_required/], ['console:steam_link', /unknown_console_source/], ['console:chiaki', /console_source_platform_mismatch/]]) {
    const h = harness();
    await assert.rejects(runPlaytest(consoleArgs({ source }), h.deps), code, String(source));
    noEffect(h); assert.equal(h.pings.length, 0);
  }
});

test('an unverified, unreviewed or incomplete action map is refused (1311 contract)', async () => {
  const partial = { ...REFERENCE_PAD_STATES }; delete partial.a_button;
  for (const [map, reason] of [
    [null, 'missing'],
    [{ ...reviewedMap(), schema: 'other' }, 'schema'],
    [reviewedMap('ps'), 'platform_mismatch'],
    [reviewedMap('xbox', REFERENCE_PAD_STATES, { status: 'draft' }), 'not_reviewed'],
    [reviewedMap('xbox', REFERENCE_PAD_STATES, { ticket: 'BMON-9999' }), 'not_reviewed'],
    [reviewedMap('xbox', REFERENCE_PAD_STATES, { receipt: '' }), 'not_reviewed'],
    [reviewedMap('xbox', { ...REFERENCE_PAD_STATES, turbo: { buttons: ['a'] } }), 'unknown_choice:turbo'],
    [reviewedMap('xbox', { ...REFERENCE_PAD_STATES, a_button: { buttons: ['dpad_up', 'dpad_down'] } }), 'invalid_state:a_button'],
    [reviewedMap('xbox', partial), 'missing_choices:a_button'],
  ]) {
    const h = harness({ map });
    await assert.rejects(runPlaytest(consoleArgs(), h.deps), new RegExp(`console_action_map_unverified: ${reason}`), reason);
    noEffect(h); assert.equal(h.pings.length, 0);
  }
});

test('the action map is read from client config only and must be JSON', async () => {
  const file = join(directory, 'xbox-map.json');
  await writeFile(file, JSON.stringify(reviewedMap()));
  const h = harness({ map: undefined, env: { UEFN_PLAYTEST_CONSOLE: '1', UEFN_PLAYTEST_CONSOLE_ACTION_MAP: file } });
  await runPlaytest(consoleArgs(), h.deps);
  assert.equal((await completed(h.id)).inputs, 1);
  const bad = harness({ map: undefined, env: { UEFN_PLAYTEST_CONSOLE: '1', UEFN_PLAYTEST_CONSOLE_ACTION_MAP: join(directory, 'map.yaml') } });
  await assert.rejects(runPlaytest(consoleArgs(), bad.deps), /console_action_map_unverified: path_must_be_json/);
  noEffect(bad);
});

test('an unverified console window source is refused (1312 contract)', async () => {
  const base = verifiedHealth();
  for (const [health, reason] of [
    [{ capabilities: { window_input: true } }, 'bridge_lacks_console_window_capture'],
    [{ ...base, console: { ...base.console, route: 'xbox_app' } }, 'route_not_reported'],
    [{ ...base, console: { ...base.console, window_only: false } }, 'not_window_only'],
    [{ ...base, console: { ...base.console, verified: false } }, 'route_not_verified'],
    [{ ...base, console: { ...base.console, receipt: undefined } }, 'route_not_verified'],
    [{ ...base, capabilities: { ...base.capabilities, console_window_input: false } }, 'bridge_lacks_console_window_input'],
    [{ ...base, gamepad: { available: false, reason: 'vigem_bus_unavailable' } }, 'controller_transport_unavailable:vigem_bus_unavailable'],
  ]) {
    const h = harness({ health });
    await assert.rejects(runPlaytest(consoleArgs(), h.deps), new RegExp(`console_window_source_unverified: ${reason}`), reason);
    noEffect(h);
    assert.deepEqual(h.pings, [{ cmd: 'ping', probe_console: XBOX, probe_gamepad: true }]);
  }
});

test('keyboard, mouse and text actions are refused on console runs; controller choices are refused on pc', async () => {
  for (const action of [{ type: 'key', key: 'e' }, { type: 'hold', key: 'w', ms: 200 }, { type: 'text', text: 'hi' }, { type: 'gamepad', state: { buttons: ['a'] }, ms: 100 }]) {
    const h = harness();
    await assert.rejects(runPlaytest(consoleArgs({ scenario: pressScenario(action) }), h.deps), new RegExp(`console_requires_controller_choices: ${action.type}`));
    noEffect(h);
  }
  const pc = harness();
  await assert.rejects(runPlaytest({ ...consoleArgs(), platform: undefined, source: 'fortnite' }, pc.deps), /controller_choice_requires_console_platform/);
  noEffect(pc);
});

test('controller actions are typed: known choice, bounded duration, choice question options', () => {
  const ok = validateScenario(pressScenario({ type: 'controller', choice: 'left_stick_up', ms: 2000 }));
  assert.equal(ok.states.act.rules[0].action.choice, 'left_stick_up');
  assert.throws(() => validateScenario(pressScenario({ type: 'controller', choice: 'turbo', ms: 100 })), /invalid_controller_choice/);
  assert.throws(() => validateScenario(pressScenario({ type: 'controller', choice: 'left_stick_up' })), /invalid_action_fields/);
  assert.throws(() => validateScenario(pressScenario({ type: 'controller', choice: 'left_stick_up', ms: 2001 })), /invalid_action_duration/);
  assert.throws(() => validateScenario(pressScenario({ type: 'controller', choice: 'a_button', from: 'x', ms: 100 })), /invalid_action_fields/);
  const fromScenario = criteria => ({ name: 'Pick', initial: 'act', states: { act: { questions: { move: { type: 'choice', instructions: 'Which controller input moves toward the door in @image:frame?', criteria } }, rules: [{ action: { type: 'controller', from: 'move', ms: 300 } }] } } });
  validateScenario(fromScenario({ left_stick_up: 'door ahead', left_stick_left: 'door left' }));
  assert.throws(() => validateScenario(fromScenario({ left_stick_up: 'ok', press_e: 'pc key' })), /controller_from_requires_choice_question/);
  assert.throws(() => validateScenario({ name: 'Bad', initial: 'act', states: { act: { questions: { move: { type: 'noul' } }, rules: [{ action: { type: 'controller', from: 'move', ms: 300 } }] } } }), /controller_from_requires_choice_question/);
});

test('verified fixture route: a fixed choice dispatches the reviewed report to the console window', async () => {
  const h = harness();
  await runPlaytest(consoleArgs(), h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'OBSERVED', result.reason);
  assert.equal(result.platform, 'xbox');
  assert.equal(result.console_route, 'xbox_remote_play');
  assert.equal(h.inputs.length, 1);
  const [input] = h.inputs;
  assert.equal(input.cmd, 'window_input');
  assert.deepEqual(input.action, { type: 'gamepad', state: { buttons: ['a'] }, ms: 120 });
  assert.deepEqual(input.console, XBOX);
  assert.deepEqual(input.window, { hwnd: '77', pid: 501, process_started: 'fixture-start' });
  assert.equal(h.captures[0].source, 'console:xbox_remote_play');
  const create = h.calls.find(c => c.name === 'playtest_run_create');
  assert.equal(create.args.metadata.platform, 'xbox');
  assert.equal(create.args.metadata.console.input_vocabulary, 'controller');
  assert.equal(create.args.metadata.console.action_map_review.ticket, 'BMON-1311');
  const review = h.calls.find(c => c.name === 'visual_review');
  assert.equal(review.args.context.input_vocabulary, 'controller');
  assert.ok(review.args.context.controller_choices.some(c => c.choice === 'x_button' && c.label === 'X'));
  const dispatched = h.calls.flatMap(c => c.args.event?.events || []).find(e => e.type === 'input');
  assert.deepEqual(dispatched.controller, { choice: 'a_button', label: 'A', platform: 'xbox', ms: 120 });
});

test('the judge picks the controller choice; low confidence goes to review with no input', async () => {
  const scenario = { name: 'Judge picks', initial: 'act', states: {
    act: { questions: { move: { type: 'choice', instructions: 'Which controller input moves toward the door in @image:frame?', criteria: { left_stick_up: 'door ahead', left_stick_left: 'door to the left' } } }, rules: [{ action: { type: 'controller', from: 'move', ms: 400 }, next: 'done' }] },
    done: { questions: {}, rules: [{ outcome: 'OBSERVED' }] },
  } };
  const judgeWith = p => args => ({ status: 'reviewed', answers: { runner_login: { type: 'noul', noul: .01 }, runner_disconnect: { type: 'noul', noul: .01 },
    ...(args.questions.move ? { move: { type: 'choice', choice: 'left_stick_up', probabilities: { left_stick_up: p, left_stick_left: 1 - p }, confidence: p } } : {}) } });
  const sure = harness({ judge: judgeWith(.9) });
  await runPlaytest(consoleArgs({ scenario }), sure.deps);
  assert.equal((await completed(sure.id)).outcome, 'OBSERVED');
  assert.deepEqual(sure.inputs[0].action, { type: 'gamepad', state: { left_stick: [0, 32767] }, ms: 400 });
  const unsure = harness({ judge: judgeWith(.55) });
  await runPlaytest(consoleArgs({ scenario }), unsure.deps);
  const result = await completed(unsure.id);
  assert.equal(result.outcome, 'CONTROLLER_REVIEW');
  assert.equal(result.reason, 'controller_choice_uncertain');
  assert.deepEqual(unsure.inputs, []);
});

test('window lost between steps stops the run before input', async () => {
  const scenario = { name: 'Look then press', initial: 'look', states: {
    look: { questions: {}, rules: [{ action: { type: 'wait', ms: 0 }, next: 'act' }] },
    act: { questions: {}, rules: [{ action: { type: 'controller', choice: 'a_button', ms: 100 }, next: 'act' }] },
  } };
  const h = harness({ frames: n => frame({ hwnd: n === 1 ? '77' : '78' }) });
  await runPlaytest(consoleArgs({ scenario }), h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'ERROR');
  assert.match(result.reason, /console_window_lost/);
  assert.deepEqual(h.inputs, []);
});

test('a frame without verified console route proof stops before judgment or input', async () => {
  for (const consoleProof of [null, { ...XBOX, window_only: true, verified: false }, { platform: 'xbox', route: 'xbox_app', window_only: true, verified: true }]) {
    const h = harness({ frames: () => frame({ consoleProof }) });
    await runPlaytest(consoleArgs(), h.deps);
    const result = await completed(h.id);
    assert.match(result.reason, /console_window_source_unverified: frame_not_from_verified_route/);
    assert.equal(h.calls.filter(c => c.name === 'visual_review').length, 0);
    assert.deepEqual(h.inputs, []);
  }
});

test('a stale console frame stops before judgment or input', async () => {
  const h = harness({ frames: () => frame({ captured_at: new Date(Date.now() - 10_000).toISOString() }) });
  await runPlaytest(consoleArgs(), h.deps);
  const result = await completed(h.id);
  assert.match(result.reason, /stale_capture/);
  assert.equal(h.calls.filter(c => c.name === 'visual_review').length, 0);
  assert.deepEqual(h.inputs, []);
});

test('local stop during judgment prevents the pending controller input', async () => {
  let release, entered;
  const judging = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const h = harness({ judge: async () => { entered(); await pending; return { status: 'reviewed', answers: {} }; } });
  await runPlaytest(consoleArgs(), h.deps);
  await judging;
  await stopPlaytest({ run_id: h.id }); release();
  assert.equal((await completed(h.id)).outcome, 'STOPPED');
  assert.deepEqual(h.inputs, []);
});

test('mapping tables: every PC intent is unverified pending BMON-1311; PS labels differ from Xbox', () => {
  assert.ok(PC_TO_CONTROLLER.length >= 10);
  for (const row of PC_TO_CONTROLLER) {
    assert.equal(row.verified, false);
    assert.equal(row.review, 'BMON-1311');
    assert.ok(CONTROLLER_CHOICES.includes(row.choice), row.choice);
  }
  assert.equal(PC_TO_CONTROLLER.find(r => r.intent === 'interact').choice, 'x_button');
  assert.equal(controllerLabel('xbox', 'x_button'), 'X');
  assert.equal(controllerLabel('ps', 'x_button'), 'square');
  assert.equal(controllerLabel('ps', 'a_button'), 'cross');
  assert.deepEqual(Object.keys(REFERENCE_PAD_STATES).sort(), [...CONTROLLER_CHOICES].sort());
  // The reference table alone (no review block) never authorizes a run.
  assert.throws(() => assertReviewedActionMap({ schema: CONSOLE_ACTION_MAP_SCHEMA, platform: 'xbox', choices: REFERENCE_PAD_STATES }, 'xbox', ['a_button']), /not_reviewed/);
  assert.deepEqual(parseConsoleSource('console:chiaki'), { platform: 'ps', route: 'chiaki' });
});

test('console sources are listed as gated, and capture has no console route until BMON-1312', async () => {
  const listed = listPlaytestSources({ env: {} }).sources.filter(s => s.type === 'console_window');
  assert.deepEqual(listed.map(s => s.id).sort(), ['console:chiaki', 'console:ps_remote_play', 'console:xbox_app', 'console:xbox_remote_play']);
  assert.ok(listed.every(s => s.input === false && /gated/.test(s.status)));
  let windowCalls = 0;
  await assert.rejects(capturePlaytestFrame({ source: 'console:xbox_app' }, { env: {}, captureWindow: async () => { windowCalls++; } }), /console_capture_route_unavailable/);
  assert.equal(windowCalls, 0);
});

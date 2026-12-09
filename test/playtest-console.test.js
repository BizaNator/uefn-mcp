// BMON-1313 (draft): console platform, typed controller choices and refusals.
// Fixtures stand in for the BMON-1312 console capture (uefn-mcp #257 window_screenshot
// projection) and the BMON-1311 reviewed action map; nothing here touches a real console,
// bridge or hosted service.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { runPlaytest, playtestStatus, stopPlaytest } from '../src/playtest-runner.js';
import { validateScenario } from '../src/playtest-rules.js';
import { capturePlaytestFrame, listPlaytestSources } from '../src/playtest-capture.js';
import {
  CONTROLLER_CHOICES, PC_TO_CONTROLLER, REFERENCE_PAD_STATES, CONSOLE_ACTION_MAP_SCHEMA, CONSOLE_ROUTE_CONTRACT,
  controllerLabel, parseConsoleSource, assertReviewedActionMap,
} from '../src/playtest-console.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
let directory, previousDirectory;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'jev-console-')); previousDirectory = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previousDirectory === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previousDirectory; await rm(directory, { recursive: true, force: true }); });

const limits = { max_steps: 2, max_seconds: 5, settle_ms: 0 };
const verified = (receipt = 'fixture-receipt') => ({ status: 'verified', receipt });
const captureOnly = { capture: verified('capture-receipt'), control: { status: 'unverified', receipt: null } };
const fullyVerified = { capture: verified('capture-receipt'), control: verified('control-receipt') };
const reviewedMap = ({ platform = 'xbox', choices = REFERENCE_PAD_STATES, review = {}, routes = { xbox: fullyVerified } } = {}) => ({
  schema: CONSOLE_ACTION_MAP_SCHEMA, platform, routes: structuredClone(routes), choices: structuredClone(choices),
  review: { status: 'reviewed', ticket: 'BMON-1311', reviewer: 'fixture-reviewer', reviewed_at: '2026-12-01T00:00:00Z', receipt: 'fixture-receipt', ...review },
});
// Mirrors the #257 captureWindow projection for target xbox.
function frame({ hwnd = '77', window: windowOverrides = {}, out: outOverrides = {}, captured_at = new Date().toISOString() } = {}) {
  return { image: png, mimeType: 'image/png', out: { ok: true, capture_version: 1, target: 'xbox', backend: 'printwindow', captured_at, width: 280, height: 280,
    sha256: createHash('sha256').update(png).digest('hex'), shot: `w${randomUUID()}`,
    window: { hwnd, pid: 501, process_started: '133000000000000000', executable: 'XboxPcApp.exe', rect: [0, 0, 1280, 720], owner_chain: [], window_class: 'WinUIDesktopWin32WindowClass', cloaked: false, package_family: 'Microsoft.GamingApp_8wekyb3d8bbwe', ...windowOverrides },
    ...outOverrides } };
}
const health = (overrides = {}) => ({ ok: true, pong: true, version: 6, capabilities: { window_input: 1, mouse_hold: true, ptt: true }, gamepad: { available: true }, ...overrides });

function harness(options = {}) {
  const { judge, health: bridgeHealth = health(), frames, env = { UEFN_PLAYTEST_CONSOLE: '1' } } = options;
  const map = Object.hasOwn(options, 'map') ? options.map : reviewedMap();
  const id = `console-${randomUUID()}`, calls = [], inputs = [], pings = [], captures = [], uploads = [];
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
    upload: async (_scope, value) => { uploads.push(value); return { revision: ++revision, evidence: { id: `evidence-${revision}` } }; },
  };
  const deps = { env, hosted, consoleActionMap: map, evidence: { resolve: () => null },
    capture: async request => { captures.push(request); return frames ? frames(captures.length, request) : frame(); },
    bridge: async request => {
      if (request.cmd === 'ping') { pings.push(request); return bridgeHealth; }
      inputs.push(request); return { ok: true, window: request.window };
    } };
  return { id, calls, inputs, pings, captures, uploads, deps };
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
const consoleArgs = (extra = {}) => ({ project_id: 'fixture-project', platform: 'xbox', source: 'console:xbox', mode: 'control', scenario: pressScenario(), limits, report: false, collect_logs: false, ...extra });
const noEffect = h => { assert.equal(h.calls.length, 0, 'no hosted call'); assert.equal(h.captures.length, 0, 'no capture'); assert.deepEqual(h.inputs, []); };
const screenshots = h => h.uploads.filter(u => u.kind === 'screenshot');

test('the shared route contract matches the #257 capture targets and the runner vocabulary', async () => {
  const onDisk = JSON.parse(await readFile(new URL('../src/data/console-route-contract.json', import.meta.url), 'utf8'));
  assert.deepEqual(onDisk, CONSOLE_ROUTE_CONTRACT);
  assert.deepEqual(Object.keys(onDisk.routes).sort(), ['chiaki', 'ps_remote_play', 'xbox']);
  assert.deepEqual(Object.fromEntries(Object.entries(onDisk.routes).map(([id, r]) => [id, [r.platform, r.capture_target, r.executables]])), {
    xbox: ['xbox', 'xbox', ['XboxPcApp.exe', 'XboxPcAppCE.exe']], ps_remote_play: ['ps', 'ps_remote_play', ['RemotePlay.exe']], chiaki: ['ps', 'chiaki', ['chiaki.exe']],
  });
  assert.equal(onDisk.routes.xbox.package_family, 'microsoft.gamingapp_8wekyb3d8bbwe');
  assert.deepEqual(onDisk.control_input.request_fields, ['cmd', 'shot', 'window', 'action', 'max_age_ms']);
  assert.deepEqual(onDisk.controller_choices, [...CONTROLLER_CHOICES]);
});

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
  for (const [source, code] of [[undefined, /console_source_required/], ['fortnite', /console_source_required/], ['console:xbox_app', /unknown_console_source/], ['console:chiaki', /console_source_platform_mismatch/]]) {
    const h = harness();
    await assert.rejects(runPlaytest(consoleArgs({ source }), h.deps), code, String(source));
    noEffect(h); assert.equal(h.pings.length, 0);
  }
});

test('an unverified, unreviewed, unbound or incomplete action map is refused (1311 contract)', async () => {
  const partial = { ...REFERENCE_PAD_STATES }; delete partial.a_button;
  for (const [map, reason] of [
    [null, 'missing'],
    [{ ...reviewedMap(), schema: 'uefn-console-action-map/1' }, 'schema'],
    [reviewedMap({ platform: 'ps', routes: { chiaki: fullyVerified } }), 'platform_mismatch'],
    [reviewedMap({ review: { status: 'draft' } }), 'not_reviewed'],
    [reviewedMap({ review: { ticket: 'BMON-9999' } }), 'not_reviewed'],
    [reviewedMap({ review: { receipt: '' } }), 'not_reviewed'],
    [reviewedMap({ routes: { chiaki: fullyVerified } }), 'route_platform_mismatch:chiaki'],
    [reviewedMap({ routes: { xbox: { capture: verified() } } }), 'route_binding:xbox'],
    [reviewedMap({ routes: {} }), 'route_not_bound:xbox'],
    [reviewedMap({ choices: { ...REFERENCE_PAD_STATES, turbo: { buttons: ['a'] } } }), 'unknown_choice:turbo'],
    [reviewedMap({ choices: { ...REFERENCE_PAD_STATES, a_button: { buttons: ['dpad_up', 'dpad_down'] } } }), 'invalid_state:a_button'],
    [reviewedMap({ choices: partial }), 'missing_choices:a_button'],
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

test('an unverified capture target is refused for observe and control', async () => {
  for (const [map, bridgeHealth, reason] of [
    [reviewedMap({ routes: { xbox: { capture: { status: 'unverified', receipt: null }, control: verified() } } }), health(), 'no_verified_capture_receipt'],
    [reviewedMap(), health({ version: 5 }), 'bridge_lacks_console_capture_target'],
  ]) for (const mode of ['observe', 'control']) {
    const h = harness({ map, health: bridgeHealth });
    await assert.rejects(runPlaytest(consoleArgs({ mode }), h.deps), new RegExp(`console_capture_target_unverified: ${reason}`), `${mode}:${reason}`);
    noEffect(h);
  }
});

test('JOINED path: a capture-verified route without a verified control transport is refused for input', async () => {
  // Reviewed binding says capture verified, control not: refused before any probe, capture or record.
  const noReceipt = harness({ map: reviewedMap({ routes: { xbox: captureOnly } }) });
  await assert.rejects(runPlaytest(consoleArgs(), noReceipt.deps), /console_control_transport_unverified: no_verified_control_receipt/);
  noEffect(noReceipt); assert.equal(noReceipt.pings.length, 0);
  // Control receipt present, but the bridge has no controller transport right now.
  for (const [bridgeHealth, reason] of [
    [health({ gamepad: { available: false, reason: 'vigem_bus_unavailable' } }), 'controller_unavailable:vigem_bus_unavailable'],
    [health({ gamepad: undefined }), 'controller_unavailable:probe_not_supported'],
    [health({ capabilities: {} }), 'bridge_lacks_window_input'],
  ]) {
    const h = harness({ health: bridgeHealth });
    await assert.rejects(runPlaytest(consoleArgs(), h.deps), new RegExp(`console_control_transport_unverified: ${reason}`), reason);
    noEffect(h);
    assert.deepEqual(h.pings, [{ cmd: 'ping', probe_gamepad: true }]);
  }
  // The same capture-only route may still observe: capture runs, no input is possible.
  const observe = harness({ map: reviewedMap({ routes: { xbox: captureOnly } }) });
  await runPlaytest(consoleArgs({ mode: 'observe', scenario: undefined, limits: { ...limits, max_steps: 1 } }), observe.deps);
  const result = await completed(observe.id);
  assert.equal(result.outcome, 'OBSERVED', result.reason);
  assert.deepEqual(observe.pings, [{ cmd: 'ping' }]);
  assert.deepEqual(observe.inputs, []);
  const metadata = observe.calls.find(c => c.name === 'playtest_run_create').args.metadata.console;
  assert.equal(metadata.capture_receipt, 'capture-receipt');
  assert.equal(metadata.control_receipt, null);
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

test('verified fixture route: a fixed choice dispatches the reviewed report through the #257 window_input shape', async () => {
  const h = harness();
  await runPlaytest(consoleArgs(), h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'OBSERVED', result.reason);
  assert.equal(result.platform, 'xbox');
  assert.equal(result.console_route, 'xbox');
  assert.equal(h.inputs.length, 1);
  const [input] = h.inputs;
  // Exactly the fields the bridge accepts; it derives the console target from the shot.
  assert.deepEqual(Object.keys(input).sort(), [...CONSOLE_ROUTE_CONTRACT.control_input.request_fields].sort());
  assert.deepEqual(input.action, { type: 'gamepad', state: { buttons: ['a'] }, ms: 120 });
  assert.deepEqual(input.window, { hwnd: '77', pid: 501, process_started: '133000000000000000' });
  assert.equal(h.captures[0].source, 'console:xbox');
  const create = h.calls.find(c => c.name === 'playtest_run_create');
  assert.equal(create.args.metadata.platform, 'xbox');
  assert.deepEqual([create.args.metadata.console.capture_target, create.args.metadata.console.capture_receipt, create.args.metadata.console.control_receipt], ['xbox', 'capture-receipt', 'control-receipt']);
  assert.equal(create.args.metadata.console.input_vocabulary, 'controller');
  assert.equal(create.args.metadata.console.action_map_review.ticket, 'BMON-1311');
  const review = h.calls.find(c => c.name === 'visual_review');
  assert.equal(review.args.context.input_vocabulary, 'controller');
  assert.ok(review.args.context.controller_choices.some(c => c.choice === 'x_button' && c.label === 'X'));
  const dispatched = h.calls.flatMap(c => c.args.event?.events || []).find(e => e.type === 'input');
  assert.deepEqual(dispatched.controller, { choice: 'a_button', label: 'A', platform: 'xbox', route: 'xbox', ms: 120 });
});

const pickScenario = { name: 'Judge picks', initial: 'act', states: {
  act: { questions: { move: { type: 'choice', instructions: 'Which controller input moves toward the door in @image:frame?', criteria: { left_stick_up: 'door ahead', left_stick_left: 'door to the left' } } }, rules: [{ action: { type: 'controller', from: 'move', ms: 400 }, next: 'done' }] },
  done: { questions: {}, rules: [{ outcome: 'OBSERVED' }] },
} };
const judgeAnswer = move => args => ({ status: 'reviewed', answers: { runner_login: { type: 'noul', noul: .01 }, runner_disconnect: { type: 'noul', noul: .01 }, ...(args.questions.move ? { move } : {}) } });

test('the judge picks a controller choice bound to the source question, with one named confidence measure', async () => {
  const sure = harness({ judge: judgeAnswer({ type: 'choice', choice: 'left_stick_up', probabilities: { left_stick_up: .9, left_stick_left: .1 }, confidence: .9 }) });
  await runPlaytest(consoleArgs({ scenario: pickScenario }), sure.deps);
  assert.equal((await completed(sure.id)).outcome, 'OBSERVED');
  assert.deepEqual(sure.inputs[0].action, { type: 'gamepad', state: { left_stick: [0, 32767] }, ms: 400 });
  const dispatched = sure.calls.flatMap(c => c.args.event?.events || []).find(e => e.type === 'input');
  assert.equal(dispatched.controller.confidence_measure, 'choice_probability');
  assert.equal(dispatched.controller.choice_probability, .9);
  assert.equal(dispatched.controller.from, 'move');
});

test('an invalid, out-of-question, out-of-range, ambiguous or uncertain judged choice goes to review with no input', async () => {
  for (const [move, reason] of [
    // a_button is mapped in the reviewed map but is NOT one of this question's declared options
    [{ type: 'choice', choice: 'a_button', probabilities: { a_button: .9, left_stick_left: .1 } }, 'controller_choice_invalid: options_do_not_match_question'],
    [{ type: 'choice', choice: 'a_button', probabilities: { left_stick_up: .05, left_stick_left: .05, a_button: .9 } }, 'controller_choice_invalid: options_do_not_match_question'],
    [{ type: 'choice', choice: 'a_button', probabilities: { left_stick_up: .9, left_stick_left: .1 } }, 'controller_choice_invalid: choice_not_top_declared_option'],
    [{ type: 'choice', choice: 'left_stick_up', probabilities: { left_stick_up: 1.4, left_stick_left: -.4 } }, 'controller_choice_invalid: probability_out_of_range'],
    [{ type: 'choice', choice: 'left_stick_up', probabilities: { left_stick_up: .9, left_stick_left: .9 } }, 'controller_choice_invalid: probabilities_do_not_sum_to_1'],
    [{ type: 'choice', choice: 'left_stick_up', probabilities: { left_stick_up: .5, left_stick_left: .5 } }, 'controller_choice_ambiguous'],
    [{ type: 'choice', choice: 'left_stick_up', probabilities: { left_stick_up: .55, left_stick_left: .45 }, confidence: .99 }, 'controller_choice_uncertain'],
    [{ type: 'noul', noul: .9 }, 'controller_choice_invalid: missing_choice_answer'],
    [undefined, 'controller_choice_invalid: missing_choice_answer'],
  ]) {
    const h = harness({ judge: judgeAnswer(move) });
    await runPlaytest(consoleArgs({ scenario: pickScenario }), h.deps);
    const result = await completed(h.id);
    assert.equal(result.outcome, 'CONTROLLER_REVIEW', reason);
    assert.equal(result.reason, reason);
    assert.deepEqual(h.inputs, [], reason);
  }
});

const lookThenPress = { name: 'Look then press', initial: 'look', states: {
  look: { questions: {}, rules: [{ action: { type: 'wait', ms: 0 }, next: 'act' }] },
  act: { questions: {}, rules: [{ action: { type: 'controller', choice: 'a_button', ms: 100 }, next: 'act' }] },
} };

test('window lost between steps stops the run before input, and the rejected frame is not evidence', async () => {
  const lost = frame({ hwnd: '78' });
  const h = harness({ frames: n => n === 1 ? frame() : lost });
  await runPlaytest(consoleArgs({ scenario: lookThenPress }), h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'ERROR');
  assert.match(result.reason, /console_window_lost/);
  assert.deepEqual(h.inputs, []);
  // The first, validated frame may be retained; the rejected second frame never is.
  assert.equal(h.captures.length, 2);
  assert.ok(screenshots(h).length >= 1);
  assert.ok(screenshots(h).every(u => !u.filename.includes('-error.')), 'no error-labelled image from the rejected frame');
});

test('a frame failing the #257 capture identity stops before judgment, input or image evidence', async () => {
  for (const [label, f] of [
    ['wrong target', frame({ out: { target: 'fortnite' } })],
    ['wrong capture version', frame({ out: { capture_version: 2 } })],
    ['wrong backend', frame({ out: { backend: 'desktop' } })],
    ['wrong executable', frame({ window: { executable: 'msedge.exe' } })],
    ['cloaked', frame({ window: { cloaked: true } })],
    ['owned window', frame({ window: { owner_chain: ['12'] } })],
    ['shell frame class', frame({ window: { window_class: 'ApplicationFrameWindow' } })],
    ['wrong package family', frame({ window: { package_family: 'Contoso.App_123' } })],
    ['missing identity', frame({ window: { pid: undefined } })],
  ]) {
    const h = harness({ frames: () => f });
    await runPlaytest(consoleArgs(), h.deps);
    const result = await completed(h.id);
    assert.match(result.reason, label === 'missing identity' ? /console_window_lost/ : /console_capture_identity_unverified/, label);
    assert.equal(h.calls.filter(c => c.name === 'visual_review').length, 0, label);
    assert.deepEqual(h.inputs, [], label);
    assert.deepEqual(screenshots(h), [], `${label}: rejected frame produced image evidence`);
  }
});

test('a stale console frame stops before judgment, input or image evidence', async () => {
  const h = harness({ frames: () => frame({ captured_at: new Date(Date.now() - 10_000).toISOString() }) });
  await runPlaytest(consoleArgs(), h.deps);
  const result = await completed(h.id);
  assert.match(result.reason, /stale_capture/);
  assert.equal(h.calls.filter(c => c.name === 'visual_review').length, 0);
  assert.deepEqual(h.inputs, []);
  assert.deepEqual(screenshots(h), []);
});

test('a stop during capture keeps that unvalidated frame out of the evidence', async () => {
  let h;
  h = harness({ frames: () => { stopPlaytest({ run_id: h.id }); return frame({ window: { cloaked: true } }); } });
  await runPlaytest(consoleArgs(), h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'STOPPED');
  assert.deepEqual(h.inputs, []);
  assert.deepEqual(screenshots(h), []);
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
  assert.throws(() => assertReviewedActionMap({ schema: CONSOLE_ACTION_MAP_SCHEMA, platform: 'xbox', routes: { xbox: fullyVerified }, choices: REFERENCE_PAD_STATES }, 'xbox', ['a_button']), /not_reviewed/);
  assert.deepEqual(parseConsoleSource('console:chiaki'), { platform: 'ps', route: 'chiaki' });
});

test('console sources are listed as gated, and capture delegates to the #257 window_screenshot target', async () => {
  const listed = listPlaytestSources({ env: {} }).sources.filter(s => s.type === 'console_window');
  assert.deepEqual(listed.map(s => s.id).sort(), ['console:chiaki', 'console:ps_remote_play', 'console:xbox']);
  assert.ok(listed.every(s => s.input === false && /gated/.test(s.status)));
  const requests = [];
  const sentinel = frame();
  const window = { hwnd: '77', pid: 501, process_started: '133000000000000000' };
  assert.equal(await capturePlaytestFrame({ source: 'console:chiaki', window }, { env: {}, captureWindow: async request => { requests.push(request); return sentinel; } }), sentinel);
  assert.deepEqual(requests, [{ target: 'chiaki', window, maxEdge: 1280, format: 'jpeg', quality: 80 }]);
  await assert.rejects(capturePlaytestFrame({ source: 'console:steam_link' }, { env: {}, captureWindow: async () => { throw new Error('must not capture'); } }), /unknown_console_source/);
});

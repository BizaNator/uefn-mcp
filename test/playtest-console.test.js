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
import { runPlaytest, playtestStatus, stopPlaytest, reviewScene } from '../src/playtest-runner.js';
import { withProjectScope } from './fixtures/hosted-scope.js';
import { validateScenario } from '../src/playtest-rules.js';
import { capturePlaytestFrame, listPlaytestSources } from '../src/playtest-capture.js';
import {
  CONTROLLER_CHOICES, PC_TO_CONTROLLER, REFERENCE_PAD_STATES, CONSOLE_ACTION_MAP_SCHEMA, CONSOLE_ROUTE_CONTRACT,
  controllerLabel, parseConsoleSource, assertReviewedActionMap, assertConsoleReady, isConsoleAdmitted,
} from '../src/playtest-console.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv10dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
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
// Mirrors the #257 (bridge v7, head 2f1ed807) captureWindow projection for target xbox.
function frame({ hwnd = '77', captureOnly = false, window: windowOverrides = {}, out: outOverrides = {}, captured_at = new Date().toISOString() } = {}) {
  return { image: png, mimeType: 'image/png', out: { ok: true, capture_version: 1, target: 'xbox', ...(captureOnly ? { capture_only: true } : {}), backend: 'printwindow', captured_at, width: 280, height: 280,
    sha256: createHash('sha256').update(png).digest('hex'), shot: `w${randomUUID()}`,
    window: { hwnd, pid: 501, process_started: '133000000000000000', executable: 'XboxPcApp.exe', rect: [0, 0, 1280, 720], owner_chain: [], window_class: 'WinUIDesktopWin32WindowClass', cloaked: false, package_family: 'Microsoft.GamingApp_8wekyb3d8bbwe', ...windowOverrides },
    ...outOverrides } };
}
// #257 v7 ping: version plus generic capabilities, no console route list. probe_gamepad adds gamepad.
const health = (overrides = {}) => ({ ok: true, pong: true, version: 7, backend: 'native', capabilities: { window_input: 1, mouse_hold: true, ptt: true }, ...overrides });
const withPad = (base = {}) => request => request.probe_gamepad ? health({ gamepad: { available: true }, ...base }) : health(base);
// Control-path plumbing (choice resolution, dispatch shape, stop and evidence guards) runs against
// this route status, injected through the internal deps seam only. Tests marked `v7: true` use the
// real pinned table for bridges v7/v8, which refuse input on xbox shots. Bridge v10 accepts it.
const FUTURE_TRANSPORT = { xbox: { capture: 'supported', capture_only: false, control: 'supported' } };
const v10 = () => health({ version: 10 });
const v10Pad = () => withPad({ version: 10 });

function harness(options = {}) {
  const v7 = options.v7 === true;
  const { judge, health: bridgeHealth = v7 ? health() : withPad(), frames: frameFn, env = { UEFN_PLAYTEST_CONSOLE: '1' } } = options;
  const frames = frameFn || (() => frame({ captureOnly: v7 }));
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
        if (judge) {
          const result = await judge(args);
          if (args.questions.runner_console_gameplay && result.answers && !Object.hasOwn(result.answers, 'runner_console_gameplay')) {
            result.answers.runner_console_gameplay = { type: 'noul', noul: .95 };
          }
          return result;
        }
        return { status: 'reviewed', answers: Object.fromEntries(Object.entries(args.questions).map(([qid]) => [qid, { type: 'noul', noul: qid === 'runner_console_gameplay' || !qid.startsWith('runner_') ? .95 : .01 }])) };
      }
      return { status: 'ok' };
    },
    upload: async (_scope, value) => { uploads.push(value); return { revision: ++revision, evidence: { id: `evidence-${revision}` } }; },
  };
  const deps = { env, hosted: withProjectScope(hosted), consoleActionMap: map, evidence: { resolve: () => null }, ...(v7 ? {} : { consoleBridgeRouteStatus: FUTURE_TRANSPORT }),
    capture: async request => { captures.push(request); return frames(captures.length, request); },
    bridge: async request => {
      if (request.cmd === 'ping') { pings.push(request); return typeof bridgeHealth === 'function' ? bridgeHealth(request) : bridgeHealth; }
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
  // Bridge v7 (#257): xbox capture-only, PS routes reserved. Bridge v10: xbox capture and control.
  assert.deepEqual(Object.keys(onDisk.bridge_route_status), ['7', '10']);
  const v7 = onDisk.bridge_route_status['7'];
  assert.deepEqual(v7.xbox, { capture: 'supported', capture_only: true, control: 'refused', input_refusal: 'console_capture_only' });
  assert.equal(v7.ps_remote_play.capture, 'reserved');
  assert.equal(v7.chiaki.capture, 'reserved');
  assert.ok(Object.values(v7).every(r => r.control !== 'supported'));
  const v10t = onDisk.bridge_route_status['10'];
  assert.deepEqual(v10t.xbox, { capture: 'supported', capture_only: false, control: 'supported' });
  assert.equal(v10t.ps_remote_play.capture, 'reserved');
  assert.equal(v10t.chiaki.capture, 'reserved');
  assert.equal(onDisk.capture_identity.capture_only_field, 'capture_only');
});

test('bridge v7: a verified Xbox capture observes; the same route refuses control at preflight (bridge refuses input)', async () => {
  // Even with a fully verified map binding and an attachable controller, v7 xbox is capture-only.
  const control = harness({ v7: true, health: withPad() });
  await assert.rejects(runPlaytest(consoleArgs(), control.deps), /console_control_requires_bridge_v10: bridge_capture_only:xbox/);
  noEffect(control);
  assert.deepEqual(control.pings, [{ cmd: 'ping' }], 'no gamepad probe counts as console evidence');
  const observe = harness({ v7: true, map: reviewedMap({ routes: { xbox: captureOnly } }) });
  await runPlaytest(consoleArgs({ mode: 'observe', scenario: undefined, limits: { ...limits, max_steps: 1 } }), observe.deps);
  const result = await completed(observe.id);
  assert.equal(result.outcome, 'OBSERVED', result.reason);
  assert.deepEqual(observe.pings, [{ cmd: 'ping' }]);
  assert.deepEqual(observe.inputs, []);
  assert.deepEqual(observe.captures.map(c => c.source), ['console:xbox']);
  const metadata = observe.calls.find(c => c.name === 'playtest_run_create').args.metadata.console;
  assert.deepEqual([metadata.capture_receipt, metadata.control_receipt], ['capture-receipt', null]);
});

test('bridge v7: reserved ps_remote_play and chiaki are refused before capture or run create', async () => {
  for (const route of ['ps_remote_play', 'chiaki']) for (const mode of ['observe', 'control']) {
    const h = harness({ v7: true, map: reviewedMap({ platform: 'ps', routes: { [route]: fullyVerified } }) });
    await assert.rejects(runPlaytest(consoleArgs({ platform: 'ps', source: `console:${route}`, mode, scenario: mode === 'observe' ? undefined : pressScenario() }), h.deps),
      new RegExp(`console_capture_target_unverified: route_reserved:${route}`), `${route}:${mode}`);
    noEffect(h);
  }
});

test('v6 generic window_input / gamepad health, or an unknown bridge version, is not console evidence', async () => {
  for (const [bridgeHealth, version] of [
    [health({ version: 6, gamepad: { available: true } }), '6'], [health({ version: 5, gamepad: { available: true } }), '5'],
    [health({ version: undefined }), 'unknown'], [{ capabilities: { window_input: 1 }, gamepad: { available: true } }, 'unknown'],
  ]) for (const mode of ['observe', 'control']) {
    const h = harness({ v7: true, health: bridgeHealth });
    await assert.rejects(runPlaytest(consoleArgs({ mode, scenario: mode === 'observe' ? undefined : pressScenario() }), h.deps),
      new RegExp(`console_capture_target_unverified: bridge_version_unsupported:${version}`), `${version}:${mode}`);
    noEffect(h);
  }
});

test('bridge 8: the newest pinned table not above it (v7) applies; Xbox observes and control needs bridge v10', async () => {
  const v8 = () => health({ version: 8 });
  const control = harness({ v7: true, health: v8() });
  await assert.rejects(runPlaytest(consoleArgs(), control.deps), /console_control_requires_bridge_v10: bridge_capture_only:xbox/);
  noEffect(control);
  const observe = harness({ v7: true, health: v8(), map: reviewedMap({ routes: { xbox: captureOnly } }) });
  await runPlaytest(consoleArgs({ mode: 'observe', scenario: undefined, limits: { ...limits, max_steps: 1 } }), observe.deps);
  const result = await completed(observe.id);
  assert.equal(result.outcome, 'OBSERVED', result.reason);
  assert.deepEqual(observe.inputs, []);
  for (const route of ['ps_remote_play', 'chiaki']) {
    const h = harness({ v7: true, health: v8() });
    await assert.rejects(runPlaytest(consoleArgs({ source: `console:${route}`, platform: 'ps', mode: 'observe', scenario: undefined }), h.deps), new RegExp(`console_capture_target_unverified: route_reserved:${route}`));
    noEffect(h);
  }
});

test('bridge v10: Xbox control runs with the built-in action map, no opt-in and no receipts', async () => {
  const h = harness({ v7: true, health: v10Pad(), map: undefined, env: {}, frames: () => frame() });
  await runPlaytest(consoleArgs(), h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'OBSERVED', result.reason);
  assert.equal(h.inputs.length, 1);
  assert.deepEqual(h.inputs[0].action, { type: 'gamepad', state: { buttons: ['a'] }, ms: 120 });
  assert.deepEqual(h.inputs[0].window, { hwnd: '77', pid: 501, process_started: '133000000000000000' });
  // A mixed-version capture-only frame must never authorize control.
  const legacyFrame = harness({ v7: true, health: v10Pad(), frames: () => frame({ captureOnly: true }) });
  await runPlaytest(consoleArgs(), legacyFrame.deps);
  assert.equal((await completed(legacyFrame.id)).reason, 'console_capture_only');
  assert.equal(legacyFrame.inputs.length, 0);
  // A control run still needs a controller that can attach right now.
  const noPad = harness({ v7: true, health: v10(), map: undefined, env: {} });
  await assert.rejects(runPlaytest(consoleArgs(), noPad.deps), /console_control_transport_unverified: controller_unavailable/);
  noEffect(noPad);
});

test('bridge v9 without scoped capability stays observation-only', async () => {
  const legacyHealth = withPad({ version: 9 });
  const h = harness({ v7: true, health: legacyHealth, frames: () => frame() });
  await assert.rejects(runPlaytest(consoleArgs(), h.deps), /console_control_requires_bridge_v10/);
  noEffect(h);
  const observe = harness({ v7: true, health: legacyHealth, frames: () => frame() });
  await runPlaytest(consoleArgs({ mode: 'observe', scenario: undefined }), observe.deps);
  assert.equal((await completed(observe.id)).outcome, 'OBSERVED');
});

test('bridge v10: an Xbox observe run needs no opt-in and no action map', async () => {
  const h = harness({ v7: true, health: v10(), map: undefined, env: {} });
  await runPlaytest(consoleArgs({ mode: 'observe', scenario: undefined, limits: { ...limits, max_steps: 1 } }), h.deps);
  assert.equal((await completed(h.id)).outcome, 'OBSERVED');
});

test('platform defaults to pc; an unknown platform is refused before any effect', async () => {
  const h = harness();
  await assert.rejects(runPlaytest(consoleArgs({ platform: 'switch' }), h.deps), /invalid_playtest_platform/);
  noEffect(h); assert.equal(h.pings.length, 0);
});

test('console runs are enabled by default (no client opt-in needed)', async () => {
  const h = harness({ env: {} });
  await runPlaytest(consoleArgs({ mode: 'observe', scenario: undefined, limits: { ...limits, max_steps: 1 } }), h.deps);
  assert.equal((await completed(h.id)).outcome, 'OBSERVED');
});

test('missing or mismatched console source is refused', async () => {
  for (const [source, code] of [[undefined, /console_source_required/], ['fortnite', /console_source_required/], ['console:xbox_app', /unknown_console_source/], ['console:chiaki', /console_source_platform_mismatch/]]) {
    const h = harness();
    await assert.rejects(runPlaytest(consoleArgs({ source }), h.deps), code, String(source));
    noEffect(h); assert.equal(h.pings.length, 0);
  }
});

test('a configured action map is checked for shape; review blocks and route bindings are optional', async () => {
  const partial = { ...REFERENCE_PAD_STATES }; delete partial.a_button;
  for (const [map, reason] of [
    [{ ...reviewedMap(), schema: 'uefn-console-action-map/1' }, 'schema'],
    [reviewedMap({ platform: 'ps', routes: { chiaki: fullyVerified } }), 'platform_mismatch'],
    [reviewedMap({ routes: { chiaki: fullyVerified } }), 'route_platform_mismatch:chiaki'],
    [reviewedMap({ choices: { ...REFERENCE_PAD_STATES, turbo: { buttons: ['a'] } } }), 'unknown_choice:turbo'],
    [reviewedMap({ choices: { ...REFERENCE_PAD_STATES, a_button: { buttons: ['dpad_up', 'dpad_down'] } } }), 'invalid_state:a_button'],
    [reviewedMap({ choices: partial }), 'missing_choices:a_button'],
  ]) {
    const h = harness({ map });
    await assert.rejects(runPlaytest(consoleArgs(), h.deps), new RegExp(`console_action_map_unverified: ${reason}`), reason);
    noEffect(h); assert.deepEqual(h.pings, [{ cmd: 'ping' }], 'route support is read first; no gamepad probe');
  }
  for (const map of [undefined, reviewedMap({ review: { status: 'draft' } }), reviewedMap({ routes: {} }),
    reviewedMap({ routes: { xbox: { capture: verified() } } })]) {
    const h = harness({ map });
    await runPlaytest(consoleArgs(), h.deps);
    assert.equal((await completed(h.id)).inputs, 1, JSON.stringify(map));
  }
});

test('the action map is read from client config only and must be JSON', async () => {
  const file = join(directory, 'xbox-map.json');
  await writeFile(file, JSON.stringify(reviewedMap()));
  const h = harness({ map: undefined, env: { UEFN_PLAYTEST_CONSOLE: '1', UEFN_PLAYTEST_CONSOLE_ACTION_MAP: file } });
  await runPlaytest(consoleArgs(), h.deps);
  assert.equal((await completed(h.id)).inputs, 1);
  const builtin = harness({ map: undefined, env: { UEFN_PLAYTEST_CONSOLE_ACTION_MAP: '' } });
  await runPlaytest(consoleArgs(), builtin.deps);
  assert.equal((await completed(builtin.id)).inputs, 1);
  const bad = harness({ map: undefined, env: { UEFN_PLAYTEST_CONSOLE: '1', UEFN_PLAYTEST_CONSOLE_ACTION_MAP: join(directory, 'map.yaml') } });
  await assert.rejects(runPlaytest(consoleArgs(), bad.deps), /console_action_map_unverified: path_must_be_json/);
  noEffect(bad);
});

test('route receipts in the configured map are optional', async () => {
  const map = reviewedMap({ routes: { xbox: { capture: { status: 'unverified', receipt: null }, control: { status: 'unverified', receipt: null } } } });
  for (const mode of ['observe', 'control']) {
    const h = harness({ map });
    await runPlaytest(consoleArgs({ mode, scenario: mode === 'observe' ? undefined : pressScenario() }), h.deps);
    const result = await completed(h.id);
    assert.equal(result.outcome, 'OBSERVED', `${mode}: ${result.reason}`);
  }
});

test('an older bridge (v7/v8) still refuses Xbox control; a missing controller is refused', async () => {
  const v7 = harness({ v7: true, map: reviewedMap({ routes: { xbox: captureOnly } }) });
  await assert.rejects(runPlaytest(consoleArgs(), v7.deps), /console_control_requires_bridge_v10: bridge_capture_only:xbox/);
  noEffect(v7);
  for (const [probe, reason] of [
    [{ gamepad: { available: false, reason: 'vigem_bus_unavailable' } }, 'controller_unavailable:vigem_bus_unavailable'],
    [{}, 'controller_unavailable:probe_not_supported'],
  ]) {
    const h = harness({ health: request => health(request.probe_gamepad ? probe : {}) });
    await assert.rejects(runPlaytest(consoleArgs(), h.deps), new RegExp(`console_control_transport_unverified: ${reason}`), reason);
    noEffect(h);
    assert.deepEqual(h.pings, [{ cmd: 'ping' }, { cmd: 'ping', probe_gamepad: true }]);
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

test('hypothetical control route: a fixed choice dispatches the reviewed report through the #257 window_input shape', async () => {
  const h = harness();
  await runPlaytest(consoleArgs(), h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'OBSERVED', result.reason);
  assert.equal(result.platform, 'xbox');
  assert.equal(result.console_route, 'xbox');
  assert.equal(h.inputs.length, 1);
  const [input] = h.inputs;
  // Only fields the bridge accepts; it derives the console target from the shot. max_age_ms is
  // optional since #261 (sent only when an input frame-age limit is configured).
  assert.deepEqual(Object.keys(input).filter(k => !CONSOLE_ROUTE_CONTRACT.control_input.request_fields.includes(k)), []);
  assert.deepEqual(Object.keys(input).sort(), ['action', 'cmd', 'max_age_ms', 'shot', 'window']);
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

test('the Xbox frame-host window is admitted, v7 refuses its control, and hosted-child drift stops the run', async () => {
  const app = { hwnd: '79', pid: 502, process_started: '133000000000000001', executable: 'XboxPcApp.exe',
    package_family: 'Microsoft.GamingApp_8wekyb3d8bbwe' };
  const hostedFrame = (hosted_app) => frame({ captureOnly: true, window: {
    executable: 'ApplicationFrameHost.exe', window_class: 'ApplicationFrameWindow', hosted_app,
  } });
  const admitted = harness({ v7: true, frames: () => hostedFrame(app) });
  await runPlaytest(consoleArgs({ mode: 'observe', scenario: undefined }), admitted.deps);
  assert.equal((await completed(admitted.id)).outcome, 'OBSERVED');
  assert.equal(admitted.inputs.length, 0);
  assert.ok(screenshots(admitted).length > 0);

  const denied = harness({ v7: true, frames: () => hostedFrame(app) });
  await assert.rejects(runPlaytest(consoleArgs(), denied.deps), /console_control_requires_bridge_v10/);
  assert.equal(denied.captures.length, 0);
  assert.equal(denied.inputs.length, 0);

  const drift = harness({ v7: true, frames: n => hostedFrame(n === 1 ? app : { ...app, process_started: '133000000000000002' }) });
  await runPlaytest(consoleArgs({ mode: 'observe', scenario: undefined, limits: { max_steps: 2 } }), drift.deps);
  assert.match((await completed(drift.id)).reason, /console_window_lost/);
  assert.equal(drift.inputs.length, 0);
});

test('automation requires visible Fortnite gameplay before a controller press', async () => {
  const h = harness({ v10: true, judge: () => ({ status: 'reviewed', answers: {
    runner_login: { type: 'noul', noul: .01 }, runner_disconnect: { type: 'noul', noul: .01 },
    runner_console_gameplay: { type: 'noul', noul: .1 },
  } }) });
  await runPlaytest(consoleArgs(), h.deps);
  assert.equal((await completed(h.id)).reason, 'console_gameplay_not_verified');
  assert.equal(h.inputs.length, 0);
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

test('mapping tables: every PC intent maps to a controller choice; PS labels differ from Xbox', () => {
  assert.ok(PC_TO_CONTROLLER.length >= 10);
  for (const row of PC_TO_CONTROLLER) {
    assert.ok(CONTROLLER_CHOICES.includes(row.choice), row.choice);
  }
  assert.equal(PC_TO_CONTROLLER.find(r => r.intent === 'interact').choice, 'x_button');
  assert.equal(controllerLabel('xbox', 'x_button'), 'X');
  assert.equal(controllerLabel('ps', 'x_button'), 'square');
  assert.equal(controllerLabel('ps', 'a_button'), 'cross');
  assert.deepEqual(Object.keys(REFERENCE_PAD_STATES).sort(), [...CONTROLLER_CHOICES].sort());
  // The reference table alone (no review block) is a valid map.
  assert.deepEqual(assertReviewedActionMap({ schema: CONSOLE_ACTION_MAP_SCHEMA, platform: 'xbox', routes: { xbox: fullyVerified }, choices: REFERENCE_PAD_STATES }, 'xbox', ['a_button']).review, null);
  assert.deepEqual(parseConsoleSource('console:chiaki'), { platform: 'ps', route: 'chiaki' });
});

test('console sources list Xbox as released for capture and control, and capture delegates to the window_screenshot target', async () => {
  const listed = listPlaytestSources({ env: {} }).sources.filter(s => s.type === 'console_window');
  assert.deepEqual(listed.map(s => s.id).sort(), ['console:chiaki', 'console:ps_remote_play', 'console:xbox']);
  assert.deepEqual(Object.fromEntries(listed.map(s => [s.id, [s.bridge_version, s.capture, s.capture_only, s.input, s.control]])), {
    'console:xbox': [10, 'supported', false, true, 'supported'], 'console:ps_remote_play': [10, 'reserved', null, false, 'off'], 'console:chiaki': [10, 'reserved', null, false, 'off'],
  });
  const requests = [];
  const sentinel = frame({ captureOnly: true });
  const window = { hwnd: '77', pid: 501, process_started: '133000000000000000' };
  const captureWindow = async request => { requests.push(request); return sentinel; };
  // Only a context admitted by the console preflight unlocks the console branch.
  const admission = await assertConsoleReady({ platform: 'xbox', source: 'console:xbox', scenario: null, mode: 'observe' },
    { env: { UEFN_PLAYTEST_CONSOLE: '1' }, consoleActionMap: reviewedMap({ routes: { xbox: captureOnly } }), bridge: async () => health() });
  assert.equal(await capturePlaytestFrame({ source: 'console:xbox', window, admission }, { env: {}, captureWindow }), sentinel);
  assert.deepEqual(requests, [{ target: 'xbox', window, maxEdge: 1280, format: 'jpeg', quality: 80 }]);
});

test('the shared capture helper refuses console sources without an admitted preflight context', async () => {
  let windowCalls = 0;
  const captureWindow = async () => { windowCalls++; return frame({ captureOnly: true }); };
  const admission = await assertConsoleReady({ platform: 'xbox', source: 'console:xbox', scenario: null, mode: 'observe' },
    { env: { UEFN_PLAYTEST_CONSOLE: '1' }, consoleActionMap: reviewedMap({ routes: { xbox: captureOnly } }), bridge: async () => health() });
  for (const [label, request] of [
    ['no admission', { source: 'console:xbox' }],
    ['forged plain object', { source: 'console:xbox', admission: { ...admission } }],
    ['admission for another source', { source: 'console:chiaki', admission }],
    ['unknown route', { source: 'console:steam_link', admission }],
  ]) {
    await assert.rejects(capturePlaytestFrame(request, { env: {}, captureWindow }), /console_source_requires_playtest_preflight/, label);
  }
  assert.equal(windowCalls, 0);
  assert.equal(isConsoleAdmitted(admission, 'console:xbox'), true);
});

test('review_scene refuses a console source or reference_source before any capture or upload', async () => {
  for (const args of [
    { project_id: 'fixture-project', source: 'console:xbox' },
    { project_id: 'fixture-project', reference_source: 'console:xbox' },
    { project_id: 'fixture-project', source: 'uefn', reference_source: 'console:chiaki' },
    { project_id: 'fixture-project', source: 'console:ps_remote_play', questions: { q: { type: 'noul', instructions: 'Is @image:frame a menu?' } } },
  ]) {
    let captures = 0, calls = 0, uploads = 0;
    const deps = { env: { UEFN_PLAYTEST_CONSOLE: '1' }, capture: async () => { captures++; return frame({ captureOnly: true }); },
      hosted: { call: async () => { calls++; return {}; }, upload: async () => { uploads++; return {}; } } };
    await assert.rejects(reviewScene(args, deps), /console_source_requires_playtest_preflight/, JSON.stringify(args));
    assert.deepEqual([captures, calls, uploads], [0, 0, 0], JSON.stringify(args));
  }
});

test('the runner path hands its admitted preflight context to every console capture', async () => {
  const h = harness({ v7: true, map: reviewedMap({ routes: { xbox: captureOnly } }) });
  await runPlaytest(consoleArgs({ mode: 'observe', scenario: undefined, limits: { ...limits, max_steps: 1 } }), h.deps);
  assert.equal((await completed(h.id)).outcome, 'OBSERVED');
  assert.equal(h.captures.length, 1);
  assert.ok(isConsoleAdmitted(h.captures[0].admission, 'console:xbox'));
  // Run snapshots and hosted metadata never carry the admission object or the map.
  assert.ok(!JSON.stringify(h.calls).includes('"choices"'));
});

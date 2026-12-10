// Console playtest support for the runner (BMON-1313, DRAFT).
//
// Runner side only. It consumes two contracts owned elsewhere, pinned in the shared schema
// src/data/console-route-contract.json (route IDs, capture identity, control input, action map):
//   - BMON-1312 (uefn-mcp #257, bridge v7): CAPTURE of the native Xbox app window through the
//     window_screenshot target xbox, returned with capture_only:true; the bridge refuses every
//     window_input on a console shot (console_capture_only). ps_remote_play and chiaki are
//     reserved route IDs the bridge refuses.
//   - BMON-1311: the reviewed per-platform action map, which also BINDS routes and records,
//     per route, a capture verification and a SEPARATE control-transport verification.
//
// "Verified capture target" and "verified control transport" are distinct. A route can be
// capture-verified with no verified control transport: observe runs may proceed, control runs
// are refused (console_control_transport_unverified) before any capture or hosted record.
// Today ALL console control is OFF: no pinned bridge version supports control on any route.
//
// Console runs are gated (refused) by default: UEFN_PLAYTEST_CONSOLE=1 must be set in client
// config, and the built-in tables below are UNVERIFIED reference data that never authorize a run.

import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { refusal } from './editor-instance-binding.js';
import { validGamepadState, CONTROLLER_CHOICES, CONSOLE_ROUTE_CONTRACT } from './playtest-rules.js';

export { CONTROLLER_CHOICES, CONSOLE_ROUTE_CONTRACT };

export const PLATFORMS = ['pc', 'xbox', 'ps'];
export const CONSOLE_ACTION_MAP_SCHEMA = CONSOLE_ROUTE_CONTRACT.action_map.schema;
export const CONSOLE_ROUTES = CONSOLE_ROUTE_CONTRACT.routes;
// One confidence measure for judge-selected choices: the judged probability of the chosen
// option within the source question's declared options.
export const CONTROLLER_CONFIDENCE_MEASURE = 'choice_probability';
export const CONTROLLER_CHOICE_MIN_P = 0.6;
const SUM_TOLERANCE = 0.02;
const VERIFIED = CONSOLE_ROUTE_CONTRACT.action_map.verified_status;
const IDENTITY = CONSOLE_ROUTE_CONTRACT.capture_identity;

const CHOICES = new Set(CONTROLLER_CHOICES);
// Console contexts admitted by assertConsoleReady. Only these unlock the shared console capture
// branch; a plain object, JSON tool argument or another caller's context cannot be forged in.
const ADMITTED = new WeakSet();
export function isConsoleAdmitted(admission, source) {
  return !!admission && ADMITTED.has(admission) && admission.source === source;
}
export const isControllerChoice = choice => CHOICES.has(choice);
const plain = x => x && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.length > 0;
const unit = x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;

// Per-platform button labels (choices are named by Xbox position).
const PS_LABELS = { a_button: 'cross', b_button: 'circle', x_button: 'square', y_button: 'triangle', lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2', ls_click: 'L3', rs_click: 'R3', menu: 'options', view: 'touchpad_press' };
const XBOX_LABELS = { a_button: 'A', b_button: 'B', x_button: 'X', y_button: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT', ls_click: 'left_stick_click', rs_click: 'right_stick_click', menu: 'menu', view: 'view' };
export function controllerLabel(platform, choice) {
  return (platform === 'ps' ? PS_LABELS : XBOX_LABELS)[choice] || choice;
}

// PC keyboard intent -> controller choice. Fortnite default controller layout as understood
// today; UNVERIFIED until BMON-1311 reviews it. Never used to authorize or dispatch input.
export const PC_TO_CONTROLLER = Object.freeze([
  { intent: 'interact', pc: 'e', choice: 'x_button', note: 'hold', xbox: 'X', ps: 'square' },
  { intent: 'reload', pc: 'r', choice: 'x_button', note: 'tap', xbox: 'X', ps: 'square' },
  { intent: 'jump', pc: 'space', choice: 'a_button', xbox: 'A', ps: 'cross' },
  { intent: 'move_forward', pc: 'w', choice: 'left_stick_up', xbox: 'left stick up', ps: 'left stick up' },
  { intent: 'move_left', pc: 'a', choice: 'left_stick_left', xbox: 'left stick left', ps: 'left stick left' },
  { intent: 'move_back', pc: 's', choice: 'left_stick_down', xbox: 'left stick down', ps: 'left stick down' },
  { intent: 'move_right', pc: 'd', choice: 'left_stick_right', xbox: 'left stick right', ps: 'left stick right' },
  { intent: 'sprint', pc: 'shift', choice: 'ls_click', xbox: 'left stick click', ps: 'L3' },
  { intent: 'crouch', pc: 'c', choice: 'rs_click', xbox: 'right stick click', ps: 'R3' },
  { intent: 'menu_confirm', pc: 'enter', choice: 'a_button', xbox: 'A', ps: 'cross' },
  { intent: 'menu_back', pc: 'escape', choice: 'b_button', note: 'in menus', xbox: 'B', ps: 'circle' },
  { intent: 'game_menu', pc: 'escape', choice: 'menu', note: 'in game', xbox: 'menu', ps: 'options' },
  { intent: 'map', pc: 'm', choice: 'view', xbox: 'view', ps: 'touchpad press' },
].map(row => Object.freeze({ ...row, verified: false, review: 'BMON-1311' })));

// Reference XInput reports per choice (template for the 1311 map; not authority).
const STICK = 32767, NEG = -32768;
export const REFERENCE_PAD_STATES = Object.freeze({
  a_button: { buttons: ['a'] }, b_button: { buttons: ['b'] }, x_button: { buttons: ['x'] }, y_button: { buttons: ['y'] },
  dpad_up: { buttons: ['dpad_up'] }, dpad_down: { buttons: ['dpad_down'] }, dpad_left: { buttons: ['dpad_left'] }, dpad_right: { buttons: ['dpad_right'] },
  left_stick_up: { left_stick: [0, STICK] }, left_stick_down: { left_stick: [0, NEG] }, left_stick_left: { left_stick: [NEG, 0] }, left_stick_right: { left_stick: [STICK, 0] },
  right_stick_up: { right_stick: [0, STICK] }, right_stick_down: { right_stick: [0, NEG] }, right_stick_left: { right_stick: [NEG, 0] }, right_stick_right: { right_stick: [STICK, 0] },
  lb: { buttons: ['lb'] }, rb: { buttons: ['rb'] }, lt: { left_trigger: 255 }, rt: { right_trigger: 255 },
  ls_click: { buttons: ['ls'] }, rs_click: { buttons: ['rs'] }, menu: { buttons: ['start'] }, view: { buttons: ['back'] },
});

export function parseConsoleSource(source) {
  const match = typeof source === 'string' && /^console:([a-z_]{1,32})$/.exec(source);
  if (!match) return null;
  const route = match[1];
  return Object.hasOwn(CONSOLE_ROUTES, route) ? { platform: CONSOLE_ROUTES[route].platform, route } : { platform: null, route };
}

export function consoleCaptureTarget(source) {
  const parsed = parseConsoleSource(source);
  return parsed?.platform ? CONSOLE_ROUTES[parsed.route].capture_target : null;
}

export function listConsoleRoutes() {
  const latest = Math.max(...Object.keys(CONSOLE_ROUTE_CONTRACT.bridge_route_status).map(Number));
  return Object.entries(CONSOLE_ROUTES).map(([route, r]) => {
    const status = CONSOLE_ROUTE_CONTRACT.bridge_route_status[String(latest)][route];
    return { id: `console:${route}`, type: 'console_window', platform: r.platform, capture_target: r.capture_target, input: false,
      bridge_version: latest, capture: status?.capture || 'reserved', capture_only: status?.capture_only ?? null, control: 'off',
      status: `gated: ${status?.capture === 'supported' ? 'observe needs a reviewed BMON-1311 capture binding' : 'reserved by the bridge'}; console control is off` };
  });
}

// Every controller choice a scenario can emit: fixed choices plus every option of a
// judge-selected choice question.
export function scenarioControllerChoices(scenario) {
  const used = new Set();
  for (const state of Object.values(scenario?.states || {})) for (const rule of state.rules) {
    const a = rule.action;
    if (a?.type !== 'controller') continue;
    if (a.choice) used.add(a.choice);
    else for (const key of Object.keys(state.questions[a.from]?.criteria || {})) used.add(key);
  }
  return [...used];
}

function scenarioActionTypes(scenario) {
  return new Set(Object.values(scenario?.states || {}).flatMap(state => state.rules.map(rule => rule.action?.type).filter(Boolean)));
}

// pc runs keep their existing keyboard/mouse/gamepad vocabulary; controller choices are console-only.
export function assertPcScenario(scenario) {
  if (scenarioActionTypes(scenario).has('controller')) throw refusal('controller_choice_requires_console_platform');
}

// --- BMON-1311 contract: reviewed platform action map with route bindings --------------
// {
//   schema: 'uefn-console-action-map/2', platform: 'xbox'|'ps',
//   review: { status: 'reviewed', ticket: 'BMON-1311', reviewer, reviewed_at, receipt },
//   routes: { <route>: { capture: { status: 'verified'|..., receipt },
//                        control: { status: 'verified'|..., receipt } } },
//   choices: { <controller choice>: <Xbox 360 report state, same shape as the gamepad action> }
// }
export function assertReviewedActionMap(map, platform, needed) {
  const bad = reason => refusal(`console_action_map_unverified: ${reason}`);
  if (!plain(map)) throw bad('missing');
  if (map.schema !== CONSOLE_ACTION_MAP_SCHEMA) throw bad('schema');
  if (map.platform !== platform) throw bad('platform_mismatch');
  const review = map.review;
  if (!plain(review) || review.status !== 'reviewed' || review.ticket !== CONSOLE_ROUTE_CONTRACT.action_map.review_ticket
    || ['reviewer', 'reviewed_at', 'receipt'].some(k => !text(review[k]))
    || !Number.isFinite(Date.parse(review.reviewed_at))) throw bad('not_reviewed');
  if (!plain(map.routes)) throw bad('routes');
  for (const [route, binding] of Object.entries(map.routes)) {
    if (CONSOLE_ROUTES[route]?.platform !== platform) throw bad(`route_platform_mismatch:${route}`);
    if (!plain(binding) || !['capture', 'control'].every(k => plain(binding[k]) && text(binding[k].status))) throw bad(`route_binding:${route}`);
  }
  const choices = map.choices;
  if (!plain(choices)) throw bad('choices');
  for (const [choice, state] of Object.entries(choices)) {
    if (!isControllerChoice(choice)) throw bad(`unknown_choice:${choice}`);
    if (!validGamepadState(state)) throw bad(`invalid_state:${choice}`);
  }
  const missing = needed.filter(choice => !Object.hasOwn(choices, choice));
  if (missing.length) throw bad(`missing_choices:${missing.join(',').slice(0, 300)}`);
  return { platform, review: { ticket: review.ticket, reviewer: review.reviewer, reviewed_at: review.reviewed_at, receipt: review.receipt }, routes: structuredClone(map.routes), choices: structuredClone(choices) };
}

async function loadActionMap(env) {
  const path = env.UEFN_PLAYTEST_CONSOLE_ACTION_MAP;
  if (!path) return null;
  if (!/\.json$/i.test(path)) throw refusal('console_action_map_unverified: path_must_be_json');
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { throw refusal('console_action_map_unverified: unreadable'); }
}

const verifiedRecord = record => plain(record) && record.status === VERIFIED && text(record.receipt);

// POSITIVE per-route support from the bridge. Bridge v7 (#257) reports no route list in ping,
// so the contract pins what each bridge version supports per route (bridge_route_status). A
// version without a pinned table supports no console route; v6 generic window_input / gamepad
// health is never console evidence. `deps.consoleBridgeRouteStatus` replaces the pinned table
// for a future route-specific transport (fixture tests only; no tool argument reaches it).
// A bridge at or above a pinned version uses the newest pinned table not above it (v7 today); the
// positive proof stays per frame (assertConsoleFrame: capture_version, backend, capture_only,
// allow-listed image/package, empty owner chain, not cloaked, non-shared class, exact selector).
function pinnedRouteTable(version) {
  if (!Number.isInteger(version)) return undefined;
  const pinned = Object.keys(CONSOLE_ROUTE_CONTRACT.bridge_route_status).map(Number).filter(v => Number.isInteger(v) && v <= version);
  return pinned.length ? CONSOLE_ROUTE_CONTRACT.bridge_route_status[String(Math.max(...pinned))] : undefined;
}
function bridgeRouteStatus(health, route, deps) {
  const version = health?.version;
  const table = deps.consoleBridgeRouteStatus ?? pinnedRouteTable(version);
  if (!plain(table)) throw refusal(`console_capture_target_unverified: bridge_version_unsupported:${Number.isInteger(version) ? version : 'unknown'}`);
  const status = table[route];
  if (!plain(status) || status.capture === 'reserved') throw refusal(`console_capture_target_unverified: route_reserved:${route}`);
  if (status.capture !== 'supported' || typeof status.capture_only !== 'boolean') throw refusal(`console_capture_target_unverified: route_not_supported:${route}`);
  return status;
}

// All console gates, before any capture or hosted run record. Returns the run's console context.
// Order: client gates and scenario vocabulary; bridge route support (reserved routes refused;
// capture-only routes refuse control); then the reviewed 1311 binding and receipts.
export async function assertConsoleReady({ platform, source, scenario, mode }, deps = {}) {
  const env = deps.env || process.env;
  if (deps.editorBinding) throw refusal('console_not_on_editor_relay');
  if (env.UEFN_PLAYTEST_CONSOLE !== '1') throw refusal('console_playtest_disabled: set UEFN_PLAYTEST_CONSOLE=1 in client config once BMON-1311/1312 are proven');
  const parsed = parseConsoleSource(source);
  if (!parsed) throw refusal('console_source_required: pass source console:<route>');
  if (!parsed.platform) throw refusal('unknown_console_source');
  if (parsed.platform !== platform) throw refusal('console_source_platform_mismatch');
  for (const type of scenarioActionTypes(scenario)) {
    if (!['controller', 'wait'].includes(type)) throw refusal(`console_requires_controller_choices: ${type}`);
  }
  const control = mode === 'control';
  const status = bridgeRouteStatus(await deps.bridge({ cmd: 'ping' }), parsed.route, deps);
  if (control && (status.control !== 'supported' || status.capture_only)) {
    throw refusal(`console_control_transport_unverified: ${status.capture_only ? 'route_capture_only' : 'route_control_not_supported'}:${parsed.route}`);
  }
  const map = assertReviewedActionMap(deps.consoleActionMap ?? await loadActionMap(env), platform, scenarioControllerChoices(scenario));
  const binding = map.routes[parsed.route];
  if (!binding) throw refusal(`console_action_map_unverified: route_not_bound:${parsed.route}`);
  if (!verifiedRecord(binding.capture)) throw refusal('console_capture_target_unverified: no_verified_capture_receipt');
  let control_receipt = null;
  if (control) {
    if (!verifiedRecord(binding.control)) throw refusal('console_control_transport_unverified: no_verified_control_receipt');
    // Necessary, never sufficient: a controller must be attachable right now.
    const probe = await deps.bridge({ cmd: 'ping', probe_gamepad: true });
    if (probe?.gamepad?.available !== true) throw refusal(`console_control_transport_unverified: controller_unavailable:${probe?.gamepad?.reason || 'probe_not_supported'}`);
    control_receipt = binding.control.receipt;
  }
  const admitted = { platform, route: parsed.route, mode, target: CONSOLE_ROUTES[parsed.route].capture_target, source, map,
    capture_only: status.capture_only, capture_receipt: binding.capture.receipt, control_receipt };
  ADMITTED.add(admitted);
  return admitted;
}

// Per-frame capture identity (1312 window_screenshot projection): the frame must come from the
// route's capture target, an allow-listed image, an uncloaked unowned app window, carry the
// route's capture_only flag, and keep the run's HWND/PID/process start. A capture_only frame
// can never feed a control run.
export function assertConsoleFrame(frame, consoleRun, pinnedWindow) {
  const out = frame?.out, w = out?.window, route = CONSOLE_ROUTES[consoleRun.route];
  const bad = () => refusal('console_capture_identity_unverified');
  if (!out || out.capture_version !== IDENTITY.capture_version || out.target !== route.capture_target || out.backend !== IDENTITY.backend) throw bad();
  if (consoleRun.capture_only && out[IDENTITY.capture_only_field] !== true) throw bad();
  if (out[IDENTITY.capture_only_field] === true && consoleRun.mode === 'control') throw refusal('console_capture_only');
  if (!w || IDENTITY.selector_fields.some(k => w[k] === undefined || w[k] === null)) throw refusal('console_window_lost');
  if (!route.executables.includes(w.executable) || w.cloaked !== IDENTITY.cloaked || !Array.isArray(w.owner_chain) || w.owner_chain.length !== 0
    || !text(w.window_class) || IDENTITY.excluded_window_classes.includes(w.window_class.toLowerCase())
    || (route.package_family && String(w.package_family || '').toLowerCase() !== route.package_family)) throw bad();
  if (pinnedWindow && !isDeepStrictEqual(pinnedWindow, Object.fromEntries(IDENTITY.selector_fields.map(k => [k, w[k]])))) throw refusal('console_window_lost');
}

// Resolve a controller action to the reviewed report. A judge-selected choice is bound to the
// exact source question: the answer must cover exactly that question's declared options with
// probabilities in [0,1] summing to 1, have one unique top option equal to the answered choice,
// and reach CONTROLLER_CHOICE_MIN_P. Otherwise { review } and no input.
export function resolveControllerAction(action, answers, state, consoleRun) {
  let choice = action.choice, measured = {};
  if (action.from) {
    const declared = Object.keys(state?.questions?.[action.from]?.criteria || {});
    const answer = answers?.[action.from], probabilities = answer?.probabilities;
    if (!declared.length || answer?.type !== 'choice' || !plain(probabilities)) return { review: 'controller_choice_invalid: missing_choice_answer' };
    const keys = Object.keys(probabilities);
    if (keys.length !== declared.length || declared.some(k => !Object.hasOwn(probabilities, k))) return { review: 'controller_choice_invalid: options_do_not_match_question' };
    const values = declared.map(k => probabilities[k]);
    if (!values.every(unit)) return { review: 'controller_choice_invalid: probability_out_of_range' };
    if (Math.abs(values.reduce((a, b) => a + b, 0) - 1) > SUM_TOLERANCE) return { review: 'controller_choice_invalid: probabilities_do_not_sum_to_1' };
    const best = Math.max(...values), winners = declared.filter((k, i) => values[i] === best);
    if (winners.length !== 1) return { review: 'controller_choice_ambiguous' };
    if (!declared.includes(answer.choice) || answer.choice !== winners[0]) return { review: 'controller_choice_invalid: choice_not_top_declared_option' };
    if (best < CONTROLLER_CHOICE_MIN_P) return { review: 'controller_choice_uncertain' };
    choice = answer.choice;
    measured = { from: action.from, confidence_measure: CONTROLLER_CONFIDENCE_MEASURE, choice_probability: best };
  }
  const report = consoleRun.map.choices[choice];
  if (!report) throw refusal(`console_action_map_unverified: missing_choices:${choice}`);
  return {
    dispatch: { type: 'gamepad', state: structuredClone(report), ms: action.ms },
    controller: { choice, label: controllerLabel(consoleRun.platform, choice), platform: consoleRun.platform, route: consoleRun.route, ms: action.ms, ...measured },
  };
}

// Context sent to every judge (hosted or local) on console runs so it answers in controller terms.
export function consoleJudgeContext(consoleRun) {
  return { input_vocabulary: 'controller', platform: consoleRun.platform, route: consoleRun.route,
    controller_choices: Object.keys(consoleRun.map.choices).map(choice => ({ choice, label: controllerLabel(consoleRun.platform, choice) })) };
}

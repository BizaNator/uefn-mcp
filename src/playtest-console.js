// Console playtest support for the runner (BMON-1313, DRAFT).
//
// The runner side only. It consumes two contracts that are owned and built elsewhere:
//   - BMON-1312 (CU bridge): window-only capture plus input for a console streaming window
//     (Xbox app, Xbox Remote Play, PS Remote Play, Chiaki). Consumed here as the
//     CONSOLE WINDOW SOURCE contract: bridge ping `probe_console` and per-frame `out.console`.
//   - BMON-1311 (skills + controller-emulation config): a reviewed per-platform action map.
//     Consumed here as the CONSOLE ACTION MAP contract: a JSON document named by client
//     config UEFN_PLAYTEST_CONSOLE_ACTION_MAP.
// Both shapes are provisional and must be reconciled with the 1311/1312 drafts.
//
// Console runs are gated (refused) by default. A non-pc platform needs ALL of:
//   UEFN_PLAYTEST_CONSOLE=1 (client config), a console:<route> source for that platform,
//   a reviewed action map for that platform covering every controller choice the scenario
//   can emit, and a bridge that reports that exact route as a verified window-only source.
// The built-in tables below are UNVERIFIED reference data and never authorize a run.

import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { refusal } from './editor-instance-binding.js';
import { validGamepadState, CONTROLLER_CHOICES } from './playtest-rules.js';

export { CONTROLLER_CHOICES };

export const PLATFORMS = ['pc', 'xbox', 'ps'];
export const CONSOLE_ACTION_MAP_SCHEMA = 'uefn-console-action-map/1';
export const CONTROLLER_CHOICE_MIN_P = 0.6;

// Console window routes (BMON-1312 names them; these ids are the runner's proposal).
export const CONSOLE_ROUTES = {
  xbox: ['xbox_app', 'xbox_remote_play'],
  ps: ['ps_remote_play', 'chiaki'],
};

// Typed controller choices (CONTROLLER_CHOICES, defined with the scenario rules) are the only
// input vocabulary for console runs. Every choice is dispatched with a bounded duration (ms 1-2000).
const CHOICES = new Set(CONTROLLER_CHOICES);
export const isControllerChoice = choice => CHOICES.has(choice);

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
  const platform = Object.keys(CONSOLE_ROUTES).find(p => CONSOLE_ROUTES[p].includes(route));
  return platform ? { platform, route } : { platform: null, route };
}

export function listConsoleRoutes() {
  return Object.entries(CONSOLE_ROUTES).flatMap(([platform, routes]) => routes.map(route => ({
    id: `console:${route}`, type: 'console_window', platform, input: false, status: 'gated_pending_BMON-1312_and_BMON-1311',
  })));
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

// --- BMON-1311 contract: reviewed platform action map -----------------------------------
// {
//   schema: 'uefn-console-action-map/1', platform: 'xbox'|'ps',
//   review: { status: 'reviewed', ticket: 'BMON-1311', reviewer, reviewed_at, receipt },
//   choices: { <controller choice>: <Xbox 360 report state, same shape as the gamepad action> }
// }
export function assertReviewedActionMap(map, platform, needed) {
  const bad = reason => refusal(`console_action_map_unverified: ${reason}`);
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw bad('missing');
  if (map.schema !== CONSOLE_ACTION_MAP_SCHEMA) throw bad('schema');
  if (map.platform !== platform) throw bad('platform_mismatch');
  const review = map.review;
  if (!review || review.status !== 'reviewed' || review.ticket !== 'BMON-1311'
    || ['reviewer', 'reviewed_at', 'receipt'].some(k => typeof review[k] !== 'string' || !review[k])
    || !Number.isFinite(Date.parse(review.reviewed_at))) throw bad('not_reviewed');
  const choices = map.choices;
  if (!choices || typeof choices !== 'object' || Array.isArray(choices)) throw bad('choices');
  for (const [choice, state] of Object.entries(choices)) {
    if (!isControllerChoice(choice)) throw bad(`unknown_choice:${choice}`);
    if (!validGamepadState(state)) throw bad(`invalid_state:${choice}`);
  }
  const missing = needed.filter(choice => !Object.hasOwn(choices, choice));
  if (missing.length) throw bad(`missing_choices:${missing.join(',').slice(0, 300)}`);
  return { platform, review: { ticket: review.ticket, reviewer: review.reviewer, reviewed_at: review.reviewed_at, receipt: review.receipt }, choices: structuredClone(choices) };
}

async function loadActionMap(env) {
  const path = env.UEFN_PLAYTEST_CONSOLE_ACTION_MAP;
  if (!path) return null;
  if (!/\.json$/i.test(path)) throw refusal('console_action_map_unverified: path_must_be_json');
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { throw refusal('console_action_map_unverified: unreadable'); }
}

// --- BMON-1312 contract: verified console window source ---------------------------------
// Request: { cmd: 'ping', probe_console: { platform, route }, probe_gamepad?: true }
// Reply:   { capabilities: { console_window_capture: true, console_window_input?: true, window_input },
//            console: { platform, route, window_only: true, verified: true, receipt },
//            gamepad?: { available } }
// Frames:  out.console = { platform, route, window_only: true, verified: true } on every capture,
//          plus the usual out.window {hwnd,pid,process_started}, out.shot and out.captured_at.
// Input:   the existing { cmd: 'window_input', shot, window, action: {type:'gamepad',state,ms},
//          max_age_ms } request with an added console: { platform, route }.
function assertConsoleHealth(health, { platform, route }, control) {
  const bad = reason => refusal(`console_window_source_unverified: ${reason}`);
  const c = health?.console;
  if (!health?.capabilities?.console_window_capture) throw bad('bridge_lacks_console_window_capture');
  if (!c || c.platform !== platform || c.route !== route) throw bad('route_not_reported');
  if (c.window_only !== true) throw bad('not_window_only');
  if (c.verified !== true || typeof c.receipt !== 'string' || !c.receipt) throw bad('route_not_verified');
  if (control) {
    if (!health.capabilities.window_input || !health.capabilities.console_window_input) throw bad('bridge_lacks_console_window_input');
    if (health.gamepad?.available !== true) throw bad(`controller_transport_unavailable:${health.gamepad?.reason || 'probe_not_supported'}`);
  }
  return c.receipt;
}

// All console gates, before any capture or hosted run record. Returns the run's console context.
export async function assertConsoleReady({ platform, source, scenario, mode }, deps = {}) {
  const env = deps.env || process.env;
  if (deps.editorBinding) throw refusal('console_not_on_editor_relay');
  if (env.UEFN_PLAYTEST_CONSOLE !== '1') throw refusal('console_playtest_disabled: set UEFN_PLAYTEST_CONSOLE=1 in client config once BMON-1311/1312 are proven');
  if (source === undefined) throw refusal('console_source_required: pass source console:<route>');
  const parsed = parseConsoleSource(source);
  if (!parsed) throw refusal('console_source_required: pass source console:<route>');
  if (!parsed.platform) throw refusal('unknown_console_source');
  if (parsed.platform !== platform) throw refusal('console_source_platform_mismatch');
  for (const type of scenarioActionTypes(scenario)) {
    if (!['controller', 'wait'].includes(type)) throw refusal(`console_requires_controller_choices: ${type}`);
  }
  const map = assertReviewedActionMap(deps.consoleActionMap ?? await loadActionMap(env), platform, scenarioControllerChoices(scenario));
  const control = mode === 'control';
  const health = await (deps.bridge)({ cmd: 'ping', probe_console: { platform, route: parsed.route }, ...(control ? { probe_gamepad: true } : {}) });
  const receipt = assertConsoleHealth(health, parsed, control);
  return { platform, route: parsed.route, source, map, source_receipt: receipt };
}

// Per-frame console identity: the frame must come from the verified route and the same window.
export function assertConsoleFrame(frame, consoleRun, pinnedWindow) {
  const c = frame?.out?.console;
  if (!c || c.platform !== consoleRun.platform || c.route !== consoleRun.route || c.window_only !== true || c.verified !== true) {
    throw refusal('console_window_source_unverified: frame_not_from_verified_route');
  }
  const w = frame.out.window;
  if (!w || ['hwnd', 'pid', 'process_started'].some(k => w[k] === undefined || w[k] === null)) throw refusal('console_window_lost');
  if (pinnedWindow && !isDeepStrictEqual(pinnedWindow, { hwnd: w.hwnd, pid: w.pid, process_started: w.process_started })) throw refusal('console_window_lost');
}

// Resolve a controller action to the reviewed report. Returns null when a judge-selected
// choice is not confident enough (the runner sends the run to review, no input).
export function resolveControllerAction(action, answers, consoleRun) {
  let choice = action.choice, p = null;
  if (action.from) {
    const answer = answers?.[action.from];
    if (answer?.type !== 'choice' || !isControllerChoice(answer.choice)) return null;
    p = answer.probabilities?.[answer.choice] ?? answer.confidence;
    if (!Number.isFinite(p) || p < CONTROLLER_CHOICE_MIN_P) return null;
    choice = answer.choice;
  }
  const state = consoleRun.map.choices[choice];
  if (!state) throw refusal(`console_action_map_unverified: missing_choices:${choice}`);
  return {
    dispatch: { type: 'gamepad', state: structuredClone(state), ms: action.ms },
    controller: { choice, label: controllerLabel(consoleRun.platform, choice), platform: consoleRun.platform, ms: action.ms, ...(p !== null ? { p, from: action.from } : {}) },
  };
}

// Context sent to every judge (hosted or local) on console runs so it answers in controller terms.
export function consoleJudgeContext(consoleRun) {
  return { input_vocabulary: 'controller', platform: consoleRun.platform, route: consoleRun.route,
    controller_choices: Object.keys(consoleRun.map.choices).map(choice => ({ choice, label: controllerLabel(consoleRun.platform, choice) })) };
}

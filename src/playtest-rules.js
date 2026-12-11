import { readFileSync } from 'node:fs';
// Jev supplies observations. This finite rule table decides the one next action.
export const PLAYTEST_OUTCOMES = ['PASS', 'FAIL', 'OBSERVED', 'NOT_WITNESSED', 'CONTROLLER_REVIEW', 'ERROR', 'STOPPED'];
// The bridge's full playtest key set (client/uefn_cu_bridge.py _PLAYTEST_KEYS): letters, digits
// and named keys. Chords and Ctrl/Alt/Win stay impossible.
export const PLAYTEST_KEYS = new Set([...'abcdefghijklmnopqrstuvwxyz0123456789', 'tab', 'escape', 'esc', 'enter', 'space', 'up', 'down', 'left', 'right', 'shift', 'backspace']);
const KEYS = PLAYTEST_KEYS;
// Key holds (hold/ptt/voice) have no policy cap (owner rule): the type bound is the run's own
// max_seconds ceiling (1800 s); the run deadline and stop end a hold. Bridges advertise what they
// accept in capabilities.hold_max_ms; older bridges accept 2000.
export const HOLD_MS_TYPE_BOUND = 1_800_000;
const ACTION_FIELDS = {
  click: ['type', 'box', 'presence'], mouse_hold: ['type', 'box', 'presence', 'button', 'ms'],
  key: ['type', 'key'], hold: ['type', 'key', 'ms'], ptt: ['type', 'key', 'ms'],
  gamepad: ['type', 'state', 'ms'], text: ['type', 'text'], wait: ['type', 'ms'], close_client: ['type'],
  // Console runs only (BMON-1313): one typed controller choice, fixed (`choice`) or selected by
  // the judge from a `choice` question (`from`), always with a bounded duration.
  controller: ['type', 'choice', 'ms'],
  // `stop` ends the run before any input (outcome STOPPED); used by the opt-in control benchmark.
  stop: ['type'],
  voice: ['type', 'source', 'device'],
};
// Shared with BMON-1311/1312 through src/data/console-route-contract.json.
export const CONSOLE_ROUTE_CONTRACT = JSON.parse(readFileSync(new URL('./data/console-route-contract.json', import.meta.url), 'utf8'));
export const CONTROLLER_CHOICES = Object.freeze([...CONSOLE_ROUTE_CONTRACT.controller_choices]);
const CONTROLLER_SET = new Set(CONTROLLER_CHOICES);
// Optional fields per action (defaults applied by the runner).
const OPTIONAL_FIELDS = { voice: ['key', 'gain_db', 'lead_ms', 'tail_ms'] };
const PAD_BUTTONS = new Set(['a', 'b', 'x', 'y', 'start', 'back', 'lb', 'rb', 'ls', 'rs',
  'dpad_up', 'dpad_down', 'dpad_left', 'dpad_right']);
const plain = (x) => x && typeof x === 'object' && !Array.isArray(x);
const probability = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
const bounded = (x, min, max) => Number.isInteger(x) && x >= min && x <= max;
export const usesPoint = type => type === 'click' || type === 'mouse_hold';

function validButtons(buttons) {
  if (!Array.isArray(buttons) || buttons.length > PAD_BUTTONS.size) return false;
  const set = new Set(buttons);
  return set.size === buttons.length && [...set].every(button => PAD_BUTTONS.has(button))
    && !(set.has('dpad_up') && set.has('dpad_down')) && !(set.has('dpad_left') && set.has('dpad_right'));
}

export function validGamepadState(state) {
  if (!plain(state) || !Object.keys(state).length) return false;
  return Object.entries(state).every(([field, value]) => {
    if (field === 'buttons') return validButtons(value);
    if (field === 'left_stick' || field === 'right_stick') {
      return Array.isArray(value) && value.length === 2 && bounded(value[0], -32768, 32767) && bounded(value[1], -32768, 32767);
    }
    return ['left_trigger', 'right_trigger'].includes(field) && bounded(value, 0, 255);
  });
}

export function validateScenario(input) {
  if (!plain(input) || JSON.stringify(input).length > 128_000) throw new Error('invalid_scenario');
  const s = structuredClone(input);
  if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > 120 || !plain(s.states) || Object.keys(s.states).length > 32) throw new Error('invalid_scenario');
  if (!Object.hasOwn(s.states, s.initial)) throw new Error('invalid_initial_state');
  for (const [name, state] of Object.entries(s.states)) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || !plain(state) || !plain(state.questions) || Object.keys(state.questions).length > 64 || !Array.isArray(state.rules) || !state.rules.length || state.rules.length > 32) throw new Error('invalid_state');
    for (const q of Object.values(state.questions)) if (!plain(q) || !['noul', 'choice', 'score', 'box'].includes(q.type)) throw new Error('invalid_question');
    for (const rule of state.rules) {
      if (!plain(rule) || (!rule.action && !rule.outcome && !rule.next)) throw new Error('invalid_rule');
      if (rule.next !== undefined && !Object.hasOwn(s.states, rule.next)) throw new Error('invalid_next_state');
      if (rule.outcome && !PLAYTEST_OUTCOMES.includes(rule.outcome)) throw new Error('invalid_outcome');
      if (rule.outcome === 'PASS' && !rule.witness) throw new Error('PASS_requires_deterministic_witness');
      if (rule.witness && (!plain(rule.witness) || rule.witness.kind !== 'log_contains' || typeof rule.witness.path !== 'string' || typeof rule.witness.text !== 'string' || !rule.witness.text.length || rule.witness.text.length > 1000)) throw new Error('invalid_witness');
      validateCondition(rule.when, state.questions);
      if (rule.action) {
        const a = rule.action;
        if (!plain(a) || typeof a.type !== 'string' || !Object.hasOwn(ACTION_FIELDS, a.type)) throw new Error('unsupported_action');
        const fields = a.type === 'controller' && Object.hasOwn(a, 'from') ? ['type', 'from', 'ms'] : ACTION_FIELDS[a.type], optional = OPTIONAL_FIELDS[a.type] || [];
        if (fields.some(key => !Object.hasOwn(a, key)) || Object.keys(a).some(key => !fields.includes(key) && !optional.includes(key))) throw new Error('invalid_action_fields');
        if ((['key', 'hold', 'ptt'].includes(a.type) || (a.type === 'voice' && a.key !== undefined)) && !KEYS.has(a.key)) throw new Error('invalid_action_key');
        if (['hold', 'ptt'].includes(a.type) && !bounded(a.ms, 1, HOLD_MS_TYPE_BOUND)) throw new Error('invalid_action_duration');
        if (['mouse_hold', 'gamepad', 'controller'].includes(a.type) && !bounded(a.ms, 1, 2000)) throw new Error('invalid_action_duration');
        if (a.type === 'controller' && Object.hasOwn(a, 'choice') && !CONTROLLER_SET.has(a.choice)) throw new Error('invalid_controller_choice');
        if (a.type === 'controller' && Object.hasOwn(a, 'from')) {
          const q = state.questions[a.from];
          const keys = q?.type === 'choice' && plain(q.criteria) ? Object.keys(q.criteria) : [];
          if (!keys.length || keys.length > CONTROLLER_CHOICES.length || keys.some(k => !CONTROLLER_SET.has(k))) throw new Error('controller_from_requires_choice_question_of_controller_choices');
        }
        if (a.type === 'voice') {
          if (typeof a.source !== 'string' || !a.source.length || a.source.length > 4096) throw new Error('invalid_voice_source');
          if (typeof a.device !== 'string' || !a.device.trim() || a.device.length > 200) throw new Error('invalid_voice_device');
          if (a.gain_db !== undefined && !(typeof a.gain_db === 'number' && Number.isFinite(a.gain_db) && a.gain_db >= -12 && a.gain_db <= 6)) throw new Error('invalid_voice_gain');
          for (const key of ['lead_ms', 'tail_ms']) if (a[key] !== undefined && !bounded(a[key], 0, HOLD_MS_TYPE_BOUND)) throw new Error('invalid_voice_timing');
        }
        if (a.type === 'wait' && !bounded(a.ms, 0, 2000)) throw new Error('invalid_action_duration');
        if (a.type === 'text' && (typeof a.text !== 'string' || !a.text.length || a.text.length > 128 || /[\p{C}\p{Zl}\p{Zp}]/u.test(a.text))) throw new Error('invalid_action_text');
        if (usesPoint(a.type) && (typeof a.box !== 'string' || typeof a.presence !== 'string' || state.questions[a.box]?.type !== 'box' || state.questions[a.presence]?.type !== 'noul')) throw new Error(`${a.type}_requires_box_and_presence`);
        if (a.type === 'mouse_hold' && !['left', 'right', 'middle'].includes(a.button)) throw new Error('invalid_mouse_hold_button');
        if (a.type === 'gamepad' && !validGamepadState(a.state)) throw new Error('invalid_gamepad_state');
      }
    }
  }
  return s;
}

function validateCondition(c, questions, depth = 0) {
  if (c === undefined) return;
  if (!plain(c) || depth > 3) throw new Error('invalid_condition');
  if (c.all || c.any) {
    const list = c.all || c.any;
    if (!Array.isArray(list) || !list.length || list.length > 8 || (c.all && c.any)) throw new Error('invalid_condition');
    list.forEach(x => validateCondition(x, questions, depth + 1));
    return;
  }
  if (!Object.hasOwn(questions, c.question) || !['gte', 'lte', 'choice'].some(k => Object.hasOwn(c, k))) throw new Error('invalid_condition_question');
  for (const key of ['gte', 'lte']) if (Object.hasOwn(c, key) && !probability(c[key])) throw new Error('invalid_condition_threshold');
  if (c.choice !== undefined && typeof c.choice !== 'string') throw new Error('invalid_condition_choice');
}

export function matchesCondition(c, answers) {
  if (!c) return true;
  if (c.all) return c.all.every(x => matchesCondition(x, answers));
  if (c.any) return c.any.some(x => matchesCondition(x, answers));
  const a = answers?.[c.question];
  if (!a) return false;
  if (c.choice !== undefined && (a.type !== 'choice' || a.choice !== c.choice)) return false;
  const value = a.type === 'noul' ? a.noul : a.type === 'choice' ? a.probabilities?.[c.choice ?? a.choice] : a.type === 'score' ? a.score : undefined;
  if (c.gte !== undefined && !(Number.isFinite(value) && value >= c.gte)) return false;
  if (c.lte !== undefined && !(Number.isFinite(value) && value <= c.lte)) return false;
  return true;
}

export function decideStep(state, answers) {
  const rule = state.rules.find(r => matchesCondition(r.when, answers));
  return rule ? { kind: rule.outcome ? 'terminal' : 'action', rule } : { kind: 'review', reason: 'no_rule_matched' };
}

export function guardedBox(answer, presence, threshold = 0.7) {
  if (!probability(threshold) || presence?.type !== 'noul' || !probability(presence.noul) || presence.noul < threshold) throw new Error('target_presence_uncertain');
  const b = answer?.box;
  if (answer?.type !== 'box' || !b || !['left', 'right', 'top', 'bottom'].every(k => probability(b[k])) || b.left >= b.right || b.top >= b.bottom) throw new Error('invalid_target_box');
  return { x: Number(((b.left + b.right) / 2).toFixed(8)), y: Number(((b.top + b.bottom) / 2).toFixed(8)) };
}

// Opt-in local control benchmark: the finite movement list a local decision may select.
const BENCHMARK_KEYS = new Set(['w', 'a', 's', 'd', 'space']);
export function assertBenchmarkActions(scenario) {
  for (const state of Object.values(scenario.states)) for (const rule of state.rules) {
    const a = rule.action; if (!a) continue;
    const ok = a.type === 'stop' || a.type === 'wait' || ((a.type === 'hold' || a.type === 'key') && BENCHMARK_KEYS.has(a.key));
    if (!ok) throw new Error(`benchmark_action_not_allowed:${a.type}${a.key ? ':' + a.key : ''}`);
  }
  return scenario;
}

export function playtestLimits(input = {}) {
  const limits = { max_seconds: 60, max_steps: 100, no_progress_steps: 10, settle_ms: 120, ...input };
  for (const [key, min, max] of [['max_seconds', 1, 1800], ['max_steps', 1, 1000], ['no_progress_steps', 1, 100], ['settle_ms', 0, 2000]]) if (!bounded(limits[key], min, max)) throw new Error(`invalid_limit_${key}`);
  return limits;
}

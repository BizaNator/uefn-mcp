// Jev supplies observations. This finite rule table decides the one next action.
export const PLAYTEST_OUTCOMES = ['PASS', 'FAIL', 'OBSERVED', 'NOT_WITNESSED', 'CONTROLLER_REVIEW', 'ERROR', 'STOPPED'];
const ACTIONS = new Set(['click', 'key', 'hold', 'text', 'wait', 'close_client']);
const KEYS = new Set(['w', 'a', 's', 'd', 'e', 'f', 'r', 'q', 'x', 'c', 'v', 'b', 'm', 'i', 'tab', 'escape', 'enter', 'space', 'up', 'down', 'left', 'right', 'shift', ...'0123456789']);
const ACTION_FIELDS = { click: ['type', 'box', 'presence'], key: ['type', 'key'], hold: ['type', 'key', 'ms'], text: ['type', 'text'], wait: ['type', 'ms'], close_client: ['type'] };
const plain = (x) => x && typeof x === 'object' && !Array.isArray(x);
const probability = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
const bounded = (x, min, max) => Number.isInteger(x) && x >= min && x <= max;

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
        if (!plain(a) || !ACTIONS.has(a.type)) throw new Error('unsupported_action');
        const fields = ACTION_FIELDS[a.type];
        if (Object.keys(a).length !== fields.length || Object.keys(a).some(key => !fields.includes(key))) throw new Error('invalid_action_fields');
        if (['key', 'hold'].includes(a.type) && !KEYS.has(a.key)) throw new Error('invalid_action_key');
        if (a.type === 'hold' && !bounded(a.ms, 1, 2000)) throw new Error('invalid_action_duration');
        if (a.type === 'wait' && !bounded(a.ms, 0, 2000)) throw new Error('invalid_action_duration');
        if (a.type === 'text' && (typeof a.text !== 'string' || !a.text.length || a.text.length > 128 || /[\p{C}\p{Zl}\p{Zp}]/u.test(a.text))) throw new Error('invalid_action_text');
        if (a.type === 'click' && (state.questions[a.box]?.type !== 'box' || state.questions[a.presence]?.type !== 'noul')) throw new Error('click_requires_box_and_presence');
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

export function playtestLimits(input = {}) {
  const limits = { max_seconds: 60, max_steps: 100, no_progress_steps: 10, settle_ms: 120, ...input };
  for (const [key, min, max] of [['max_seconds', 1, 1800], ['max_steps', 1, 1000], ['no_progress_steps', 1, 100], ['settle_ms', 0, 2000]]) if (!bounded(limits[key], min, max)) throw new Error(`invalid_limit_${key}`);
  return limits;
}

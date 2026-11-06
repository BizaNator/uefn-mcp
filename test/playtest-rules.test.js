import test from 'node:test';
import assert from 'node:assert/strict';
import { validateScenario, decideStep, guardedBox } from '../src/playtest-rules.js';

const scenario = { name: 'Interact', initial: 'seek', states: {
  seek: { questions: { visible: { type: 'noul', instructions: 'Is the button visible?' }, button: { type: 'box', instructions: 'Find the button in frame.', image: 'frame' } }, rules: [
    { when: { question: 'visible', gte: 0.8 }, action: { type: 'click', box: 'button', presence: 'visible' }, next: 'verify' },
  ] }, verify: { questions: { done: { type: 'noul', instructions: 'Is the completion message visible?' } }, rules: [{ when: { question: 'done', gte: 0.8 }, outcome: 'OBSERVED' }] },
} };

test('unknown evidence never authorizes a click or a successful terminal', () => {
  const s = validateScenario(scenario);
  assert.equal(decideStep(s.states.seek, { visible: { type: 'noul', noul: 0.6 } }).kind, 'review');
  assert.throws(() => validateScenario({ ...scenario, states: { seek: { questions: {}, rules: [{ outcome: 'PASS' }] } } }), /witness/);
});
test('valid target uses companion presence and normalized nonempty bounds', () => {
  assert.deepEqual(guardedBox({ type: 'box', box: { left: 0.2, right: 0.4, top: 0.1, bottom: 0.3 } }, { type: 'noul', noul: 0.9 }), { x: 0.3, y: 0.2 });
  assert.throws(() => guardedBox({ type: 'box', confidence: 1, box: { left: 0, right: 1, top: 0, bottom: 1 } }, { type: 'noul', noul: 0.2 }), /presence/);
  assert.throws(() => guardedBox({ type: 'box', box: { left: -0.2, right: 0.5, top: 0, bottom: 1 } }, { type: 'noul', noul: 1 }), /box/);
});
test('rules select one action and reject unknown transitions or executable code', () => {
  const s = validateScenario(scenario);
  assert.equal(decideStep(s.states.seek, { visible: { type: 'noul', noul: 0.9 } }).rule.next, 'verify');
  assert.throws(() => validateScenario({ ...scenario, initial: 'missing' }), /initial/);
  assert.throws(() => validateScenario({ name: 'bad', initial: 'x', states: { x: { questions: {}, rules: [{ action: { type: 'shell', command: 'anything' } }] } } }), /action/);
});

test('scenario actions refuse fields and keys the scoped bridge cannot execute', () => {
  const withAction = action => ({ name: 'Bounded action', initial: 'x', states: { x: { questions: {}, rules: [{ action }] } } });
  assert.throws(() => validateScenario(withAction({ type: 'key', key: 'ctrl' })), /key/);
  assert.throws(() => validateScenario(withAction({ type: 'close_client', target: 'fortnite' })), /fields/);
  assert.throws(() => validateScenario(withAction({ type: 'key', key: 'w', modifiers: ['alt'] })), /fields/);
  assert.throws(() => validateScenario(withAction({ type: 'text', text: '' })), /text/);
  assert.throws(() => validateScenario(withAction({ type: 'text', text: '\u007f' })), /text/);
  assert.doesNotThrow(() => validateScenario(withAction({ type: 'close_client' })));
  assert.doesNotThrow(() => validateScenario(withAction({ type: 'hold', key: 'w', ms: 250 })));
});

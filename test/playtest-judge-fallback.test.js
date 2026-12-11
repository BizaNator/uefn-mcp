// Hosted-to-local judge fallback (owner-approved, braincrew a5c5d0a0): hosted Jev stays the default;
// two consecutive slow hosted judgments switch the run to the configured local judge.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { runPlaytest, playtestStatus } from '../src/playtest-runner.js';
import { runWithCaller } from '../src/request-context.js';
import { withProjectScope } from './fixtures/hosted-scope.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
let directory, previous;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'judge-fallback-')); previous = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previous === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previous; await rm(directory, { recursive: true, force: true }); });

const geo = (img, pid = 99) => ({ image: img, png: img, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at: new Date().toISOString(), width: 280, height: 280, roi: [0, 0, 280, 280], origin: [0, 0], scale: 1, sha256: createHash('sha256').update(img).digest('hex'), shot: `shot-${randomUUID()}`, window: { hwnd: '42', pid, process_started: 'fixture-start', rect: [0, 0, 280, 280] } } });
// Walk until `done`: each step either finishes (done) or holds w and re-enters the same state.
const WALK = { name: 'Walk', initial: 'go', states: {
  go: { questions: { lane: { type: 'noul', instructions: 'Is the lane ahead in @image:frame?' }, done: { type: 'noul', instructions: 'Is the goal reached in @image:frame?' } },
    rules: [{ when: { question: 'done', gte: 0.8 }, outcome: 'OBSERVED' }, { when: { question: 'lane', gte: 0.8 }, action: { type: 'hold', key: 'w', ms: 50 }, next: 'go' }] },
} };
const ARGS = { project_id: 'p', mode: 'control', scenario: WALK, limits: { max_steps: 8, max_seconds: 30, settle_ms: 0, no_progress_steps: 20 }, report: false };
const FALLBACK = { UEFN_PLAYTEST_JUDGE_FALLBACK: 'local', UEFN_PLAYTEST_JUDGE_FALLBACK_SLOW_MS: '500' };
const answers = (questions, done) => Object.fromEntries(Object.keys(questions).map(id => [id, { type: 'noul', noul: id.startsWith('runner_') ? 0.01 : id === 'done' ? (done ? 0.99 : 0.01) : 0.99 }]));

// hosted(n) / local(n): {ms, done} for the n-th (1-based) judgment of that judge.
function harness({ env = FALLBACK, hosted: hostedPlan = () => ({}), local: localPlan = () => ({}), capture = null } = {}) {
  const calls = [], inputs = [], shots = [], hostedReviews = [], localReviews = []; let revision = 0;
  const id = `fixture-${randomUUID()}`;
  const sleep = ms => (ms ? new Promise(r => setTimeout(r, ms)) : null);
  const hosted = { call: async (name, args) => {
    calls.push({ name, args });
    if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
    if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
    if (name === 'playtest_run_update') return { run: { revision: ++revision } };
    if (name === 'visual_review') {
      const p = hostedPlan(hostedReviews.push(args)); await sleep(p.ms);
      return { status: 'completed', model: 'jev', observations: [], answers: answers(args.questions, p.done) };
    }
    return { status: 'ok' };
  }, upload: async () => ({ revision: ++revision, evidence: { id: 'e1' } }) };
  const deps = { env, hosted: withProjectScope(hosted), evidence: { resolve: () => null },
    capture: async () => { const f = capture ? capture(shots.length) : geo(png); shots.push(f.out.shot); return f; },
    bridge: async req => { if (req.cmd === 'ping') return { capabilities: { window_input: true } }; inputs.push(req); return { ok: true, window: req.window }; },
    localJudge: { model: 'decider-4b-v2.1', assertLocalModel: async () => {}, review: async payload => {
      const p = localPlan(localReviews.push(payload)); await sleep(p.ms);
      return { status: 'reviewed', model: 'local:decider-4b-v2.1', served_backend: 'direct:decider-4b-v2.1', calibrated: false, advisory: true, checks_run: Object.keys(payload.questions), checks_unsupported: [], invalid: [], answers: answers(payload.questions, p.done) };
    } } };
  return { calls, inputs, shots, hostedReviews, localReviews, deps, creates: () => calls.filter(c => c.name === 'playtest_run_create').length, meta: () => calls.find(c => c.name === 'playtest_run_create').args.metadata };
}
async function done(run_id) {
  for (let i = 0; i < 800; i++) { const s = await playtestStatus({ run_id }); if (s.state !== 'running') return s; await new Promise(r => setTimeout(r, 25)); }
  throw new Error('run did not finish');
}
const judges = d => d.step_timings.filter(t => t.judge).map(t => t.judge);

test('fallback: two consecutive slow hosted judgments switch to local; the slow judgment is still used; later steps decided locally', async () => {
  const h = harness({ hosted: n => ({ ms: n <= 2 ? 600 : 0 }), local: n => ({ done: n >= 2 }) });
  const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
  assert.equal(d.outcome, 'OBSERVED', d.reason);
  assert.equal(h.hostedReviews.length, 2); assert.equal(h.localReviews.length, 2);
  assert.deepEqual(judges(d), ['hosted', 'hosted', 'local', 'local']);
  assert.equal(h.inputs.length, 3, 'both slow hosted steps pressed, then one local press');
  assert.equal(d.judge, 'local');
  assert.equal(d.judge_switches.length, 1);
  const sw = d.judge_switches[0];
  assert.equal(sw.status, 'switched'); assert.equal(sw.from, 'hosted'); assert.equal(sw.to, 'local'); assert.equal(sw.reason, 'slow_x2'); assert.equal(sw.at_step, 3);
  assert.equal(sw.model, 'qwen3.8-27b'); assert.equal(typeof sw.url, 'string');
  assert.equal(sw.latencies_ms.length, 2); assert.equal(sw.latencies_ms.every(ms => ms > 500), true);
  assert.equal(d.step_timings.some(t => t.judge_switch?.status === 'switched'), true);
  assert.deepEqual(h.meta().judge_fallback, { enabled: true, to: 'local', slow_ms: 500 });
  const local = d.step_timings.filter(t => t.judge === 'local'); assert.equal(local.every(t => t.model === 'local:decider-4b-v2.1'), true);
  const finished = h.calls.filter(c => c.name === 'playtest_run_update').at(-1).args.event;
  assert.equal(finished.judge_switches.length, 1);
});

test('fallback: one slow then one fast does not switch (counter resets)', async () => {
  const h = harness({ hosted: n => ({ ms: n % 2 === 1 ? 600 : 0, done: n >= 4 }) });
  const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
  assert.equal(d.outcome, 'OBSERVED', d.reason);
  assert.equal(h.localReviews.length, 0); assert.deepEqual(d.judge_switches, []);
  assert.deepEqual(judges(d), ['hosted', 'hosted', 'hosted', 'hosted']);
});

test('fallback: local judge refused at switch time (unpinned, real client) is recorded; hosted continues', async () => {
  const h = harness({ hosted: n => ({ ms: n <= 2 ? 600 : 0, done: n >= 4 }) });
  delete h.deps.localJudge;   // real LocalVisualJudge: no UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL -> refused
  const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
  assert.equal(d.outcome, 'OBSERVED', d.reason); assert.equal(h.hostedReviews.length, 4);
  assert.equal(d.judge, 'hosted');
  assert.equal(d.judge_switches.length, 1); assert.equal(d.judge_switches[0].status, 'refused'); assert.match(d.judge_switches[0].error, /local_judge_route_not_pinned:not_pinned/);
  assert.deepEqual(judges(d), ['hosted', 'hosted', 'hosted', 'hosted']);
});

test('fallback unset: slow hosted judgments never switch and nothing new is recorded', async () => {
  const h = harness({ env: {}, hosted: n => ({ ms: 600, done: n >= 3 }) });
  const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
  assert.equal(d.outcome, 'OBSERVED', d.reason); assert.equal(h.localReviews.length, 0); assert.equal(h.hostedReviews.length, 3);
  assert.equal('judge_switches' in d, false); assert.equal('step_timings' in d, false); assert.equal('judge_fallback' in h.meta(), false);
});

test('fallback: invalid threshold or mode is refused before run create', async () => {
  for (const extra of [{ UEFN_PLAYTEST_JUDGE_FALLBACK_SLOW_MS: '499' }, { UEFN_PLAYTEST_JUDGE_FALLBACK_SLOW_MS: '60001' }, { UEFN_PLAYTEST_JUDGE_FALLBACK_SLOW_MS: 'abc' }, { UEFN_PLAYTEST_JUDGE_FALLBACK_SLOW_MS: '1.5' }, { UEFN_PLAYTEST_JUDGE_FALLBACK: 'remote' }]) {
    const h = harness({ env: { ...FALLBACK, ...extra } });
    await assert.rejects(runPlaytest(ARGS, h.deps), /invalid_UEFN_PLAYTEST_JUDGE_FALLBACK/, JSON.stringify(extra));
    assert.equal(h.creates(), 0); assert.equal(h.shots.length, 0);
  }
});

test('fallback: a LAN (authenticated) caller is armed and switches (owner ruling)', async () => {
  const h = harness({ hosted: n => ({ ms: n <= 2 ? 600 : 0 }), local: n => ({ done: n >= 2 }) });
  const caller = { uid: 'lan-member', token: 'inert' };
  const st = await runWithCaller(caller, () => runPlaytest(ARGS, h.deps));
  const d = await runWithCaller(caller, () => done(st.run_id));
  assert.equal(d.outcome, 'OBSERVED', d.reason); assert.deepEqual(h.meta().judge_fallback, { enabled: true, to: 'local', slow_ms: 500 });
  assert.equal(d.judge_switches[0].status, 'switched'); assert.equal(h.localReviews.length, 2);
});

test('fallback: window identity mismatch still refuses after the switch', async () => {
  // Input age 1000: the slow local judgment at step 3 forces the exact-frame recapture; its PID changed.
  const h = harness({ env: { ...FALLBACK, UEFN_PLAYTEST_INPUT_MAX_AGE_MS: '1000' }, hosted: () => ({ ms: 600 }), local: () => ({ ms: 1200 }), capture: i => (i === 3 ? geo(png, 100) : geo(png)) });
  const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
  assert.equal(d.judge_switches[0].status, 'switched'); assert.equal(h.localReviews.length, 1);
  assert.equal(h.inputs.length, 2, 'only the two hosted presses'); assert.match(d.reason || '', /input_recapture_window_changed/);
});

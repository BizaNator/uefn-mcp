// Benchmark gates (BMON-1646): System One local-judge transport, the agreement gate before every
// input, and reserved image timing at run start. Advisory and hosted paths must stay unchanged.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { LocalVisualJudge, refuseSystemOneListing, buildSystemOneRequest, parsePrometheusGauge } from '../src/playtest-local-judge.js';
import { runPlaytest, playtestStatus } from '../src/playtest-runner.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
let directory, previous;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'bench-gates-')); previous = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previous === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previous; await rm(directory, { recursive: true, force: true }); });

const geo = img => ({ image: img, png: img, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at: new Date().toISOString(), width: 280, height: 280, roi: [0, 0, 280, 280], origin: [0, 0], scale: 1, sha256: createHash('sha256').update(img).digest('hex'), shot: `shot-${randomUUID()}`, window: { hwnd: '42', pid: 99, process_started: 'fixture-start', rect: [0, 0, 280, 280] } } });
const MOVE = { name: 'Move once', initial: 'go', states: {
  go: { questions: { lane: { type: 'noul', instructions: 'Is the lane ahead in @image:frame?' }, done: { type: 'noul', instructions: 'Is the goal reached in @image:frame?' } },
    rules: [{ when: { question: 'done', gte: 0.8 }, action: { type: 'stop' } }, { when: { question: 'lane', gte: 0.8 }, action: { type: 'hold', key: 'w', ms: 800 }, next: 'after' }] },
  after: { questions: { lane: { type: 'noul', instructions: 'Is the lane ahead in @image:frame?' } }, rules: [{ when: { question: 'lane', gte: 0 }, outcome: 'OBSERVED' }] },
} };
const ARGS = { project_id: 'p', mode: 'control', scenario: MOVE, limits: { max_steps: 3, max_seconds: 20, settle_ms: 0 }, report: false };
const BENCH = { UEFN_PLAYTEST_JUDGE: 'local', UEFN_PLAYTEST_LOCAL_CONTROL_BENCHMARK: '1' };   // agreement ON (default)
const answersFor = (vals = {}) => payload => ({ status: 'reviewed', model: 'local:qwen3.8-27b', served_backend: 'direct:qwen3.8-27b', calibrated: false, advisory: true, checks_run: Object.keys(payload.questions), checks_unsupported: [], invalid: [], probe_ms: 1, model_request_ms: 1,
  answers: Object.fromEntries(Object.keys(payload.questions).map(id => [id, { type: 'noul', noul: id.startsWith('runner_') ? 0.01 : (vals[id] ?? (id === 'done' ? 0.01 : 0.99)) }])) });

function harness({ answer = () => answersFor(), delay = () => 0, env = BENCH, load = async () => ({ running: 0, waiting: 0 }) } = {}) {
  const calls = [], inputs = [], shots = [], judged = []; let revision = 0, preCreateCaptures = 0;
  const id = `fixture-${randomUUID()}`;
  const created = () => calls.some(c => c.name === 'playtest_run_create');
  const hosted = { call: async (name, args) => {
    calls.push({ name, args });
    if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
    if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
    if (name === 'playtest_run_update') return { run: { revision: ++revision } };
    if (name === 'visual_review') throw new Error('hosted visual_review must not be called in local mode');
    return { status: 'ok' };
  }, upload: async () => ({ revision: ++revision, evidence: { id: 'e1' } }) };
  const deps = { env, hosted, evidence: { resolve: () => null },
    capture: async () => { const f = geo(png); if (!created()) preCreateCaptures++; else shots.push(f.out.shot); return f; },
    bridge: async req => { if (req.cmd === 'ping') return { capabilities: { window_input: true } }; inputs.push(req); return { ok: true, window: req.window }; },
    localJudge: { assertLocalModel: async () => {}, engineLoad: load, review: async payload => {
      const n = created() ? judged.push(payload) : 0;   // 0 = the run-start reserved judgment
      const ms = delay(n); if (ms) await new Promise(r => setTimeout(r, ms));
      return answer(n)(payload);
    } } };
  return { calls, inputs, shots, judged, deps, preCreate: () => preCreateCaptures, creates: () => calls.filter(c => c.name === 'playtest_run_create').length };
}
async function done(run_id) {
  for (let i = 0; i < 600; i++) { const s = await playtestStatus({ run_id }); if (s.state !== 'running') return s; await new Promise(r => setTimeout(r, 25)); }
  throw new Error('run did not finish');
}
async function fixture(handler) {
  const seen = [];
  const server = createServer((req, res) => { let body = ''; req.on('data', c => { body += c; }); req.on('end', () => { seen.push({ method: req.method, url: req.url, body }); handler(req, res, body); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise(r => server.close(r)) };
}
const json = (res, value, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(value)); };

// ---------- System One transport ----------
test('systemone: REAL LocalVisualJudge over a pinned loopback decider fixture, joint mode, provenance checked, end to end', async () => {
  const fx = await fixture((req, res, body) => {
    if (req.url === '/v1/models') return json(res, { models: [{ name: 'decider-4b-v2.1', description: 'decider', release_date: '2026-11-01' }] });
    if (req.url === '/v1/systemone') {
      const b = JSON.parse(body);
      const answers = Object.fromEntries(Object.keys(b.questions).map(id => [id, { type: 'noul', noul: id.startsWith('runner_') ? 0.01 : id === 'done' ? 0.02 : 0.97 }]));
      return json(res, { model: 'decider-4b-v2.1', answers, usage: { input_tokens: 900, output_tokens: 0 } });
    }
    json(res, { detail: 'not found' }, 404);
  });
  try {
    const h = harness(); delete h.deps.localJudge;
    h.deps.env = { ...BENCH, UEFN_PLAYTEST_LOCAL_JUDGE_TRANSPORT: 'systemone', UEFN_PLAYTEST_LOCAL_JUDGE_URL: fx.url, UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL: fx.url, UEFN_PLAYTEST_LOCAL_JUDGE_MODEL: 'decider-4b-v2.1' };
    const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
    assert.equal(d.outcome, 'OBSERVED', d.reason); assert.equal(h.inputs.length, 1);
    assert.equal(h.inputs[0].shot, h.shots[1], 'press guarded against the second (agreement) frame');
    const posts = fx.seen.filter(r => r.url === '/v1/systemone').map(r => JSON.parse(r.body));
    assert.equal(posts.length, 4, 'reserved timing + go (two, agreement) + after');
    for (const b of posts) {
      assert.equal(b.independent, false, 'joint mode'); assert.equal(b.model, 'decider-4b-v2.1');
      const ref = b.state.frame; assert.equal(typeof ref, 'string');
      assert.deepEqual(Object.keys(b.assets), [ref]); assert.equal(b.assets[ref].type, 'image'); assert.equal(b.assets[ref].format, 'png'); assert.equal(b.assets[ref].data_base64, png.toString('base64'));
      assert.equal(Object.values(b.questions).every(q => ['noul', 'choice', 'score'].includes(q.type)), true);
    }
    assert.equal(fx.seen.some(r => r.url.includes('chat/completions') || r.url === '/metrics'), false, 'no openai route and no vLLM metrics on systemone');
    const meta = h.calls.find(c => c.name === 'playtest_run_create').args.metadata;
    assert.equal(meta.bench_reserved.transport, 'systemone'); assert.deepEqual(meta.bench_reserved.metrics, { status: 'not_applicable' });
    assert.equal(d.step_timings[0].agreement.judgments.length, 2);
  } finally { await fx.close(); }
});

test('systemone: answers map to the strict shapes; wrong or missing model id is refused; out-of-range is invalid', async () => {
  const qs = { a: { type: 'noul', instructions: 'A?' }, c: { type: 'choice', instructions: 'C?', criteria: { x: 'X', y: 'Y' } }, s: { type: 'score', instructions: 'S?', criteria: ['lo', 'mid', 'hi'] } };
  let reply;
  const fx = await fixture((req, res) => req.url === '/v1/models' ? json(res, { models: [{ name: 'decider-4b-v2.1' }] }) : json(res, reply));
  const judge = () => new LocalVisualJudge({ env: { UEFN_PLAYTEST_LOCAL_JUDGE_TRANSPORT: 'systemone', UEFN_PLAYTEST_LOCAL_JUDGE_URL: fx.url, UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL: fx.url, UEFN_PLAYTEST_LOCAL_JUDGE_MODEL: 'decider-4b-v2.1' } });
  const img = [{ id: 'frame', format: 'png', data_base64: 'AA==' }];
  try {
    const good = { a: { type: 'noul', noul: 0.8 }, c: { type: 'choice', choice: 'y', probabilities: { x: 0.3, y: 0.7 } }, s: { type: 'score', score: 0.75, probabilities: { 0: 0.1, 1: 0.3, 2: 0.6 } } };
    reply = { model: 'decider-4b-v2.1', answers: good };
    const ok = await judge().review({ images: img, questions: qs });
    assert.equal(ok.status, 'reviewed'); assert.equal(ok.transport, 'systemone'); assert.equal(ok.served_backend, 'direct:decider-4b-v2.1');
    assert.deepEqual(ok.answers.a, { type: 'noul', noul: 0.8 }); assert.equal(ok.answers.c.choice, 'y'); assert.deepEqual(ok.answers.s.distribution, [0.1, 0.3, 0.6]);
    reply = { model: 'decider-4b-v2.1', answers: { ...good, a: { type: 'noul', noul: 1.3 }, s: { type: 'score', probabilities: { 0: 0.5, 1: 0.5 } } } };
    const bad = await judge().review({ images: img, questions: qs });
    assert.equal(bad.status, 'review'); assert.deepEqual(bad.invalid.map(i => i.id).sort(), ['a', 's']);
    reply = { model: 'other-model', answers: good };
    await assert.rejects(judge().review({ images: img, questions: qs }), /served_by_other_model/);
    reply = { answers: good };
    await assert.rejects(judge().review({ images: img, questions: qs }), /provenance_missing/);
    await assert.rejects(judge().review({ images: img, questions: { b: { type: 'box', instructions: 'B' }, p: { type: 'noul', instructions: 'P' } }, box_gates: { b: { presence: 'p' } } }), /local_judge_box_unsupported_by_systemone/);
  } finally { await fx.close(); }
});

test('systemone listing: decider {models:[{name}]} shape accepted; routers and unlisted models refused', () => {
  assert.equal(refuseSystemOneListing({ models: [{ name: 'decider-4b-v2.1' }] }, {}, 'decider-4b-v2.1'), null);
  assert.equal(refuseSystemOneListing({ models: [{ name: 'decider-4b-v2.1' }] }, { 'x-sb-backend-used': 'x' }, 'decider-4b-v2.1'), 'gateway_listing');
  assert.equal(refuseSystemOneListing({ models: [{ name: 'decider-4b-v2.1', routes_offbox: false }] }, {}, 'decider-4b-v2.1'), 'gateway_listing');
  assert.equal(refuseSystemOneListing({ models: [{ name: 'decider-4b-v2.1', owned_by: 'provider-chain' }] }, {}, 'decider-4b-v2.1'), 'gateway_listing');
  assert.equal(refuseSystemOneListing({ models: [{ name: 'other' }] }, {}, 'decider-4b-v2.1'), 'model_not_listed');
  assert.equal(refuseSystemOneListing({ data: [{ id: 'decider-4b-v2.1' }] }, {}, 'decider-4b-v2.1'), 'listing_invalid');
  const body = buildSystemOneRequest({ model: 'm', images: [{ id: 'frame', format: 'png', data_base64: 'AA==' }], questions: { q: { type: 'noul', instructions: 'Q' } } });
  assert.equal(body.independent, false); assert.equal(body.assets[body.state.frame].data_base64, 'AA==');
});

test('systemone: a benchmark scenario needing a box is refused before capture or run create (no stripping)', async () => {
  const boxy = structuredClone(MOVE);
  boxy.states.go.questions.door = { type: 'box', instructions: 'Door in @image:frame' };
  boxy.states.go.questions.has_door = { type: 'noul', instructions: 'Door visible?' };
  boxy.states.go.box_gates = { door: { presence: 'has_door' } };
  const h = harness({ env: { ...BENCH, UEFN_PLAYTEST_LOCAL_JUDGE_TRANSPORT: 'systemone' } });
  await assert.rejects(runPlaytest({ ...ARGS, scenario: boxy }, h.deps), /benchmark_systemone_box_unsupported/);
  assert.equal(h.creates(), 0); assert.equal(h.preCreate(), 0); assert.equal(h.inputs.length, 0);
});

// ---------- agreement gate ----------
test('agreement: two fresh distinct frames select the same rule -> dispatch guarded by the SECOND frame, both judgments recorded', async () => {
  const h = harness();
  const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
  assert.equal(d.outcome, 'OBSERVED', d.reason); assert.equal(h.inputs.length, 1);
  assert.equal(h.judged[0].request_id.endsWith('-agree'), false); assert.equal(h.judged[1].request_id.endsWith('-agree'), true);
  assert.notEqual(h.shots[0], h.shots[1]); assert.equal(h.inputs[0].shot, h.shots[1]);
  const t = d.step_timings[0];
  assert.equal(t.action, 'hold:w'); assert.equal(t.agreement.agreed, true);
  assert.deepEqual(t.agreement.judgments.map(j => j.shot), [h.shots[0], h.shots[1]]);
  assert.deepEqual(t.agreement.judgments.map(j => j.rule), [1, 1]);
  assert.equal(t.agreement.judgments.every(j => Number.isFinite(j.model_decision_ms)), true);
  assert.equal(h.calls.find(c => c.name === 'playtest_run_create').args.metadata.bench_agreement, true);
});

test('agreement: second judgment selects a different rule -> CONTROLLER_REVIEW bench_disagreement, no input', async () => {
  const h = harness({ answer: n => (n === 2 ? answersFor({ done: 0.95 }) : answersFor()) });
  const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
  assert.equal(d.outcome, 'CONTROLLER_REVIEW'); assert.equal(d.reason, 'bench_disagreement'); assert.equal(h.inputs.length, 0); assert.equal(d.inputs, 0);
  const t = d.step_timings.at(-1); assert.equal(t.phase, 'agreement'); assert.deepEqual(t.agreement.judgments.map(j => j.rule), [1, 0]); assert.equal(t.input_ms, 0);
});

test('agreement: one slow judgment (>3000 ms) -> CONTROLLER_REVIEW bench_judge_slow, no input', async () => {
  for (const slow of [1, 2]) {
    const h = harness({ delay: n => (n === slow ? 3100 : 0) });
    const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
    assert.equal(d.outcome, 'CONTROLLER_REVIEW', `slow=${slow}`); assert.equal(d.reason, 'bench_judge_slow'); assert.equal(h.inputs.length, 0);
    const t = d.step_timings.at(-1); assert.equal(t.phase, 'agreement');
    assert.equal(t.agreement.judgments.length, slow, 'a slow first judgment stops before a second capture');
    assert.equal(t.agreement.judgments[slow - 1].model_decision_ms >= 3000, true);
    assert.equal(h.judged.length, slow);
  }
});

// ---------- reserved image timing at run start ----------
test('reserved timing: a slow image judgment refuses before run create', async () => {
  const h = harness({ delay: n => (n === 0 ? 400 : 0), env: { ...BENCH, UEFN_PLAYTEST_BENCH_IMAGE_BUDGET_MS: '200' } });
  await assert.rejects(runPlaytest(ARGS, h.deps), /bench_image_budget_exceeded/);
  assert.equal(h.creates(), 0); assert.equal(h.inputs.length, 0); assert.equal(h.preCreate(), 1);
});

test('reserved timing: busy vLLM metrics on the pinned origin refuse before capture or run create (real http)', async () => {
  for (const [running, waiting] of [[0, 1], [2, 0]]) {
    const fx = await fixture((req, res) => {
      if (req.url === '/v1/models') return json(res, { object: 'list', data: [{ id: 'qwen3.8-27b', object: 'model', owned_by: 'vllm' }] });
      if (req.url === '/metrics') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(`# HELP x\nvllm:num_requests_running{engine="0",model_name="qwen3.8-27b"} ${running}.0\nvllm:num_requests_waiting{engine="0",model_name="qwen3.8-27b"} ${waiting}.0\n`); }
      json(res, {}, 500);
    });
    try {
      const h = harness(); delete h.deps.localJudge; h.deps.env = { ...BENCH, UEFN_PLAYTEST_LOCAL_JUDGE_URL: fx.url, UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL: fx.url };
      await assert.rejects(runPlaytest(ARGS, h.deps), new RegExp(`bench_engine_busy:running=${running},waiting=${waiting}`));
      assert.equal(h.creates(), 0); assert.equal(h.preCreate(), 0);
      assert.equal(fx.seen.some(r => r.url.includes('chat/completions')), false);
    } finally { await fx.close(); }
  }
});

test('reserved timing: missing /metrics refuses by default; ALLOW_NO_METRICS=1 proceeds and records it (real http)', async () => {
  const fx = await fixture((req, res, body) => {
    if (req.url === '/v1/models') return json(res, { object: 'list', data: [{ id: 'qwen3.8-27b', object: 'model', owned_by: 'vllm' }] });
    if (req.url === '/v1/chat/completions') {
      const ids = [...body.matchAll(/- \\"([a-z_]+)\\" \(yes\/no\)/g)].map(m => m[1]);
      return json(res, { model: 'qwen3.8-27b', choices: [{ message: { content: JSON.stringify({ answers: Object.fromEntries(ids.map(id => [id, { p_yes: id.startsWith('runner_') ? 0.01 : id === 'done' ? 0.02 : 0.97 }])) }) } }] });
    }
    json(res, { detail: 'not found' }, 404);
  });
  try {
    const env = { ...BENCH, UEFN_PLAYTEST_LOCAL_JUDGE_URL: fx.url, UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL: fx.url };
    const h = harness(); delete h.deps.localJudge; h.deps.env = env;
    await assert.rejects(runPlaytest(ARGS, h.deps), /bench_engine_metrics_unavailable/);
    assert.equal(h.creates(), 0); assert.equal(h.preCreate(), 0);
    const h2 = harness(); delete h2.deps.localJudge; h2.deps.env = { ...env, UEFN_PLAYTEST_BENCH_ALLOW_NO_METRICS: '1' };
    const st = await runPlaytest(ARGS, h2.deps); const d = await done(st.run_id);
    assert.equal(d.outcome, 'OBSERVED', d.reason);
    const reserved = h2.calls.find(c => c.name === 'playtest_run_create').args.metadata.bench_reserved;
    assert.deepEqual(reserved.metrics, { status: 'unavailable_allowed' }); assert.equal(reserved.budget_ms, 2000);
    assert.equal(Number.isFinite(reserved.image_ms) && reserved.image_ms <= 2000, true); assert.equal(reserved.transport, 'openai');
  } finally { await fx.close(); }
});

test('prometheus gauge parse picks the pinned model line', () => {
  const text = 'vllm:num_requests_running{model_name="other"} 5.0\nvllm:num_requests_running{model_name="qwen3.8-27b"} 1.0\n';
  assert.equal(parsePrometheusGauge(text, 'vllm:num_requests_running', 'qwen3.8-27b'), 1);
  assert.equal(parsePrometheusGauge(text, 'vllm:num_requests_waiting', 'qwen3.8-27b'), null);
});

// ---------- advisory and hosted unchanged ----------
test('advisory local (no benchmark flag): one judgment per step, no reserved capture, no metrics, no bench metadata', async () => {
  let loads = 0;
  const h = harness({ env: { UEFN_PLAYTEST_JUDGE: 'local' }, load: async () => { loads++; return { running: 9, waiting: 9 }; } });
  const observe = { name: 'Look', initial: 'go', states: { go: { questions: { lane: { type: 'noul', instructions: 'Lane?' } }, rules: [{ when: { question: 'lane', gte: 0 }, outcome: 'OBSERVED' }] } } };
  const st = await runPlaytest({ project_id: 'p', scenario: observe, limits: { max_steps: 2, max_seconds: 5, settle_ms: 0 }, report: false }, h.deps); const d = await done(st.run_id);
  assert.equal(h.preCreate(), 0); assert.equal(loads, 0); assert.equal(h.judged.length, d.steps); assert.equal(h.judged.some(p => p.request_id.endsWith('-agree')), false);
  const meta = h.calls.find(c => c.name === 'playtest_run_create').args.metadata;
  assert.equal(meta.judge_advisory, true); assert.equal('bench_reserved' in meta, false); assert.equal('bench_agreement' in meta, false); assert.equal(h.inputs.length, 0);
});

test('hosted control (benchmark env flags present but judge hosted): one visual_review per step, no agreement, no reserved timing', async () => {
  const h = harness({ env: { UEFN_PLAYTEST_LOCAL_CONTROL_BENCHMARK: '1' } });
  const reviews = [];
  const call = h.deps.hosted.call;
  h.deps.hosted.call = async (name, args) => {
    if (name !== 'visual_review') return call(name, args);
    reviews.push(args);
    return { status: 'completed', model: 'jev', observations: [], answers: Object.fromEntries(Object.keys(args.questions).map(id => [id, { type: 'noul', noul: id.startsWith('runner_') ? 0.01 : 0.99 }])) };
  };
  const hostedMove = structuredClone(MOVE); hostedMove.states.go.rules = hostedMove.states.go.rules.filter(r => r.action?.type !== 'stop');
  const st = await runPlaytest({ ...ARGS, scenario: hostedMove }, h.deps); const d = await done(st.run_id);
  assert.equal(d.outcome, 'OBSERVED', d.reason); assert.equal(h.inputs.length, 1); assert.equal(reviews.length, 2);
  assert.equal(h.preCreate(), 0); assert.equal(h.inputs[0].shot, h.shots[0], 'hosted press uses the judged frame');
  assert.equal('step_timings' in d, false);
  const meta = h.calls.find(c => c.name === 'playtest_run_create').args.metadata;
  assert.equal('bench_reserved' in meta, false);
});

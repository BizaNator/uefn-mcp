import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { LocalVisualJudge, refuseModelCard, validateAnswer, parseJudgeJson, localJudgeConfig, playtestJudge, judgeMode } from '../src/playtest-local-judge.js';
import { reviewScene, runPlaytest, playtestStatus } from '../src/playtest-runner.js';
import { registerPlaytestClientTools } from '../src/playtest-tools.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
const frame = () => ({ image: png, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at: new Date().toISOString(), width: 280, height: 280, sha256: createHash('sha256').update(png).digest('hex'), shot: `shot-${randomUUID()}`, window: { hwnd: '42', pid: 99, process_started: 'fixture-start' } } });
const LOCAL_CARD = { id: 'qwen3.8-27b', available: true, routes_offbox: false, supports_vision: true, supports_tools: true };
const OFFBOX_CARD = { id: 'qwen3.6-vl', available: true, routes_offbox: true, offbox_tiers: ['alibaba'], supports_vision: true };
const env = (model = 'qwen3.8-27b', extra = {}) => ({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://10.15.0.20:7077/v1/', UEFN_PLAYTEST_LOCAL_JUDGE_MODEL: model, ...extra });
const IMG = [{ id: 'frame', role: 'current', format: 'png', data_base64: 'AA==' }];

function fakeGateway({ cards = [LOCAL_CARD, OFFBOX_CARD], content, served = 'qwen3.8-27b', headers = { 'x-sb-backend-used': 'qwen3.8-27b' } } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/models')) return { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: cards }) };
    return { ok: true, status: 200, headers: new Headers(headers), json: async () => ({ model: served, choices: [{ message: { content } }], usage: { prompt_tokens: 700, completion_tokens: 50 } }) };
  };
  return { calls, fetchImpl };
}

const QUESTIONS = {
  sign: { type: 'noul', instructions: 'Is the sign visible in @image:frame?' },
  view: { type: 'choice', instructions: 'Which state is @image:frame?', criteria: { world: 'World visible.', modal: 'A modal.', loading: 'Loading.' } },
  read: { type: 'score', instructions: 'How readable is the sign?', criteria: ['Unreadable', 'Partly', 'Fully'] },
  sign_box: { type: 'box', instructions: 'The sign in @image:frame.' },
};
const GOOD = { sign: { p_yes: 0.92 }, view: { probabilities: { world: 0.8, modal: 0.1, loading: 0.1 } }, read: { probabilities: [0, 0, 1] }, sign_box: { present: 0.9, box: { left: 0.1, top: 0.2, right: 0.3, bottom: 0.4 } } };
const answerJson = answers => JSON.stringify({ answers });

// ---------- item 1: config, not per-call ----------
test('judge comes from client config only; tool schemas have no judge selector', async () => {
  assert.equal(judgeMode({}), 'hosted');
  assert.equal(judgeMode({ UEFN_PLAYTEST_JUDGE: 'local' }), 'local');
  assert.throws(() => judgeMode({ UEFN_PLAYTEST_JUDGE: 'jev' }), /invalid_UEFN_PLAYTEST_JUDGE/);
  const tools = {};
  registerPlaytestClientTools({ tool: (name, _d, schema) => { tools[name] = schema; }, registerTool: () => {} }, { localClipInspection: true });
  for (const name of ['playtest', 'run_playtest', 'review_scene']) assert.equal(Object.hasOwn(tools[name], 'judge'), false, `${name} has no judge arg`);
  // An unknown judge arg is stripped by the tool's object schema.
  const parsed = z.object(tools.review_scene).parse({ project_id: 'p', judge: 'local' });
  assert.equal(Object.hasOwn(parsed, 'judge'), false);
});

test('a passed judge argument cannot select or override the configured judge', async () => {
  const hostedCalls = [];
  const hosted = { call: async (name) => { hostedCalls.push(name); return { status: 'reviewed', answers: {} }; } };
  // Config hosted + arg local -> hosted.
  await reviewScene({ project_id: 'p', judge: 'local', questions: { sign: QUESTIONS.sign } }, { env: {}, capture: async () => frame(), hosted });
  assert.deepEqual(hostedCalls, ['visual_review']);
  // Config local + arg hosted -> local, hosted visual_review never called.
  hostedCalls.length = 0;
  const localJudge = { assertLocalModel: async () => {}, review: async () => ({ status: 'reviewed', model: 'local:qwen3.8-27b', answers: {}, calibrated: false }) };
  const out = await reviewScene({ project_id: 'p', judge: 'hosted', questions: { sign: QUESTIONS.sign } }, { env: { UEFN_PLAYTEST_JUDGE: 'local' }, capture: async () => frame(), hosted, localJudge });
  assert.equal(out.model, 'local:qwen3.8-27b');
  assert.deepEqual(hostedCalls, []);
});

// ---------- item 2: local route trust ----------
test('gateway URL must be loopback, private, link-local or allow-listed', () => {
  assert.equal(localJudgeConfig({}).url, 'http://127.0.0.1:7077/v1');
  for (const ok of ['http://10.15.0.20:7077/v1', 'http://192.168.1.4:7077/v1', 'http://172.20.0.1/v1', 'http://localhost:7077/v1', 'http://[::1]:7077/v1', 'http://169.254.1.1/v1']) assert.doesNotThrow(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: ok }), ok);
  for (const bad of ['https://api.example.com/v1', 'http://8.8.8.8/v1', 'http://brainz.lan:7077/v1', 'http://172.32.0.1/v1']) assert.throws(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: bad }), /local_judge_host_not_local/, bad);
  assert.doesNotThrow(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://brainz.lan:7077/v1', UEFN_PLAYTEST_LOCAL_JUDGE_HOSTS: 'brainz.lan' }));
  assert.throws(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'file:///etc/passwd' }), /local_judge_url_invalid/);
  assert.throws(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://u:p@127.0.0.1/v1' }), /local_judge_url_invalid/);
});

test('model card gate refuses off-box, unavailable and non-vision models', () => {
  assert.equal(refuseModelCard(LOCAL_CARD, 'qwen3.8-27b'), null);
  assert.equal(refuseModelCard(OFFBOX_CARD, 'qwen3.6-vl'), 'routes_offbox');
  assert.equal(refuseModelCard({ ...LOCAL_CARD, routes_offbox: undefined }, 'qwen3.8-27b'), 'routes_offbox');
  assert.equal(refuseModelCard({ ...LOCAL_CARD, available: false, unavailable_reason: 'backend_down' }, 'qwen3.8-27b'), 'unavailable_backend_down');
  assert.equal(refuseModelCard({ ...LOCAL_CARD, supports_vision: false }, 'qwen3.8-27b'), 'no_vision');
});

test('off-box model refused before a frame is sent; per-response backend headers checked', async () => {
  let gw = fakeGateway({ content: answerJson(GOOD) });
  await assert.rejects(new LocalVisualJudge({ env: env('qwen3.6-vl'), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: { sign: QUESTIONS.sign } }), /routes_offbox/);
  assert.equal(gw.calls.filter(c => c.url.endsWith('/chat/completions')).length, 0);
  gw = fakeGateway({ content: answerJson(GOOD), headers: { 'x-sb-backend-used': 'alibaba/qwen-vl' } });
  await assert.rejects(new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: { sign: QUESTIONS.sign } }), /served_by_other_backend/);
  gw = fakeGateway({ content: answerJson(GOOD), headers: { 'x-sb-backend-used': 'qwen3.8-27b', 'x-sb-resolved-fallback-reason': 'backend_down' } });
  await assert.rejects(new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: { sign: QUESTIONS.sign } }), /gateway_fallback/);
  gw = fakeGateway({ content: answerJson(GOOD), served: 'qwen3.6-vl' });
  await assert.rejects(new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: { sign: QUESTIONS.sign } }), /served_by_other_model/);
});

// ---------- item 3: advisory, strict ----------
test('valid answers are reported exactly, uncalibrated and advisory, with thinking off', async () => {
  const gw = fakeGateway({ content: answerJson(GOOD) });
  const result = await new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: QUESTIONS, box_gates: { sign_box: { presence: 'sign' } } });
  assert.equal(result.status, 'reviewed');
  assert.equal(result.calibrated, false); assert.equal(result.advisory, true);
  assert.equal(result.served_backend, 'qwen3.8-27b');
  assert.deepEqual(result.answers.sign, { type: 'noul', noul: 0.92 });
  assert.equal(result.answers.view.confidence, 0.8);
  assert.equal(result.answers.read.score, 1);
  const chat = gw.calls.find(c => c.url.endsWith('/chat/completions'));
  assert.deepEqual(chat.body.chat_template_kwargs, { enable_thinking: false });
  assert.equal(chat.body.model, 'qwen3.8-27b');
});

test('strict validation: nothing is clamped, coerced or renormalised', () => {
  const C = QUESTIONS.view;
  assert.equal(validateAnswer(C, { probabilities: { world: 0.6 } }).invalid, 'incomplete_options', 'partial 0.6 is not normalised to 1');
  assert.equal(validateAnswer(C, { probabilities: { world: 0.6, modal: 0.1, loading: 0.1 } }).invalid, 'probabilities_do_not_sum_to_1');
  assert.equal(validateAnswer(C, { probabilities: { world: 0.5, modal: 0.5, loading: 0 } }).invalid, 'tied_choice');
  assert.equal(validateAnswer(C, { probabilities: { world: 1.2, modal: -0.2, loading: 0 } }).invalid, 'out_of_range');
  assert.equal(validateAnswer(C, { probabilities: { world: 0.9, modal: 0.1, loading: 0, other: 0 } }).invalid, 'incomplete_options');
  assert.equal(validateAnswer(QUESTIONS.sign, { p_yes: 1.4 }).invalid, 'out_of_range');
  assert.equal(validateAnswer(QUESTIONS.sign, { p_yes: '0.9' }).invalid, 'not_numeric');
  assert.equal(validateAnswer(QUESTIONS.sign, undefined).invalid, 'missing');
  assert.equal(validateAnswer(QUESTIONS.read, { probabilities: [1, 0] }).invalid, 'incomplete_options');
  assert.equal(validateAnswer(QUESTIONS.sign_box, { box: { left: 0.1, top: 0.1, right: 0.2, bottom: 0.2 } }).invalid, 'presence_missing_or_out_of_range');
  assert.equal(validateAnswer(QUESTIONS.sign_box, { present: 0.9, box: { left: 0.5, top: 0.2, right: 0.3, bottom: 0.4 } }).invalid, 'box_geometry_invalid');
  assert.deepEqual(validateAnswer(QUESTIONS.sign, { p_yes: 0 }).answer, { type: 'noul', noul: 0 });
  assert.equal(parseJudgeJson('<think>{x}</think>{"answers":{}}').answers !== undefined, true);
});

test('any invalid or missing answer sends the whole judgment to review', async () => {
  const bad = { ...GOOD, view: { probabilities: { world: 0.6 } } };
  let r = await new LocalVisualJudge({ env: env(), fetchImpl: fakeGateway({ content: answerJson(bad) }).fetchImpl }).review({ images: IMG, questions: QUESTIONS, box_gates: { sign_box: { presence: 'sign' } } });
  assert.equal(r.status, 'review'); assert.deepEqual(r.invalid, [{ id: 'view', reason: 'incomplete_options' }]);
  assert.equal(Object.hasOwn(r.answers, 'view'), false);
  r = await new LocalVisualJudge({ env: env(), fetchImpl: fakeGateway({ content: 'I think yes.' }).fetchImpl }).review({ images: IMG, questions: { sign: QUESTIONS.sign } });
  assert.equal(r.status, 'review'); assert.equal(r.reason, 'local_judge_unparseable');
});

// ---------- item 4: unsupported checks are explicit ----------
test('local review_scene with only named checks refuses before capture', async () => {
  let captured = 0;
  const deps = { env: { UEFN_PLAYTEST_JUDGE: 'local' }, capture: async () => { captured++; return frame(); }, hosted: { call: async () => { throw new Error('no hosted'); } }, localJudge: { assertLocalModel: async () => {}, review: async () => { throw new Error('no judge'); } } };
  await assert.rejects(reviewScene({ project_id: 'p' }, deps), /unsupported checks \[layout\]/);
  await assert.rejects(reviewScene({ project_id: 'p', checks: ['layout', 'contact'] }, deps), /unsupported checks \[layout,contact\]/);
  assert.equal(captured, 0);
});

test('local review_scene reports which checks ran and which were unsupported', async () => {
  const localJudge = { assertLocalModel: async () => {}, review: async () => ({ status: 'reviewed', model: 'local:qwen3.8-27b', answers: { sign: { type: 'noul', noul: 0.9 } }, calibrated: false }) };
  const out = await reviewScene({ project_id: 'p', checks: ['layout'], questions: { sign: QUESTIONS.sign } }, { env: { UEFN_PLAYTEST_JUDGE: 'local' }, capture: async () => frame(), hosted: { call: async () => ({}) }, localJudge });
  assert.deepEqual(out.checks_run, ['sign']);
  assert.deepEqual(out.checks_unsupported, ['layout']);
});

// ---------- runner integration ----------
let directory, previous;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'local-judge-')); previous = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previous === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previous; await rm(directory, { recursive: true, force: true }); });

const LOCAL_ENV = { UEFN_PLAYTEST_JUDGE: 'local' };
const SCENARIO = { name: 'Road cell check', initial: 'look', states: {
  look: { questions: { road: { type: 'noul', instructions: 'Is road visible in @image:frame?' }, button: { type: 'box', instructions: 'Button in @image:frame.' }, has_button: { type: 'noul', instructions: 'Is a button visible in @image:frame?' } }, box_gates: { button: { presence: 'has_button' } },
    rules: [{ when: { question: 'road', gte: 0.5 }, outcome: 'PASS', witness: { kind: 'log_contains', path: 'C:/Logs/never.log', text: 'never' } }, { when: { question: 'has_button', gte: 0.5 }, action: { type: 'click', box: 'button', presence: 'has_button' }, next: 'look' }] },
} };

function harness(answerFor) {
  const calls = [], uploads = [];
  let revision = 0;
  const id = `fixture-${randomUUID()}`;
  const hosted = {
    call: async (name, args) => {
      calls.push({ name, args });
      if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
      if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
      if (name === 'playtest_run_update') return { run: { revision: ++revision } };
      if (name === 'visual_review') throw new Error('hosted visual_review must not be called in local mode');
      return { status: 'ok' };
    },
    upload: async (_s, value) => { uploads.push(value); return { revision: ++revision, evidence: { id: `e${uploads.length}` } }; },
  };
  const judged = [];
  const localJudge = { assertLocalModel: async () => {}, review: async payload => { judged.push(payload); return answerFor(payload, judged.length); } };
  const deps = { env: LOCAL_ENV, hosted, localJudge, evidence: { resolve: () => null }, capture: async () => frame(), bridge: async () => { throw new Error('no input in local mode'); } };
  return { id, calls, uploads, judged, deps };
}
async function completed(run_id) {
  for (let i = 0; i < 400; i++) { const s = await playtestStatus({ run_id }); if (s.state !== 'running') return s; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('run did not finish');
}
const allYes = payload => ({ status: 'reviewed', model: 'local:qwen3.8-27b', served_backend: 'qwen3.8-27b', calibrated: false, advisory: true, checks_run: Object.keys(payload.questions), checks_unsupported: [], invalid: [], answers: Object.fromEntries(Object.entries(payload.questions).map(([id, q]) => [id, q.type === 'box' ? { type: 'box', box: { left: .1, top: .1, right: .3, bottom: .3 }, confidence: .99 } : { type: 'noul', noul: 0.99 }])) });

test('local: control mode is refused before capture or run creation', async () => {
  const h = harness(allYes); let captured = 0; h.deps.capture = async () => { captured++; return frame(); };
  await assert.rejects(runPlaytest({ project_id: 'p', mode: 'control', scenario: SCENARIO, limits: { max_steps: 1, max_seconds: 2, settle_ms: 0 } }, h.deps), /local_judge_observe_only/);
  assert.equal(h.calls.length, 0); assert.equal(captured, 0);
});

test('local: default observe with the gameplay pack is refused before capture or run creation', async () => {
  const h = harness(allYes); let captured = 0; h.deps.capture = async () => { captured++; return frame(); };
  await assert.rejects(runPlaytest({ project_id: 'p', limits: { max_steps: 1, max_seconds: 2, settle_ms: 0 } }, h.deps), /unsupported checks \[gameplay\]/);
  assert.equal(h.calls.length, 0); assert.equal(captured, 0);
});

test('local: off-box gateway is refused before run creation', async () => {
  const h = harness(allYes); h.deps.localJudge.assertLocalModel = async () => { throw new Error('local_judge_model_refused:routes_offbox'); };
  await assert.rejects(runPlaytest({ project_id: 'p', scenario: SCENARIO, limits: { max_steps: 1, max_seconds: 2, settle_ms: 0 } }, h.deps), /routes_offbox/);
  assert.equal(h.calls.length, 0);
});

test('local: answers never drive rules, input or PASS; media stays local; receipts are advisory', async () => {
  const h = harness(allYes);
  const started = await runPlaytest({ project_id: 'p', scenario: SCENARIO, limits: { max_steps: 3, max_seconds: 5, settle_ms: 0 }, report: false }, h.deps);
  const done = await completed(started.run_id);
  assert.equal(done.outcome, 'OBSERVED', 'PASS rule with a 0.99 answer is not applied; PASS needs a native witness');
  assert.equal(done.inputs, 0);
  assert.equal(h.judged.length, 3);
  assert.equal(h.uploads.length, 0, 'no hosted uploads of frames, logs or receipts');
  assert.ok(done.evidence.length >= 2 && done.evidence.every(e => e.retained === 'local' && e.id.startsWith('local:')));
  const files = await readdir(join(directory, started.run_id, 'local-media'));
  assert.ok(files.some(f => f.endsWith('-start.png')) && files.some(f => f.endsWith('-final.png')));
  const create = h.calls.find(c => c.name === 'playtest_run_create');
  assert.equal(create.args.metadata.judge, 'local'); assert.equal(create.args.metadata.media, 'retained_locally'); assert.equal(create.args.metadata.judge_calibrated, false);
  const sent = JSON.stringify(h.calls.filter(c => c.name === 'playtest_run_update').map(c => c.args));
  assert.equal(sent.includes(png.toString('base64')), false, 'no image bytes in hosted updates');
  const obs = JSON.parse(await readFile(join(directory, started.run_id, '0001-observation.json'), 'utf8'));
  assert.equal(obs.calibrated, false); assert.equal(obs.advisory, true);
  assert.deepEqual(obs.checks_run, Object.keys(h.judged[0].questions));
});

test('local: runner login/disconnect answers do not stop the run; invalid answers go to review', async () => {
  let h = harness(payload => { const r = allYes(payload); return r; });
  let started = await runPlaytest({ project_id: 'p', scenario: SCENARIO, limits: { max_steps: 2, max_seconds: 5, settle_ms: 0 }, report: false }, h.deps);
  let done = await completed(started.run_id);
  assert.equal(done.outcome, 'OBSERVED', 'runner_login 0.99 is recorded, not applied');
  h = harness((payload, n) => n === 2 ? { ...allYes(payload), status: 'review', reason: 'local_answers_invalid', invalid: [{ id: 'road', reason: 'incomplete_options' }] } : allYes(payload));
  started = await runPlaytest({ project_id: 'p', scenario: SCENARIO, limits: { max_steps: 5, max_seconds: 5, settle_ms: 0 }, report: false }, h.deps);
  done = await completed(started.run_id);
  assert.equal(done.outcome, 'CONTROLLER_REVIEW');
  assert.match(done.reason, /local_answers_invalid:road=incomplete_options/);
  assert.equal(h.uploads.length, 0);
});

test('playtestJudge defaults to hosted visual_review', async () => {
  const seen = [];
  const j = playtestJudge({ call: async name => { seen.push(name); return {}; } }, { env: {} });
  assert.equal(j.kind, 'hosted'); await j.review({}); assert.deepEqual(seen, ['visual_review']);
});

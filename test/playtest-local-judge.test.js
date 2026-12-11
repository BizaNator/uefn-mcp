import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { z } from 'zod';
import { LocalVisualJudge, refuseBackendListing, validateAnswer, parseJudgeJson, localJudgeConfig, playtestJudge, judgeMode } from '../src/playtest-local-judge.js';
import { reviewScene, runPlaytest, playtestStatus } from '../src/playtest-runner.js';
import { registerPlaytestClientTools } from '../src/playtest-tools.js';
import { runWithCaller } from '../src/request-context.js';
import { withProjectScope } from './fixtures/hosted-scope.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
const frame = () => ({ image: png, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at: new Date().toISOString(), width: 280, height: 280, sha256: createHash('sha256').update(png).digest('hex'), shot: `shot-${randomUUID()}`, window: { hwnd: '42', pid: 99, process_started: 'fixture-start' } } });
// Direct vLLM listing (what the qwen3.8-27b direct engine on :8205 returns) vs the routing gateway's cards.
const DIRECT_CARD = { id: 'qwen3.8-27b', object: 'model', owned_by: 'vllm-frontend-rs', root: '/model' };
const GATEWAY_LOCAL_CARD = { id: 'qwen3.8-27b', available: true, routes_offbox: false, supports_vision: true, supports_tools: true };
const GATEWAY_OFFBOX_CARD = { id: 'qwen3.6-vl', owned_by: 'provider-chain', available: true, routes_offbox: true, offbox_tiers: ['alibaba'], supports_vision: true };
const env = (model = 'qwen3.8-27b', extra = {}) => ({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://192.168.1.50:8205/v1/', UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL: 'http://192.168.1.50:8205/v1', UEFN_PLAYTEST_LOCAL_JUDGE_MODEL: model, ...extra });
const pinned = url => ({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: url, UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL: url });
const IMG = [{ id: 'frame', role: 'current', format: 'png', data_base64: 'AA==' }];

function fakeGateway({ cards = [DIRECT_CARD], content, served = 'qwen3.8-27b', headers = {}, listingHeaders = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/models')) return { ok: true, status: 200, headers: new Headers(listingHeaders), json: async () => ({ data: cards }) };
    const body = { choices: [{ message: { content } }], usage: { prompt_tokens: 700, completion_tokens: 50 } };
    if (served !== null) body.model = served;
    return { ok: true, status: 200, headers: new Headers(headers), json: async () => body };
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
  assert.equal(localJudgeConfig({}).url, 'http://127.0.0.1:8205/v1', 'default is the direct backend, not the :7077 gateway');
  for (const ok of ['http://192.168.1.50:7077/v1', 'http://192.168.1.4:7077/v1', 'http://172.20.0.1/v1', 'http://localhost:7077/v1', 'http://[::1]:7077/v1', 'http://169.254.1.1/v1']) assert.doesNotThrow(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: ok }), ok);
  for (const bad of ['https://api.example.com/v1', 'http://8.8.8.8/v1', 'http://judge-box.lan:7077/v1', 'http://172.32.0.1/v1']) assert.throws(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: bad }), /local_judge_host_not_local/, bad);
  assert.doesNotThrow(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://judge-box.lan:7077/v1', UEFN_PLAYTEST_LOCAL_JUDGE_HOSTS: 'judge-box.lan' }));
  assert.throws(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'file:///etc/passwd' }), /local_judge_url_invalid/);
  assert.throws(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://u:p@127.0.0.1/v1' }), /local_judge_url_invalid/);
});

test('listing gate: only a direct inference server listing the pinned model is accepted', () => {
  assert.equal(refuseBackendListing({ data: [DIRECT_CARD] }, new Headers(), 'qwen3.8-27b', {}), null);
  assert.equal(refuseBackendListing({ data: [{ id: 'qwen3.8-27b', owned_by: 'llamacpp' }] }, new Headers(), 'qwen3.8-27b', {}), null);
  // The :7077 model-manager style listing is a gateway, even when the pinned card says routes_offbox:false.
  assert.equal(refuseBackendListing({ data: [GATEWAY_LOCAL_CARD] }, new Headers(), 'qwen3.8-27b', {}), 'gateway_listing');
  assert.equal(refuseBackendListing({ data: [DIRECT_CARD, GATEWAY_OFFBOX_CARD] }, new Headers(), 'qwen3.8-27b', {}), 'gateway_listing');
  assert.equal(refuseBackendListing({ data: [{ ...DIRECT_CARD, owned_by: 'alias' }] }, new Headers(), 'qwen3.8-27b', {}), 'gateway_listing');
  assert.equal(refuseBackendListing({ data: [DIRECT_CARD] }, new Headers({ 'x-sb-gateway': '1' }), 'qwen3.8-27b', {}), 'gateway_listing');
  assert.equal(refuseBackendListing({ data: [{ id: 'other', owned_by: 'vllm' }] }, new Headers(), 'qwen3.8-27b', {}), 'model_not_listed');
  assert.equal(refuseBackendListing({ data: [{ id: 'qwen3.8-27b', owned_by: 'openai' }] }, new Headers(), 'qwen3.8-27b', {}), 'not_a_direct_backend');
  assert.equal(refuseBackendListing({ data: [{ id: 'qwen3.8-27b', owned_by: 'my-server' }] }, new Headers(), 'qwen3.8-27b', { UEFN_PLAYTEST_LOCAL_JUDGE_BACKENDS: 'my-server' }), null);
  assert.equal(refuseBackendListing({ nope: 1 }, new Headers(), 'qwen3.8-27b', {}), 'listing_invalid');
});

test('gateway listing refused before a frame is sent; response provenance checked', async () => {
  let gw = fakeGateway({ cards: [GATEWAY_LOCAL_CARD, GATEWAY_OFFBOX_CARD], content: answerJson(GOOD) });
  await assert.rejects(new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: { sign: QUESTIONS.sign } }), /gateway_listing/);
  assert.equal(gw.calls.filter(c => c.url.endsWith('/chat/completions')).length, 0);
  gw = fakeGateway({ content: answerJson(GOOD), served: null });
  await assert.rejects(new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: { sign: QUESTIONS.sign } }), /provenance_missing/);
  gw = fakeGateway({ content: answerJson(GOOD), served: 'qwen3.6-vl' });
  await assert.rejects(new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: { sign: QUESTIONS.sign } }), /served_by_other_model/);
  gw = fakeGateway({ content: answerJson(GOOD), headers: { 'x-sb-backend-used': 'alibaba/qwen-vl' } });
  await assert.rejects(new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: { sign: QUESTIONS.sign } }), /served_by_other_backend/);
  gw = fakeGateway({ content: answerJson(GOOD), headers: { 'x-sb-backend-used': 'qwen3.8-27b', 'x-sb-resolved-fallback-reason': 'backend_down' } });
  await assert.rejects(new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: { sign: QUESTIONS.sign } }), /gateway_fallback/);
});

// Real HTTP fixtures: every request body is recorded, so we can assert no image reached any upstream.
async function upstream(handler) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => { seen.push({ method: req.method, url: req.url, body }); handler(req, res, body); });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise(r => server.close(r)) };
}
const IMAGE_B64 = png.toString('base64');
const realImg = [{ id: 'frame', role: 'current', format: 'png', data_base64: IMAGE_B64 }];

test('backend down: refused, and no upstream ever receives the image', async () => {
  const gateway = await upstream((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
  // A closed port stands in for the stopped direct backend; the gateway fixture is a separate
  // upstream that must never be used as a fallback.
  const dead = await upstream(() => {}); const deadUrl = dead.url; await dead.close();
  const judge = new LocalVisualJudge({ env: pinned(deadUrl), timeoutMs: 2000 });
  await assert.rejects(judge.review({ images: realImg, questions: { sign: QUESTIONS.sign } }), /local_judge_unreachable/);
  assert.equal(gateway.seen.length, 0, 'no fallback upstream contacted');
  assert.equal(dead.seen.some(r => r.body.includes(IMAGE_B64)), false);
  await gateway.close();
});

test('gateway-style upstream: refused at the listing, the image is never sent', async () => {
  const gw = await upstream((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'x-sb-backend-used': 'qwen3.8-27b' });
    res.end(JSON.stringify(req.url.endsWith('/models') ? { data: [GATEWAY_LOCAL_CARD, GATEWAY_OFFBOX_CARD] } : { model: 'qwen3.8-27b', choices: [{ message: { content: answerJson(GOOD) } }] }));
  });
  const judge = new LocalVisualJudge({ env: pinned(gw.url) });
  await assert.rejects(judge.review({ images: realImg, questions: { sign: QUESTIONS.sign } }), /gateway_listing/);
  assert.deepEqual(gw.seen.map(r => r.url), ['/v1/models']);
  assert.equal(gw.seen.some(r => r.body.includes(IMAGE_B64)), false);
  await gw.close();
});

test('direct vLLM-style upstream: accepted, image sent once to that backend only', async () => {
  const be = await upstream((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url.endsWith('/models') ? { object: 'list', data: [DIRECT_CARD] } : { model: 'qwen3.8-27b', choices: [{ message: { content: answerJson({ sign: { p_yes: 0.9 } }) } }] }));
  });
  const r = await new LocalVisualJudge({ env: pinned(be.url) }).review({ images: realImg, questions: { sign: QUESTIONS.sign } });
  assert.equal(r.status, 'reviewed'); assert.equal(r.served_backend, 'direct:qwen3.8-27b');
  assert.equal(be.seen.filter(x => x.body.includes(IMAGE_B64)).length, 1);
  await be.close();
});

// ---------- item 3: advisory, strict ----------
test('valid answers are reported exactly, uncalibrated and advisory, with thinking off', async () => {
  const gw = fakeGateway({ content: answerJson(GOOD) });
  const result = await new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl }).review({ images: IMG, questions: QUESTIONS, box_gates: { sign_box: { presence: 'sign' } } });
  assert.equal(result.status, 'reviewed');
  assert.equal(result.calibrated, false); assert.equal(result.advisory, true);
  assert.equal(result.served_backend, 'direct:qwen3.8-27b');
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

function harness(answerFor, env = LOCAL_ENV) {
  const calls = [], uploads = [], order = [];
  let revision = 0;
  const id = `fixture-${randomUUID()}`;
  const hosted = {
    call: async (name, args) => {
      calls.push({ name, args });
      if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
      if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
      if (name === 'playtest_run_update') { if (args.lifecycle && args.lifecycle !== 'running') { terminal = true; order.push(`terminal:${args.lifecycle}`); } return { run: { revision: ++revision } }; }
      if (name === 'visual_review') throw new Error('hosted visual_review must not be called in local mode');
      return { status: 'ok' };
    },
    // Models the hosted evidence route: a finished (terminal) run refuses evidence with 409.
    upload: async (scope, value) => {
      if (terminal) throw new Error('evidence_upload_http_409');
      uploads.push({ ...value, scope }); order.push(`upload:${value.kind}:${value.filename}`);
      return { revision: ++revision, evidence: { id: `e${uploads.length}`, kind: value.kind, bytes: value.bytes.length } };
    },
  };
  let terminal = false;
  const judged = [];
  const localJudge = { assertLocalModel: async () => {}, review: async payload => { judged.push(payload); return answerFor(payload, judged.length); } };
  const deps = { env, hosted: withProjectScope(hosted), localJudge, evidence: { resolve: () => null }, capture: async () => frame(), bridge: async () => { throw new Error('no input in local mode'); } };
  return { id, calls, uploads, order, judged, deps };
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

test('local-only (UEFN_PLAYTEST_LOCAL_MEDIA_ONLY=1): answers never drive rules, input or PASS; all media stays local; receipts are advisory', async () => {
  const h = harness(allYes, { ...LOCAL_ENV, UEFN_PLAYTEST_LOCAL_MEDIA_ONLY: '1' });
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
  assert.equal(create.args.metadata.judge, 'local'); assert.equal(create.args.metadata.media, 'retained_locally'); assert.equal(create.args.metadata.screenshots, 'local'); assert.equal(create.args.metadata.judge_calibrated, false);
  const sent = JSON.stringify(h.calls.filter(c => c.name === 'playtest_run_update').map(c => c.args));
  assert.equal(sent.includes(png.toString('base64')), false, 'no image bytes in hosted updates');
  const obs = JSON.parse(await readFile(join(directory, started.run_id, '0001-observation.json'), 'utf8'));
  assert.equal(obs.calibrated, false); assert.equal(obs.advisory, true);
  assert.deepEqual(obs.checks_run, Object.keys(h.judged[0].questions));
});

test('VISL-560: a local-judge run with a hosted connection uploads exactly its selected frames, before terminal', async () => {
  const h = harness(allYes);
  const attachment = join(directory, 'attach.log'); await writeFile(attachment, 'local log line');
  const started = await runPlaytest({ project_id: 'p', scenario: SCENARIO, limits: { max_steps: 3, max_seconds: 5, settle_ms: 0 }, attachments: [{ path: attachment, kind: 'client_log' }] }, h.deps);
  const done = await completed(started.run_id);
  assert.equal(done.state, 'completed', done.reason); assert.equal(h.judged.length, 3, 'inference stays local');
  // Selected frames: start (step 1) and final; never the per-step judged images.
  assert.deepEqual(h.uploads.map(u => u.filename), ['0001-start.png', '0003-final.png']);
  assert.ok(h.uploads.every(u => u.kind === 'screenshot' && u.scope.project_id === 'p' && u.scope.run_id === started.run_id && u.scope.captured_at));
  // Uploads are committed before the terminal update; a finished run would 409.
  assert.deepEqual(h.order, ['upload:screenshot:0001-start.png', 'upload:screenshot:0003-final.png', 'terminal:completed']);
  assert.deepEqual(done.evidence_warnings, []);
  const hostedIds = done.evidence.filter(e => !String(e.id).startsWith('local:')).map(e => e.id);
  assert.deepEqual(hostedIds, ['e1', 'e2']);
  // Logs, attachments and receipts stay local.
  assert.ok(done.evidence.filter(e => e.retained === 'local').length >= 1);
  assert.ok(done.evidence.filter(e => e.retained === 'local').every(e => e.kind !== 'screenshot'));
  const create = h.calls.find(c => c.name === 'playtest_run_create');
  assert.equal(create.args.metadata.screenshots, 'run_evidence');
  const report = h.calls.findIndex(c => c.name === 'playtest_report_generate');
  assert.ok(report > h.calls.findIndex(c => c.name === 'playtest_run_update' && c.args.lifecycle && c.args.lifecycle !== 'running'), 'report after terminal, screenshots already committed');
});

test('VISL-560: a refused screenshot upload (finished run: 409) is not retried and fails the run like hosted runs', async () => {
  const h = harness(allYes);
  let attempts = 0;
  h.deps.hosted.upload = async () => { attempts++; throw new Error('evidence_upload_http_409'); };
  const started = await runPlaytest({ project_id: 'p', scenario: SCENARIO, limits: { max_steps: 2, max_seconds: 5, settle_ms: 0 }, report: false }, h.deps);
  const done = await completed(started.run_id);
  assert.equal(done.state, 'failed'); assert.match(done.reason, /evidence_upload_http_409/);
  assert.equal(attempts, 1, 'the consumed frame is not re-sent');
});

test('UEFN_PLAYTEST_LOCAL_MEDIA_ONLY: malformed values refuse before capture or run create', async () => {
  const h = harness(allYes, { ...LOCAL_ENV, UEFN_PLAYTEST_LOCAL_MEDIA_ONLY: 'maybe' });
  await assert.rejects(runPlaytest({ project_id: 'p', scenario: SCENARIO, limits: { max_steps: 1, max_seconds: 2, settle_ms: 0 } }, h.deps), /invalid_UEFN_PLAYTEST_LOCAL_MEDIA_ONLY/);
  assert.equal(h.calls.length, 0);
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
  assert.ok(h.uploads.every(u => u.kind === 'screenshot'), 'only selected frames leave the client');
});

test('local: requested named checks are reported unsupported, not dropped (scenario run)', async () => {
  const h = harness(payload => ({ ...allYes(payload), checks_unsupported: payload.checks }));
  const started = await runPlaytest({ project_id: 'p', scenario: SCENARIO, checks: ['layout'], limits: { max_steps: 1, max_seconds: 5, settle_ms: 0 }, report: false }, h.deps);
  const done = await completed(started.run_id);
  assert.deepEqual(h.judged[0].checks, ['layout'], 'local judge receives the requested named checks');
  assert.deepEqual(done.checks_unsupported, ['layout']);
  assert.deepEqual(h.calls.find(c => c.name === 'playtest_run_create').args.metadata.checks_unsupported, ['layout']);
  const obs = JSON.parse(await readFile(join(directory, started.run_id, '0001-observation.json'), 'utf8'));
  assert.deepEqual(obs.checks_unsupported, ['layout']);
});

test('hosted: scenario runs still send an empty checks list (unchanged)', async () => {
  const calls = []; let revision = 0; const id = `fixture-${randomUUID()}`;
  const hosted = { call: async (name, args) => {
    calls.push({ name, args });
    if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
    if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
    if (name === 'playtest_run_update') return { run: { revision: ++revision } };
    if (name === 'visual_review') return { status: 'reviewed', model: 'jev-1.14.0', observations: [], answers: Object.fromEntries(Object.entries(args.questions).map(([q, v]) => [q, v.type === 'box' ? { type: 'box', box: null } : { type: 'noul', noul: 0.01 }])) };
    return { status: 'ok' };
  }, upload: async () => ({ revision: ++revision, evidence: { id: 'e' } }) };
  const started = await runPlaytest({ project_id: 'p', scenario: SCENARIO, checks: ['layout'], limits: { max_steps: 1, max_seconds: 5, settle_ms: 0 }, report: false }, { env: {}, hosted: withProjectScope(hosted), evidence: { resolve: () => null }, capture: async () => frame() });
  await completed(started.run_id);
  const review = calls.find(c => c.name === 'visual_review');
  assert.deepEqual(review.args.checks, []);
  assert.equal(Object.hasOwn(calls.find(c => c.name === 'playtest_run_create').args.metadata, 'checks_unsupported'), false);
});

test('playtestJudge defaults to hosted visual_review', async () => {
  const seen = [];
  const j = playtestJudge({ call: async name => { seen.push(name); return {}; } }, { env: {} });
  assert.equal(j.kind, 'hosted'); await j.review({}); assert.deepEqual(seen, ['visual_review']);
});

// ---------- round 3: operator pin is the authorization; fresh probe every run ----------
const PIN_SCENARIO = { name: 'Pin check', initial: 's', states: { s: { questions: { road: { type: 'noul', instructions: 'Is road visible in @image:frame?' } }, rules: [{ when: { question: 'road', gte: 0 }, outcome: 'OBSERVED' }] } } };
async function directBackend() {
  return upstream((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    const answers = { road: { p_yes: 0.9 }, runner_login: { p_yes: 0.01 }, runner_disconnect: { p_yes: 0.01 } };
    res.end(JSON.stringify(req.url.endsWith('/models') ? { object: 'list', data: [DIRECT_CARD] } : { model: 'qwen3.8-27b', choices: [{ message: { content: answerJson(answers) } }] }));
  });
}
function countingDeps(envVars) {
  const counts = { capture: 0, run_create: 0 };
  let revision = 0; const id = `pin-${randomUUID()}`;
  const hosted = { call: async name => {
    if (name === 'playtest_run_create') { counts.run_create++; return { run: { run_id: id, lifecycle: 'queued', revision } }; }
    if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
    if (name === 'playtest_run_update') return { run: { revision: ++revision } };
    if (name === 'visual_review') throw new Error('hosted visual_review must not be called');
    return {};
  }, upload: async () => { throw new Error('no uploads in local-only mode'); } };
  return { counts, deps: { env: { UEFN_PLAYTEST_JUDGE: 'local', UEFN_PLAYTEST_LOCAL_MEDIA_ONLY: '1', ...envVars }, hosted: withProjectScope(hosted), evidence: { resolve: () => null }, capture: async () => { counts.capture++; return frame(); } } };
}
const PIN_ARGS = { project_id: 'p', scenario: PIN_SCENARIO, mode: 'observe', limits: { max_steps: 1, max_seconds: 10, settle_ms: 0 }, report: false };

test('round3 (a): unpinned URL is refused before capture and run create; no image sent', async () => {
  const be = await directBackend();
  const { counts, deps } = countingDeps({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: be.url });
  await assert.rejects(runPlaytest({ ...PIN_ARGS }, deps), /local_judge_route_not_pinned:not_pinned/);
  assert.deepEqual(counts, { capture: 0, run_create: 0 });
  assert.equal(be.seen.length, 0, 'not even a probe without a pin');
  assert.equal(be.seen.some(r => r.body.includes(IMAGE_B64)), false);
  const r2 = countingDeps({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: be.url });
  await assert.rejects(reviewScene({ project_id: 'p', questions: { road: PIN_SCENARIO.states.s.questions.road } }, r2.deps), /local_judge_route_not_pinned/);
  assert.equal(r2.counts.capture, 0);
  await be.close();
});

test('round3 (b): pinned mismatch (pin :8205, URL :8206) is refused', async () => {
  const { counts, deps } = countingDeps({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://127.0.0.1:8206/v1', UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL: 'http://127.0.0.1:8205/v1' });
  await assert.rejects(runPlaytest({ ...PIN_ARGS }, deps), /local_judge_route_not_pinned:pin_mismatch/);
  assert.deepEqual(counts, { capture: 0, run_create: 0 });
  await assert.rejects(new LocalVisualJudge({ env: { UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://127.0.0.1:8206/v1/', UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL: 'http://127.0.0.1:8205/v1' } }).assertLocalModel(), /pin_mismatch/);
});

test('round3 (c): backend down AFTER a prior successful run: next run refused before capture and run create, no image', async () => {
  const be = await directBackend();
  const first = countingDeps(pinned(be.url));
  const ok = await runPlaytest({ ...PIN_ARGS }, first.deps);
  const done = await completed(ok.run_id);
  assert.equal(done.outcome, 'OBSERVED');
  assert.deepEqual(first.counts, { capture: 1, run_create: 1 });
  assert.equal(be.seen.filter(r => r.body.includes(IMAGE_B64)).length, 1, 'first run sent its one frame to the pinned backend');
  const before = be.seen.length;
  await be.close();                                    // backend goes down
  const second = countingDeps(pinned(be.url));
  await assert.rejects(runPlaytest({ ...PIN_ARGS }, second.deps), /local_judge_unreachable/);
  assert.deepEqual(second.counts, { capture: 0, run_create: 0 }, 'no capture and no hosted run for the second run');
  assert.equal(be.seen.length, before, 'nothing reached the closed backend');
  // review_scene path too: fresh probe each call, refused before capture
  const third = countingDeps(pinned(be.url));
  await assert.rejects(reviewScene({ project_id: 'p', questions: { road: PIN_SCENARIO.states.s.questions.road } }, third.deps), /local_judge_unreachable/);
  assert.equal(third.counts.capture, 0);
});

test('round3 (d): pinned route + direct listing is accepted; listing checks remain supplemental refusals', async () => {
  const be = await directBackend();
  const r = await new LocalVisualJudge({ env: pinned(be.url + '/') }).review({ images: realImg, questions: { road: PIN_SCENARIO.states.s.questions.road } });
  assert.equal(r.status, 'reviewed'); assert.equal(r.served_backend, 'direct:qwen3.8-27b');
  await be.close();
  // a pinned URL that turns out to be a router is still refused (supplemental check), never authorized by metadata
  const gw = await upstream((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ ...DIRECT_CARD, routes_offbox: false }] })); });
  await assert.rejects(new LocalVisualJudge({ env: pinned(gw.url) }).assertLocalModel(), /local_judge_supplemental_refused:gateway_listing/);
  await gw.close();
});

// ---------- opt-in local control benchmark (UEFN_PLAYTEST_LOCAL_CONTROL_BENCHMARK=1) ----------
async function completedSlow(run_id) {
  for (let i = 0; i < 400; i++) { const s = await playtestStatus({ run_id }); if (s.state !== 'running') return s; await new Promise(r => setTimeout(r, 50)); }
  throw new Error('run did not finish');
}
const BENCH_ENV = { UEFN_PLAYTEST_JUDGE: 'local', UEFN_PLAYTEST_LOCAL_CONTROL_BENCHMARK: '1' };
const MOVE = { name: 'Move once', initial: 'go', states: {
  go: { questions: { lane: { type: 'noul', instructions: 'Is the lane ahead in @image:frame?' }, done: { type: 'noul', instructions: 'Is the goal reached in @image:frame?' } },
    rules: [{ when: { question: 'done', gte: 0.8 }, action: { type: 'stop' } }, { when: { question: 'lane', gte: 0.8 }, action: { type: 'hold', key: 'w', ms: 800 }, next: 'after' }] },
  after: { questions: { lane: { type: 'noul', instructions: 'Is the lane ahead in @image:frame?' } }, rules: [{ when: { question: 'lane', gte: 0 }, outcome: 'OBSERVED' }] },
} };
const geo = img => ({ image: img, png: img, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at: new Date().toISOString(), width: 280, height: 280, roi: [0, 0, 280, 280], origin: [0, 0], scale: 1, sha256: createHash('sha256').update(img).digest('hex'), shot: `shot-${randomUUID()}`, window: { hwnd: '42', pid: 99, process_started: 'fixture-start', rect: [0, 0, 280, 280] } } });
const benchAnswers = (vals = {}) => payload => ({ status: 'reviewed', model: 'local:qwen3.8-27b', served_backend: 'direct:qwen3.8-27b', calibrated: false, advisory: true, checks_run: Object.keys(payload.questions), checks_unsupported: [], invalid: [],
  answers: Object.fromEntries(Object.keys(payload.questions).map(id => [id, { type: 'noul', noul: id.startsWith('runner_') ? 0.01 : (vals[id] ?? 0.99) }])) });
function benchHarness(answerFor, { judgeDelayMs = 0, recaptureImage = null } = {}) {
  const h = harness(answerFor); const inputs = []; let captures = 0;
  h.deps.env = BENCH_ENV;
  h.deps.localJudge = { assertLocalModel: async () => {}, review: async payload => { h.judged.push(payload); if (judgeDelayMs) await new Promise(r => setTimeout(r, judgeDelayMs)); return answerFor(payload, h.judged.length); } };
  h.deps.capture = async () => { captures++; return geo(captures === 2 && recaptureImage ? recaptureImage : png); };
  h.deps.bridge = async req => { if (req.cmd === 'ping') return { capabilities: { window_input: true } }; inputs.push(req); return { ok: true, window: req.window }; };
  return { ...h, inputs, captures: () => captures };
}
const BENCH_ARGS = { project_id: 'p', mode: 'control', scenario: MOVE, limits: { max_steps: 3, max_seconds: 15, settle_ms: 0 }, report: false };

test('benchmark: without the flag, local control stays refused before capture or run creation', async () => {
  const h = benchHarness(benchAnswers()); h.deps.env = LOCAL_ENV;
  await assert.rejects(runPlaytest(BENCH_ARGS, h.deps), /local_judge_observe_only/);
  assert.equal(h.calls.length, 0); assert.equal(h.captures(), 0); assert.equal(h.inputs.length, 0);
});

test('benchmark: flag set but route unpinned or mismatched is refused before capture or run creation', async () => {
  for (const extra of [{ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://127.0.0.1:8205/v1' }, { UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://127.0.0.1:8206/v1', UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL: 'http://127.0.0.1:8205/v1' }]) {
    const h = benchHarness(benchAnswers()); h.deps.env = { ...BENCH_ENV, ...extra }; delete h.deps.localJudge;
    await assert.rejects(runPlaytest(BENCH_ARGS, h.deps), /local_judge_route_not_pinned/);
    assert.equal(h.calls.length, 0); assert.equal(h.captures(), 0);
  }
});

test('benchmark: every control-runner action/key is accepted in local control (key e, key enter); no separate benchmark list', async () => {
  for (const key of ['e', 'enter']) {
    const h = benchHarness(benchAnswers({ done: 0.01 }));
    const scenario = structuredClone(MOVE); scenario.states.go.rules[1].action = { type: 'key', key };
    const st = await runPlaytest({ ...BENCH_ARGS, scenario }, h.deps); const done = await completedSlow(st.run_id);
    assert.equal(done.outcome, 'OBSERVED', `${key}: ${done.reason}`); assert.equal(h.inputs.length, 1);
    assert.deepEqual(h.inputs[0].action, { type: 'key', key });
  }
});

test('benchmark: flag + pin allows control; one bounded action dispatched with hosted-identical guards and per-step timings', async () => {
  const h = benchHarness(benchAnswers({ done: 0.01 }));
  // Local-only mode (VISL-560 opt-out): nothing, screenshots included, leaves the client.
  h.deps.env = { ...h.deps.env, UEFN_PLAYTEST_LOCAL_MEDIA_ONLY: '1' };
  const st = await runPlaytest(BENCH_ARGS, h.deps); const done = await completedSlow(st.run_id);
  assert.equal(done.outcome, 'OBSERVED'); assert.equal(done.inputs, 1); assert.equal(h.inputs.length, 1);
  const [req] = h.inputs;
  assert.equal(req.cmd, 'window_input'); assert.equal(req.max_age_ms, 3000); assert.deepEqual(req.action, { type: 'hold', key: 'w', ms: 800 });
  assert.deepEqual(req.window, { hwnd: '42', pid: 99, process_started: 'fixture-start' });
  assert.equal(done.benchmark, true); assert.equal(done.step_timings.length, 1);
  for (const k of ['model_decision_ms', 'pre_press_ms', 'recapture_ms', 'input_ms']) assert.equal(Number.isFinite(done.step_timings[0][k]), true, k);
  const meta = h.calls.find(c => c.name === 'playtest_run_create').args.metadata;
  assert.equal(meta.judge, 'local'); assert.equal(meta.benchmark, true); assert.equal(meta.judge_advisory, false); assert.equal(meta.judge_calibrated, false);
  assert.equal(h.uploads.length, 0, 'media stays local in local-only mode');
});

test('benchmark: slow local judgment takes ONE exact-frame recapture, then dispatches (recapture timed)', async () => {
  const h = benchHarness(benchAnswers({ done: 0.01 }), { judgeDelayMs: 3100 });
  const st = await runPlaytest(BENCH_ARGS, h.deps); const done = await completedSlow(st.run_id);
  assert.equal(done.inputs, 1, done.reason); assert.equal(h.captures() >= 2, true);
  assert.equal(done.step_timings[0].recapture_ms >= 0, true); assert.equal(done.step_timings[0].model_decision_ms >= 3000, true);
});

test('benchmark: slow judgment with a CHANGED recaptured frame stops before input', async () => {
  const h = benchHarness(benchAnswers({ done: 0.01 }), { judgeDelayMs: 3100, recaptureImage: Buffer.concat([png, Buffer.from([1])]) });
  const st = await runPlaytest(BENCH_ARGS, h.deps); const done = await completedSlow(st.run_id);
  assert.equal(done.reason, 'input_recapture_image_changed'); assert.equal(done.inputs, 0); assert.equal(h.inputs.length, 0);
  const t = done.step_timings.at(-1);
  assert.equal(t.phase, 'pre_press'); assert.equal(t.reason, 'input_recapture_image_changed'); assert.equal(t.input_ms, 0);
  for (const k of ['model_decision_ms', 'pre_press_ms', 'recapture_ms']) assert.equal(Number.isFinite(t[k]), true, k);
  assert.equal(t.model_decision_ms >= 3000, true);
});

test('benchmark: local judge timeout stops before input', async () => {
  const h = benchHarness(benchAnswers()); h.deps.localJudge.review = async () => { throw new Error('local_judge_unreachable'); };
  const st = await runPlaytest(BENCH_ARGS, h.deps); const done = await completedSlow(st.run_id);
  assert.equal(done.outcome, 'ERROR'); assert.equal(done.inputs, 0); assert.equal(h.inputs.length, 0);
  assert.deepEqual(Object.keys(done.step_timings[0]).sort(), ['model_decision_ms', 'phase', 'reason', 'step']);
  assert.equal(done.step_timings[0].phase, 'model'); assert.match(done.step_timings[0].reason, /local_judge_unreachable/);
});

test('benchmark: invalid local answer goes to CONTROLLER_REVIEW with no input', async () => {
  const h = benchHarness(payload => ({ status: 'review', reason: 'local_answers_invalid', answers: null, invalid: [{ id: 'lane', reason: 'out_of_range' }], checks_run: Object.keys(payload.questions), checks_unsupported: [] }));
  const st = await runPlaytest(BENCH_ARGS, h.deps); const done = await completedSlow(st.run_id);
  assert.equal(done.outcome, 'CONTROLLER_REVIEW'); assert.match(done.reason, /lane=out_of_range/); assert.equal(h.inputs.length, 0);
  assert.equal(done.step_timings[0].phase, 'validation'); assert.equal(Number.isFinite(done.step_timings[0].model_decision_ms), true);
});

test("benchmark: a 'stop' choice ends the run before any input", async () => {
  const h = benchHarness(benchAnswers({ done: 0.95 }));
  const st = await runPlaytest(BENCH_ARGS, h.deps); const done = await completedSlow(st.run_id);
  assert.equal(done.outcome, 'STOPPED'); assert.equal(done.reason, 'benchmark_stop'); assert.equal(done.inputs, 0); assert.equal(h.inputs.length, 0);
  assert.equal(done.step_timings[0].action, 'stop');
});

test('benchmark scope: a LAN (authenticated) caller proceeds to a press (owner ruling)', async () => {
  const h = benchHarness(benchAnswers({ done: 0.01 }));
  const caller = { uid: 'lan-member', token: 'inert' };
  const st = await runWithCaller(caller, () => runPlaytest(BENCH_ARGS, h.deps));
  const done = await runWithCaller(caller, () => completedSlow(st.run_id));
  assert.equal(done.outcome, 'OBSERVED', done.reason); assert.equal(h.inputs.length, 1);
  assert.deepEqual(h.inputs[0].window, { hwnd: '42', pid: 99, process_started: 'fixture-start' });
});

test('benchmark scope: editor relay and non-Fortnite source are refused before probe, capture or run create', async () => {
  for (const [label, run] of [
    ['editor relay', (h) => runPlaytest(BENCH_ARGS, { ...h.deps, editorBinding: { pid: 99, project_dir: 'C:/P' } })],
    ['uefn source', (h) => runPlaytest({ ...BENCH_ARGS, source: 'uefn' }, h.deps)],
    ['stream source', (h) => runPlaytest({ ...BENCH_ARGS, source: 'usb-card' }, h.deps)],
  ]) {
    const h = benchHarness(benchAnswers()); let probes = 0;
    h.deps.localJudge.assertLocalModel = async () => { probes++; };
    await assert.rejects(run(h), /local_control_benchmark_(not_on_editor_relay|requires_fortnite_source)/, label);
    assert.equal(probes, 0, label); assert.equal(h.captures(), 0, label); assert.equal(h.calls.filter(c => c.name === 'playtest_run_create').length, 0, label);
  }
});

test("stop action is benchmark-only: a hosted control scenario using 'stop' is refused before run create", async () => {
  const calls = [];
  const hosted = { call: async (name) => { calls.push(name); return { run: { run_id: `fixture-${randomUUID()}`, lifecycle: 'queued', revision: 0 } }; }, upload: async () => ({}) };
  await assert.rejects(runPlaytest(BENCH_ARGS, { env: {}, hosted, evidence: { resolve: () => null }, capture: async () => geo(png), bridge: async () => ({ capabilities: { window_input: true } }) }), /stop_action_is_benchmark_only/);
  assert.equal(calls.includes('playtest_run_create'), false);
});

test('benchmark integration: REAL LocalVisualJudge over a pinned loopback vLLM-style fixture drives one bounded action', async () => {
  const seen = [];
  const server = createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url.endsWith('/models')) return res.end(JSON.stringify({ object: 'list', data: [DIRECT_CARD] }));
      const ids = [...body.matchAll(/- \\"([a-z_]+)\\" \(yes\/no\)/g)].map(m => m[1]);
      const answers = Object.fromEntries(ids.map(id => [id, { p_yes: id.startsWith('runner_') ? 0.01 : id === 'done' ? 0.02 : 0.97 }]));
      res.end(JSON.stringify({ model: 'qwen3.8-27b', choices: [{ message: { content: JSON.stringify({ answers }) } }] }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  try {
    const h = benchHarness(benchAnswers()); delete h.deps.localJudge;
    h.deps.env = { ...BENCH_ENV, UEFN_PLAYTEST_LOCAL_JUDGE_URL: url, UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL: url };
    const st = await runPlaytest(BENCH_ARGS, h.deps); const done = await completedSlow(st.run_id);
    assert.equal(done.outcome, 'OBSERVED', done.reason); assert.equal(done.inputs, 1); assert.equal(h.inputs.length, 1);
    assert.deepEqual(h.inputs[0].action, { type: 'hold', key: 'w', ms: 800 });
    const chats = seen.filter(r => r.url.endsWith('/chat/completions'));
    assert.equal(chats.length, 2, 'one inference per judged frame (go, after)');
    assert.equal(chats.every(r => r.body.includes(png.toString('base64'))), true, 'each chat carries the frame');
    assert.equal(seen.filter(r => r.url.endsWith('/models')).length >= 3, true, 'run-start probe plus per-frame probes');
    assert.equal(seen.every(r => r.url.startsWith('/v1/')), true);
    assert.equal(Number.isFinite(done.step_timings[0].probe_ms) && Number.isFinite(done.step_timings[0].model_request_ms), true);
  } finally { await new Promise(r => server.close(r)); }
});

test('benchmark timings: a THROWING recapture keeps its measured recapture_ms and stops before input', async () => {
  const h = benchHarness(benchAnswers({ done: 0.01 }), { judgeDelayMs: 3100 });
  let n = 0; h.deps.capture = async () => { n++; if (n === 2) { await new Promise(r => setTimeout(r, 80)); throw new Error('capture_window_lost'); } return geo(png); };
  const st = await runPlaytest(BENCH_ARGS, h.deps); const done = await completedSlow(st.run_id);
  assert.equal(done.inputs, 0); assert.equal(h.inputs.length, 0); assert.match(done.reason || '', /capture_window_lost/);
  const t = done.step_timings.at(-1);
  assert.equal(t.phase, 'pre_press'); assert.match(t.reason, /capture_window_lost/);
  assert.equal(t.recapture_ms >= 75 && t.recapture_ms < 1000, true, `recapture_ms=${t.recapture_ms}`);
  assert.equal(t.pre_press_ms < 75, true, `pre_press_ms=${t.pre_press_ms} must exclude the recapture`);
});

test('benchmark timings: a hosted stop after judging and before the recapture records the attempted step', async () => {
  const h = benchHarness(benchAnswers({ done: 0.01 }), { judgeDelayMs: 3100 });
  const call = h.deps.hosted.call;
  h.deps.hosted.call = async (name, args) => (name === 'playtest_run_get' && h.judged.length >= 1) ? { run: { lifecycle: 'running', revision: 0, stop_requested: true } } : call(name, args);
  const st = await runPlaytest(BENCH_ARGS, h.deps); const done = await completedSlow(st.run_id);
  assert.equal(done.outcome, 'STOPPED'); assert.equal(done.reason, 'hosted_stop'); assert.equal(done.inputs, 0); assert.equal(h.inputs.length, 0);
  assert.equal(done.step_timings.length > 0, true);
  const t = done.step_timings.at(-1);
  assert.equal(t.reason, 'hosted_stop'); assert.equal(t.phase, 'pre_press'); assert.equal(t.model_decision_ms >= 3000, true); assert.equal(t.input_ms, 0);
});

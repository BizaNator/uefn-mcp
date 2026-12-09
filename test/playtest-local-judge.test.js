import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { LocalVisualJudge, refuseModelCard, shapeAnswer, parseJudgeJson, localJudgeConfig, playtestJudge } from '../src/playtest-local-judge.js';
import { reviewScene, runPlaytest } from '../src/playtest-runner.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
const frame = () => ({ image: png, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at: new Date().toISOString(), width: 280, height: 280, sha256: createHash('sha256').update(png).digest('hex'), shot: 'fixture', window: { hwnd: '42', pid: 99, process_started: 'fixture-start' } } });
const LOCAL_CARD = { id: 'qwen3.8-27b', available: true, routes_offbox: false, supports_vision: true, supports_tools: true };
const OFFBOX_CARD = { id: 'qwen3.6-vl', available: true, routes_offbox: true, offbox_tiers: ['alibaba'], supports_vision: true };
const env = (model = 'qwen3.8-27b') => ({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'http://gateway.test:7077/v1/', UEFN_PLAYTEST_LOCAL_JUDGE_MODEL: model });

function fakeGateway({ cards = [LOCAL_CARD, OFFBOX_CARD], content, served = 'qwen3.8-27b', status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/models')) return { ok: true, status: 200, json: async () => ({ data: cards }) };
    return { ok: status === 200, status, json: async () => ({ model: served, choices: [{ message: { content } }], usage: { prompt_tokens: 700, completion_tokens: 50 } }) };
  };
  return { calls, fetchImpl };
}

const QUESTIONS = {
  sign: { type: 'noul', instructions: 'Is the sign visible in @image:frame?' },
  view: { type: 'choice', instructions: 'Which state is @image:frame?', criteria: { world: 'World visible.', modal: 'A modal.', loading: 'Loading.' } },
  read: { type: 'score', instructions: 'How readable is the sign?', criteria: ['Unreadable', 'Partly', 'Fully'] },
  sign_box: { type: 'box', instructions: 'The sign in @image:frame.' },
};
const ANSWER = JSON.stringify({ answers: {
  sign: { p_yes: 0.92 },
  view: { probabilities: { world: 0.8, modal: 0.1, loading: 0.1 } },
  read: { probabilities: [0, 0, 1] },
  sign_box: { present: 0.9, box: { left: 0.1, top: 0.2, right: 0.3, bottom: 0.4 } },
} });

test('model card gate refuses off-box, unavailable and non-vision models', () => {
  assert.equal(refuseModelCard(LOCAL_CARD, 'qwen3.8-27b'), null);
  assert.equal(refuseModelCard(OFFBOX_CARD, 'qwen3.6-vl'), 'routes_offbox');
  assert.equal(refuseModelCard({ ...LOCAL_CARD, offbox_tiers: ['alibaba'] }, 'qwen3.8-27b'), 'routes_offbox');
  assert.equal(refuseModelCard({ ...LOCAL_CARD, routes_offbox: undefined }, 'qwen3.8-27b'), 'routes_offbox', 'missing flag is not local');
  assert.equal(refuseModelCard({ ...LOCAL_CARD, available: false, unavailable_reason: 'backend_down' }, 'qwen3.8-27b'), 'unavailable_backend_down');
  assert.equal(refuseModelCard({ ...LOCAL_CARD, supports_vision: false }, 'qwen3.8-27b'), 'no_vision');
  assert.equal(refuseModelCard(undefined, 'qwen3.8-27b'), 'model_not_listed');
});

test('local judge answers typed questions with thinking off and the pinned model', async () => {
  const gw = fakeGateway({ content: ANSWER });
  const judge = new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl });
  const result = await judge.review({ images: [{ id: 'frame', role: 'current', format: 'png', data_base64: png.toString('base64') }], questions: QUESTIONS, box_gates: { sign_box: { presence: 'sign' } } });
  assert.equal(result.status, 'reviewed');
  assert.equal(result.model, 'local:qwen3.8-27b');
  assert.equal(result.calibrated, false);
  assert.deepEqual(result.answers.sign, { type: 'noul', noul: 0.92 });
  assert.equal(result.answers.view.choice, 'world');
  assert.equal(result.answers.view.probabilities.world, 0.8);
  assert.equal(result.answers.read.score, 1);
  assert.deepEqual(result.answers.sign_box.box, { left: 0.1, top: 0.2, right: 0.3, bottom: 0.4 });
  const chat = gw.calls.find(c => c.url === 'http://gateway.test:7077/v1/chat/completions');
  assert.equal(chat.body.model, 'qwen3.8-27b');
  assert.deepEqual(chat.body.chat_template_kwargs, { enable_thinking: false });
  assert.equal(chat.body.temperature, 0);
  assert.match(chat.body.messages[1].content.find(p => p.type === 'image_url').image_url.url, /^data:image\/png;base64,/);
});

test('local judge refuses an off-box model before any frame is sent', async () => {
  const gw = fakeGateway({ content: ANSWER });
  const judge = new LocalVisualJudge({ env: env('qwen3.6-vl'), fetchImpl: gw.fetchImpl });
  await assert.rejects(judge.review({ images: [{ id: 'frame', format: 'png', data_base64: 'AA==' }], questions: { sign: QUESTIONS.sign } }), /local_judge_model_refused:routes_offbox/);
  assert.equal(gw.calls.filter(c => c.url.endsWith('/chat/completions')).length, 0);
});

test('local judge refuses a response served by another model', async () => {
  const gw = fakeGateway({ content: ANSWER, served: 'qwen3.6-vl' });
  const judge = new LocalVisualJudge({ env: env(), fetchImpl: gw.fetchImpl });
  await assert.rejects(judge.review({ images: [{ id: 'frame', format: 'png', data_base64: 'AA==' }], questions: { sign: QUESTIONS.sign } }), /served_by_other_model/);
});

test('unparseable output is an error, missing answers are omitted not invented', async () => {
  let judge = new LocalVisualJudge({ env: env(), fetchImpl: fakeGateway({ content: 'I think yes.' }).fetchImpl });
  const bad = await judge.review({ images: [{ id: 'frame', format: 'png', data_base64: 'AA==' }], questions: { sign: QUESTIONS.sign } });
  assert.equal(bad.status, 'error'); assert.equal(bad.answers, null);
  judge = new LocalVisualJudge({ env: env(), fetchImpl: fakeGateway({ content: '```json\n{"answers":{"sign":{"p_yes":0.1}}}\n```' }).fetchImpl });
  const partial = await judge.review({ images: [{ id: 'frame', format: 'png', data_base64: 'AA==' }], questions: { sign: QUESTIONS.sign, view: QUESTIONS.view } });
  assert.deepEqual(partial.answers, { sign: { type: 'noul', noul: 0.1 } });
  assert.deepEqual(partial.observations, [{ kind: 'unanswered_questions', questions: ['view'] }]);
});

test('box needs a presence noul and invalid geometry yields no box', async () => {
  const judge = new LocalVisualJudge({ env: env(), fetchImpl: fakeGateway({ content: ANSWER }).fetchImpl });
  await assert.rejects(judge.review({ images: [{ id: 'frame', format: 'png', data_base64: 'AA==' }], questions: { sign_box: QUESTIONS.sign_box } }), /box_requires_presence_noul/);
  assert.deepEqual(shapeAnswer(QUESTIONS.sign_box, { present: 0.4, box: { left: 0.5, top: 0.2, right: 0.3, bottom: 0.4 } }), { type: 'box', box: null, confidence: 0.4 });
  assert.equal(shapeAnswer(QUESTIONS.sign, { p_yes: 'yes' }), null);
  assert.equal(shapeAnswer(QUESTIONS.read, { probabilities: [1, 0] }), null, 'wrong rubric length');
  assert.equal(parseJudgeJson('<think>hmm {x}</think>{"answers":{}}').answers !== undefined, true);
});

test('named check packs without typed questions stay hosted-only', async () => {
  const judge = new LocalVisualJudge({ env: env(), fetchImpl: fakeGateway({ content: ANSWER }).fetchImpl });
  await assert.rejects(judge.review({ images: [{ id: 'frame', format: 'png', data_base64: 'AA==' }], checks: ['layout'] }), /check packs are hosted-only/);
});

test('config comes from env only and rejects non-http URLs', () => {
  assert.deepEqual(localJudgeConfig({}), { url: 'http://127.0.0.1:7077/v1', model: 'qwen3.8-27b' });
  assert.throws(() => localJudgeConfig({ UEFN_PLAYTEST_LOCAL_JUDGE_URL: 'file:///etc/passwd' }), /local_judge_url_invalid/);
  assert.throws(() => playtestJudge('jev-direct', {}), /invalid_playtest_judge/);
});

test('review_scene with judge=local never calls hosted visual_review', async () => {
  const hostedCalls = [];
  const localJudge = { assertLocalModel: async () => {}, review: async args => ({ status: 'reviewed', model: 'local:qwen3.8-27b', answers: { sign: { type: 'noul', noul: 0.9 } }, observations: [], seen: args.images.length }) };
  const result = await reviewScene({ project_id: 'p', judge: 'local', questions: { sign: QUESTIONS.sign } }, { capture: async () => frame(), hosted: { call: async name => { hostedCalls.push(name); return {}; } }, localJudge });
  assert.equal(result.model, 'local:qwen3.8-27b');
  assert.equal(result.seen, 1);
  assert.deepEqual(hostedCalls, []);
});

let directory, previous;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'local-judge-')); previous = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previous === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previous; await rm(directory, { recursive: true, force: true }); });

test('playtest with judge=local refuses before creating a run when the model is off-box', async () => {
  const hostedCalls = [];
  const localJudge = { assertLocalModel: async () => { throw new Error('local_judge_model_refused:routes_offbox'); }, review: async () => { throw new Error('must not judge'); } };
  await assert.rejects(runPlaytest({ project_id: 'p', judge: 'local', mode: 'observe', limits: { max_steps: 1, max_seconds: 1, settle_ms: 0 } }, { capture: async () => frame(), hosted: { call: async name => { hostedCalls.push(name); return {}; } }, localJudge, evidence: { resolve: () => null } }), /routes_offbox/);
  assert.equal(hostedCalls.includes('playtest_run_create'), false);
});

// Local visual judge for the playtest toolset (BMON-1646).
// Answers the same typed questions as hosted visual_review (noul/choice/score/box)
// with a local OpenAI-compatible vision model, so frames never leave the LAN.
// Code still decides every action; this module only produces observations.
//
// The endpoint and model come from the local environment only, never from tool
// arguments, so a hosted or LAN caller cannot point frames at another server:
//   UEFN_PLAYTEST_LOCAL_JUDGE_URL    default http://127.0.0.1:7077/v1
//   UEFN_PLAYTEST_LOCAL_JUDGE_MODEL  default qwen3.8-27b
// Before any frame is sent, the model card from GET /models must say
// available:true, routes_offbox:false, no offbox_tiers, and vision support.
// Anything else is refused (local_judge_model_refused:<reason>).

const DEFAULT_URL = 'http://127.0.0.1:7077/v1';
const DEFAULT_MODEL = 'qwen3.8-27b';
const MODEL_CHECK_TTL_MS = 60_000;
const MAX_IMAGES = 8;
const MAX_QUESTIONS = 64;
const plain = x => x && typeof x === 'object' && !Array.isArray(x);
const unit = x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
const clamp = x => Math.min(1, Math.max(0, Number(x)));

export function localJudgeConfig(env = process.env) {
  const url = (env.UEFN_PLAYTEST_LOCAL_JUDGE_URL || DEFAULT_URL).replace(/\/+$/, '');
  if (!/^https?:\/\/[^/?#]+(\/[^?#]*)?$/.test(url)) throw new Error('local_judge_url_invalid');
  return { url, model: env.UEFN_PLAYTEST_LOCAL_JUDGE_MODEL || DEFAULT_MODEL };
}

// Pure check of one /models entry. Returns null when acceptable, else a reason.
export function refuseModelCard(card, model) {
  if (!plain(card)) return 'model_not_listed';
  if (card.id !== model) return 'model_id_mismatch';
  if (card.routes_offbox !== false) return 'routes_offbox';
  if (Array.isArray(card.offbox_tiers) && card.offbox_tiers.length) return 'routes_offbox';
  if (card.available !== true) return `unavailable${card.unavailable_reason ? `_${card.unavailable_reason}` : ''}`;
  if (card.supports_vision !== true) return 'no_vision';
  return null;
}

function questionSpec(id, q) {
  const text = String(q.instructions || '').slice(0, 2000);
  if (q.type === 'noul') return `- "${id}" (yes/no): ${text}\n  Answer {"p_yes": <0..1 probability that the answer is yes>}`;
  if (q.type === 'choice') {
    const opts = plain(q.criteria) ? Object.entries(q.criteria).map(([k, v]) => `"${k}": ${String(v).slice(0, 400)}`).join('; ') : '';
    return `- "${id}" (pick one): ${text}\n  Options: ${opts}\n  Answer {"probabilities": {<every option key>: <0..1>}} summing to 1`;
  }
  if (q.type === 'score') {
    const levels = Array.isArray(q.criteria) ? q.criteria.map((v, i) => `${i}: ${String(v).slice(0, 400)}`).join('; ') : '';
    return `- "${id}" (ordered rubric): ${text}\n  Levels: ${levels}\n  Answer {"probabilities": [<0..1 per level, in order>]} summing to 1`;
  }
  if (q.type === 'box') return `- "${id}" (locate): ${text}\n  Answer {"present": <0..1>, "box": {"left":x,"top":y,"right":x,"bottom":y}} as fractions of image width/height (0..1), or "box": null if not visible`;
  throw new Error('local_judge_unsupported_question');
}

export function buildJudgeRequest({ model, images, questions, target, context }) {
  const ids = Object.keys(questions);
  const header = 'You judge game screenshots for an automated playtest. Answer only from what is visible in the images. '
    + 'Do not guess hidden state. Be conservative: if something is unclear, use probabilities near 0.5. '
    + 'Reply with ONE JSON object only, no prose, no code fences: {"answers": {<question id>: <answer object>}}.';
  const parts = [];
  for (const image of images) {
    parts.push({ type: 'text', text: `@image:${image.id}${image.role ? ` (${image.role})` : ''}` });
    parts.push({ type: 'image_url', image_url: { url: `data:image/${image.format === 'jpeg' ? 'jpeg' : 'png'};base64,${image.data_base64}` } });
  }
  const extra = [target ? `Target: ${String(target).slice(0, 500)}` : '', plain(context) && Object.keys(context).length ? `Context: ${JSON.stringify(context).slice(0, 2000)}` : ''].filter(Boolean).join('\n');
  parts.push({ type: 'text', text: `${extra ? `${extra}\n` : ''}Questions:\n${ids.map(id => questionSpec(id, questions[id])).join('\n')}` });
  return {
    model, temperature: 0, stream: false,
    max_tokens: Math.min(4000, 96 + 80 * ids.length),
    chat_template_kwargs: { enable_thinking: false },
    messages: [{ role: 'system', content: header }, { role: 'user', content: parts }],
  };
}

export function parseJudgeJson(text) {
  if (typeof text !== 'string') return null;
  const stripped = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/g, '');
  const start = stripped.indexOf('{'), end = stripped.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { const value = JSON.parse(stripped.slice(start, end + 1)); return plain(value) ? value : null; } catch { return null; }
}

function normalise(values) {
  const total = values.reduce((a, b) => a + b, 0);
  return total > 0 ? values.map(v => v / total) : null;
}

// Map the model's raw answer to the visual_review answer shapes used by playtest-rules.js.
// An unusable answer is omitted (never invented), so rules fall through to review.
export function shapeAnswer(q, raw) {
  if (!plain(raw)) return null;
  if (q.type === 'noul') {
    const p = Number(raw.p_yes ?? raw.noul ?? raw.probability);
    return Number.isFinite(p) ? { type: 'noul', noul: clamp(p) } : null;
  }
  if (q.type === 'choice') {
    const keys = plain(q.criteria) ? Object.keys(q.criteria) : [];
    if (!keys.length || !plain(raw.probabilities)) return null;
    const probs = normalise(keys.map(k => { const v = Number(raw.probabilities[k]); return Number.isFinite(v) && v > 0 ? v : 0; }));
    if (!probs) return null;
    const probabilities = Object.fromEntries(keys.map((k, i) => [k, Number(probs[i].toFixed(6))]));
    const choice = keys[probs.indexOf(Math.max(...probs))];
    return { type: 'choice', choice, probabilities, confidence: probabilities[choice] };
  }
  if (q.type === 'score') {
    const n = Array.isArray(q.criteria) ? q.criteria.length : 0;
    if (n < 2 || !Array.isArray(raw.probabilities) || raw.probabilities.length !== n) return null;
    const probs = normalise(raw.probabilities.map(v => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : 0; }));
    if (!probs) return null;
    const score = probs.reduce((sum, p, i) => sum + p * i, 0) / (n - 1);
    return { type: 'score', score: Number(score.toFixed(6)), distribution: probs.map(p => Number(p.toFixed(6))) };
  }
  if (q.type === 'box') {
    const b = raw.box, present = Number(raw.present);
    const confidence = Number.isFinite(present) ? clamp(present) : null;
    if (!plain(b) || !['left', 'top', 'right', 'bottom'].every(k => unit(Number(b[k])))) return { type: 'box', box: null, confidence: confidence ?? 0 };
    const box = Object.fromEntries(['left', 'top', 'right', 'bottom'].map(k => [k, Number(b[k])]));
    if (box.left >= box.right || box.top >= box.bottom) return { type: 'box', box: null, confidence: confidence ?? 0 };
    return { type: 'box', box, confidence };
  }
  return null;
}

export class LocalVisualJudge {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 60_000, now = () => Date.now() } = {}) {
    Object.assign(this, localJudgeConfig(env));
    this.fetch = fetchImpl; this.timeoutMs = timeoutMs; this.now = now; this.checkedAt = -Infinity;
  }

  async #json(path, init = {}) {
    let response;
    try {
      response = await this.fetch(`${this.url}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs), headers: { 'content-type': 'application/json', ...(init.headers || {}) } });
    } catch { throw new Error('local_judge_unreachable'); }
    if (!response.ok) throw new Error(`local_judge_http_${response.status}`);
    try { return await response.json(); } catch { throw new Error('local_judge_bad_response'); }
  }

  // Re-checked at most once a minute; a refusal is never cached as success.
  async assertLocalModel() {
    if (this.now() - this.checkedAt < MODEL_CHECK_TTL_MS) return;
    const listing = await this.#json('/models', { method: 'GET' });
    const cards = Array.isArray(listing?.data) ? listing.data : Array.isArray(listing) ? listing : [];
    const reason = refuseModelCard(cards.find(card => card?.id === this.model), this.model);
    if (reason) throw new Error(`local_judge_model_refused:${reason}`);
    this.checkedAt = this.now();
  }

  // Same argument and result contract as hosted visual_review (images, questions, box_gates).
  async review({ images = [], questions = {}, box_gates = {}, checks = [], target, context } = {}) {
    if (!Array.isArray(images) || !images.length || images.length > MAX_IMAGES) throw new Error('local_judge_images_1_to_8');
    if (!plain(questions) || !Object.keys(questions).length) {
      throw new Error(checks?.length ? 'local_judge_requires_typed_questions: named check packs are hosted-only' : 'local_judge_requires_typed_questions');
    }
    if (Object.keys(questions).length > MAX_QUESTIONS) throw new Error('local_judge_max_64_questions');
    for (const [id, q] of Object.entries(questions)) {
      if (!plain(q) || !['noul', 'choice', 'score', 'box'].includes(q.type)) throw new Error('local_judge_unsupported_question');
      if (q.type === 'box' && questions[box_gates?.[id]?.presence]?.type !== 'noul') throw new Error('local_judge_box_requires_presence_noul');
    }
    await this.assertLocalModel();
    const started = this.now();
    const body = await this.#json('/chat/completions', { method: 'POST', body: JSON.stringify(buildJudgeRequest({ model: this.model, images, questions, target, context })) });
    const served = body?.model;
    if (served && served !== this.model) throw new Error('local_judge_model_refused:served_by_other_model');
    const parsed = parseJudgeJson(body?.choices?.[0]?.message?.content);
    if (!parsed || !plain(parsed.answers)) return { status: 'error', error: 'local_judge_unparseable', model: `local:${this.model}`, answers: null, observations: [] };
    const answers = {}, missing = [];
    for (const [id, q] of Object.entries(questions)) {
      const shaped = shapeAnswer(q, parsed.answers[id]);
      if (shaped) answers[id] = shaped; else missing.push(id);
    }
    return {
      status: 'reviewed', provider: 'local', model: `local:${this.model}`, calibrated: false,
      answers, observations: missing.length ? [{ kind: 'unanswered_questions', questions: missing }] : [],
      latency_ms: this.now() - started, usage: body?.usage || null,
    };
  }
}

// Selects the judge for one call. 'hosted' keeps the existing visual_review path.
export function playtestJudge(choice, hosted, deps = {}) {
  const selected = choice ?? process.env.UEFN_PLAYTEST_JUDGE ?? 'hosted';
  if (selected === 'hosted') return { kind: 'hosted', ready: async () => {}, review: payload => hosted.call('visual_review', payload) };
  if (selected === 'local') {
    const local = deps.localJudge || (playtestJudge.shared ||= new LocalVisualJudge());
    return { kind: 'local', ready: () => local.assertLocalModel(), review: payload => local.review(payload) };
  }
  throw new Error('invalid_playtest_judge');
}

// Local visual judge for the playtest toolset (BMON-1646).
// Opt-in by CLIENT CONFIG ONLY: UEFN_PLAYTEST_JUDGE=local. There is no per-call
// selector; tool arguments can neither select nor override the judge.
//
// Local answers are ADVISORY: observe-only runs, uncalibrated probabilities,
// strict validation (anything missing, out of range or incomplete sends the
// judgment to review), and they never drive rule transitions or input.
//
// Environment (client machine only):
//   UEFN_PLAYTEST_JUDGE              hosted (default) | local
//   UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL  REQUIRED operator pin: comma list of verified direct-engine
//                                       URLs (one engine, no fallback). The judge URL must EXACTLY match
//                                       one entry (trailing slash ignored). No pin = local mode refused.
//   UEFN_PLAYTEST_LOCAL_JUDGE_URL      default http://127.0.0.1:8205/v1 (a DIRECT inference server)
//   UEFN_PLAYTEST_LOCAL_JUDGE_MODEL    default qwen3.8-27b
//   UEFN_PLAYTEST_LOCAL_JUDGE_HOSTS    optional comma list of extra allowed host names
//   UEFN_PLAYTEST_LOCAL_JUDGE_BACKENDS optional comma list of extra accepted /models owned_by values
//   UEFN_PLAYTEST_LOCAL_JUDGE_TRANSPORT openai (default; POST {url}/chat/completions, vLLM/llama.cpp)
//                                       | systemone (POST {url}/systemone, TypeSafe System One format,
//                                       e.g. Mapika decider-4b; joint mode, no box questions)
// The URL host must be loopback, RFC 1918, link-local, or on the allow-list.
//
// AUTHORIZATION is the operator pin only: the operator verifies that the pinned URL is a
// single direct engine with no off-box fallback, and pins it in client config. Nothing in
// a server's /models metadata or owned_by can authorize a route.
// SUPPLEMENTAL checks (can refuse, never authorize): the GET /models listing must not look
// like a routing gateway, and every response must name the pinned model (provenance).
// Every run and every review re-checks the pin and re-probes the backend before capture or
// hosted run creation; a prior success is never reused.

import { isIP } from 'node:net';

const DEFAULT_URL = 'http://127.0.0.1:8205/v1';
const DEFAULT_MODEL = 'qwen3.8-27b';
const MAX_IMAGES = 8;
const MAX_QUESTIONS = 64;
const SUM_TOLERANCE = 0.02;
const plain = x => x && typeof x === 'object' && !Array.isArray(x);
const unit = x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;

export const RUNNER_QUESTION_IDS = ['runner_login', 'runner_disconnect'];

export function judgeMode(env = process.env) {
  const mode = env.UEFN_PLAYTEST_JUDGE || 'hosted';
  if (!['hosted', 'local'].includes(mode)) throw new Error('invalid_UEFN_PLAYTEST_JUDGE');
  return mode;
}

// Opt-in character-control benchmark (BMON-1646, vi-lead). Only when the operator sets this flag do
// local answers drive control-mode rules and input; otherwise local mode stays advisory and control
// is refused. The operator pin and per-run reachability probe still gate every run (ready()).
export function localControlBenchmark(env = process.env) {
  return env.UEFN_PLAYTEST_LOCAL_CONTROL_BENCHMARK === '1';
}

function privateHost(host) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost') return true;
  const kind = isIP(h);
  if (kind === 4) {
    const [a, b] = h.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (kind === 6) return h === '::1' || h.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(h);
  return false;
}

export function judgeTransport(env = process.env) {
  const t = env.UEFN_PLAYTEST_LOCAL_JUDGE_TRANSPORT || 'openai';
  if (!['openai', 'systemone'].includes(t)) throw new Error('invalid_UEFN_PLAYTEST_LOCAL_JUDGE_TRANSPORT');
  return t;
}

export function localJudgeConfig(env = process.env) {
  const raw = (env.UEFN_PLAYTEST_LOCAL_JUDGE_URL || DEFAULT_URL).replace(/\/+$/, '');
  let url;
  try { url = new URL(raw); } catch { throw new Error('local_judge_url_invalid'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('local_judge_url_invalid');
  const allow = (env.UEFN_PLAYTEST_LOCAL_JUDGE_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!privateHost(url.hostname) && !allow.includes(url.hostname.toLowerCase())) throw new Error('local_judge_host_not_local');
  return { url: raw, host: url.hostname, model: env.UEFN_PLAYTEST_LOCAL_JUDGE_MODEL || DEFAULT_MODEL, transport: judgeTransport(env) };
}

// Operator pin (the authorization). Returns null when url exactly matches a pinned entry.
const normUrl = u => String(u || '').trim().replace(/\/+$/, '');
export function pinnedRouteRefusal(url, env = process.env) {
  const pins = (env.UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL || '').split(',').map(normUrl).filter(Boolean);
  if (!pins.length) return 'not_pinned';
  return pins.includes(normUrl(url)) ? null : 'pin_mismatch';
}

// SUPPLEMENTAL check of a /models listing (can refuse, never authorize). Returns null when
// the listing looks like a direct inference server listing the pinned model, else a reason.
// Gateway signs: routing fields on any card (routes_offbox, offbox_tiers), provider
// chains or aliases, or gateway x-sb-* response headers on the listing itself.
const DIRECT_OWNERS = [/^vllm/i, /^llama[._-]?cpp/i, /^llama-server/i, /^sglang/i];
export function refuseBackendListing(listing, headers, model, env = process.env) {
  const headerNames = typeof headers?.keys === 'function' ? [...headers.keys()] : Object.keys(headers || {});
  if (headerNames.some(h => h.toLowerCase().startsWith('x-sb-'))) return 'gateway_listing';
  const cards = Array.isArray(listing?.data) ? listing.data : Array.isArray(listing) ? listing : null;
  if (!cards) return 'listing_invalid';
  for (const card of cards) {
    if (!plain(card)) return 'listing_invalid';
    if (['routes_offbox', 'offbox_tiers'].some(k => Object.hasOwn(card, k))) return 'gateway_listing';
    if (['provider-chain', 'alias'].includes(String(card.owned_by || '').toLowerCase())) return 'gateway_listing';
  }
  const card = cards.find(c => c.id === model);
  if (!card) return 'model_not_listed';
  const owner = String(card.owned_by || '');
  const extra = (env.UEFN_PLAYTEST_LOCAL_JUDGE_BACKENDS || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!DIRECT_OWNERS.some(re => re.test(owner)) && !extra.includes(owner)) return 'not_a_direct_backend';
  return null;
}

// SUPPLEMENTAL check of a System One (decider) /models listing (can refuse, never authorize).
// Accepted shape (decider serve.py): {"models": [{"name": "<model>", ...}, ...]}. Refused: gateway
// x-sb-* headers, routing fields (routes_offbox, offbox_tiers) or provider-chain/alias owners on
// any entry, a missing/invalid "models" array, or the configured model name not listed.
export function refuseSystemOneListing(listing, headers, model) {
  const headerNames = typeof headers?.keys === 'function' ? [...headers.keys()] : Object.keys(headers || {});
  if (headerNames.some(h => h.toLowerCase().startsWith('x-sb-'))) return 'gateway_listing';
  const entries = Array.isArray(listing?.models) ? listing.models : null;
  if (!entries) return 'listing_invalid';
  for (const e of entries) {
    if (!plain(e)) return 'listing_invalid';
    if (['routes_offbox', 'offbox_tiers'].some(k => Object.hasOwn(e, k))) return 'gateway_listing';
    if (['provider-chain', 'alias'].includes(String(e.owned_by || '').toLowerCase())) return 'gateway_listing';
  }
  return entries.some(e => e.name === model) ? null : 'model_not_listed';
}

// System One (TypeSafe-format) request body: joint mode, image as a state-referenced asset.
export function buildSystemOneRequest({ model, images, questions }) {
  const state = {}, assets = {};
  for (const image of images) {
    const ref = `pt_${image.id}_asset`;
    state[image.id] = ref;
    assets[ref] = { type: 'image', format: image.format === 'jpeg' ? 'jpeg' : 'png', data_base64: image.data_base64 };
  }
  const qs = Object.fromEntries(Object.entries(questions).map(([id, q]) => [id, { type: q.type, instructions: q.instructions, ...(q.criteria !== undefined ? { criteria: q.criteria } : {}) }]));
  return { model, state, questions: qs, assets, independent: false };
}

// Map a System One answer to the raw shape validateAnswer() checks (no coercion).
export function systemOneRaw(q, x) {
  if (!plain(x)) return null;
  if (q.type === 'noul') return { p_yes: x.noul };
  if (q.type === 'choice') return { probabilities: x.probabilities };
  if (q.type === 'score') {
    const n = Array.isArray(q.criteria) ? q.criteria.length : 0;
    if (!plain(x.probabilities)) return { probabilities: null };
    const keys = Object.keys(x.probabilities);
    if (keys.length !== n || !keys.every(k => /^\d+$/.test(k) && Number(k) < n)) return { probabilities: [] };
    return { probabilities: Array.from({ length: n }, (_, i) => x.probabilities[String(i)]) };
  }
  return null;
}

export function parsePrometheusGauge(text, metric, model) {
  for (const line of String(text || '').split('\n')) {
    if (!line.startsWith(`${metric}{`) && !line.startsWith(`${metric} `)) continue;
    if (model && line.includes('model_name=') && !line.includes(`model_name="${model}"`)) continue;
    const v = Number(line.trim().split(/\s+/).at(-1));
    if (Number.isFinite(v)) return v;
  }
  return null;
}

// Typed questions are the only supported local checks. Named hosted check packs
// (layout, gameplay, concept_match, ...) are reported as unsupported.
export function localCheckPlan({ questions, checks } = {}) {
  const typed = plain(questions) ? Object.keys(questions) : [];
  return { checks_run: typed, checks_unsupported: Array.isArray(checks) ? checks.filter(c => typeof c === 'string') : [] };
}

export function assertLocalQuestions(questions, checks) {
  const own = plain(questions) ? Object.keys(questions).filter(id => !RUNNER_QUESTION_IDS.includes(id)) : [];
  if (!own.length) {
    const named = Array.isArray(checks) && checks.length ? checks.join(',') : 'none';
    throw new Error(`local_judge_requires_typed_questions: unsupported checks [${named}]; supply typed noul/choice/score/box questions`);
  }
  if (Object.keys(questions).length > MAX_QUESTIONS) throw new Error('local_judge_max_64_questions');
  for (const q of Object.values(questions)) if (!plain(q) || !['noul', 'choice', 'score', 'box'].includes(q.type)) throw new Error('local_judge_unsupported_question');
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

const sumsToOne = values => Math.abs(values.reduce((a, b) => a + b, 0) - 1) <= SUM_TOLERANCE;

// Strict: returns {answer} or {invalid: reason}. Nothing is clamped, coerced or
// renormalised; probabilities are reported exactly as the model gave them.
export function validateAnswer(q, raw) {
  if (!plain(raw)) return { invalid: 'missing' };
  if (q.type === 'noul') {
    const p = raw.p_yes;
    return unit(p) ? { answer: { type: 'noul', noul: p } } : { invalid: typeof p === 'number' ? 'out_of_range' : 'not_numeric' };
  }
  if (q.type === 'choice') {
    const keys = plain(q.criteria) ? Object.keys(q.criteria) : [];
    if (!keys.length || !plain(raw.probabilities)) return { invalid: 'missing' };
    const extra = Object.keys(raw.probabilities).filter(k => !keys.includes(k));
    if (extra.length || keys.some(k => !Object.hasOwn(raw.probabilities, k))) return { invalid: 'incomplete_options' };
    const values = keys.map(k => raw.probabilities[k]);
    if (!values.every(unit)) return { invalid: 'out_of_range' };
    if (!sumsToOne(values)) return { invalid: 'probabilities_do_not_sum_to_1' };
    const best = Math.max(...values), winners = keys.filter((k, i) => values[i] === best);
    if (winners.length !== 1) return { invalid: 'tied_choice' };
    return { answer: { type: 'choice', choice: winners[0], probabilities: Object.fromEntries(keys.map((k, i) => [k, values[i]])), confidence: best } };
  }
  if (q.type === 'score') {
    const n = Array.isArray(q.criteria) ? q.criteria.length : 0;
    if (n < 2 || !Array.isArray(raw.probabilities)) return { invalid: 'missing' };
    if (raw.probabilities.length !== n) return { invalid: 'incomplete_options' };
    if (!raw.probabilities.every(unit)) return { invalid: 'out_of_range' };
    if (!sumsToOne(raw.probabilities)) return { invalid: 'probabilities_do_not_sum_to_1' };
    const score = raw.probabilities.reduce((sum, p, i) => sum + p * i, 0) / (n - 1);
    return { answer: { type: 'score', score, distribution: [...raw.probabilities] } };
  }
  if (q.type === 'box') {
    if (!unit(raw.present)) return { invalid: 'presence_missing_or_out_of_range' };
    if (raw.box === null) return { answer: { type: 'box', box: null, confidence: raw.present } };
    const b = raw.box;
    if (!plain(b) || !['left', 'top', 'right', 'bottom'].every(k => unit(b[k]))) return { invalid: 'box_out_of_range' };
    if (b.left >= b.right || b.top >= b.bottom) return { invalid: 'box_geometry_invalid' };
    return { answer: { type: 'box', box: { left: b.left, top: b.top, right: b.right, bottom: b.bottom }, confidence: raw.present } };
  }
  return { invalid: 'unsupported_question' };
}

// Back-compat helper for callers that only need the shaped answer.
export function shapeAnswer(q, raw) { return validateAnswer(q, raw).answer ?? null; }

export class LocalVisualJudge {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 60_000, now = () => Date.now() } = {}) {
    Object.assign(this, localJudgeConfig(env));
    this.env = env; this.fetch = fetchImpl; this.timeoutMs = timeoutMs; this.now = now;
  }

  async #request(path, init = {}) {
    let response;
    try {
      response = await this.fetch(`${this.url}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs), headers: { 'content-type': 'application/json', ...(init.headers || {}) } });
    } catch { throw new Error('local_judge_unreachable'); }
    if (!response.ok) throw new Error(`local_judge_http_${response.status}`);
    let body;
    try { body = await response.json(); } catch { throw new Error('local_judge_bad_response'); }
    return { body, headers: response.headers };
  }

  // Called at the start of every run/review and before every frame: (1) the operator pin
  // authorizes the route; (2) a fresh reachability probe of the pinned backend (no cache);
  // (3) the SUPPLEMENTAL listing check. Any failure blocks capture, run creation and frames.
  async assertLocalModel() {
    const pin = pinnedRouteRefusal(this.url, this.env);
    if (pin) throw new Error(`local_judge_route_not_pinned:${pin}`);
    const { body: listing, headers } = await this.#request('/models', { method: 'GET' });
    const reason = this.transport === 'systemone' ? refuseSystemOneListing(listing, headers, this.model) : refuseBackendListing(listing, headers, this.model, this.env);
    if (reason) throw new Error(`local_judge_supplemental_refused:${reason}`);
  }

  // Engine load for the reserved timing check (openai/vLLM transport): Prometheus /metrics on the
  // same pinned origin. Returns {running, waiting}; throws local_judge_metrics_unavailable.
  async engineLoad() {
    if (this.transport === 'systemone') return null;
    const origin = this.url.replace(/\/v1$/, '');
    let response, text;
    try { response = await this.fetch(`${origin}/metrics`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(Math.min(this.timeoutMs, 10_000)) }); text = await response.text(); }
    catch { throw new Error('local_judge_metrics_unavailable'); }
    if (!response.ok) throw new Error('local_judge_metrics_unavailable');
    const running = parsePrometheusGauge(text, 'vllm:num_requests_running', this.model), waiting = parsePrometheusGauge(text, 'vllm:num_requests_waiting', this.model);
    if (running === null || waiting === null) throw new Error('local_judge_metrics_unavailable');
    return { running, waiting };
  }

  // SUPPLEMENTAL provenance check on every response (authorization is the operator pin).
  // The response must name the pinned model; a missing model id is a refusal. If
  // gateway x-sb-* headers appear anyway, they must show the pinned backend and no fallback.
  #servedBy(headers, body) {
    const get = name => (typeof headers?.get === 'function' ? headers.get(name) : null);
    const backend = get('x-sb-backend-used'), fallback = get('x-sb-resolved-fallback-reason');
    if (fallback) throw new Error('local_judge_supplemental_refused:gateway_fallback');
    if (backend && backend !== this.model) throw new Error('local_judge_supplemental_refused:served_by_other_backend');
    if (typeof body?.model !== 'string' || !body.model) throw new Error('local_judge_supplemental_refused:provenance_missing');
    if (body.model !== this.model) throw new Error('local_judge_supplemental_refused:served_by_other_model');
    return backend || `direct:${body.model}`;
  }

  // Same image/question contract as hosted visual_review, typed questions only.
  async review({ images = [], questions = {}, box_gates = {}, checks = [], target, context } = {}) {
    if (!Array.isArray(images) || !images.length || images.length > MAX_IMAGES) throw new Error('local_judge_images_1_to_8');
    assertLocalQuestions(questions, checks);
    for (const [id, q] of Object.entries(questions)) {
      if (q.type === 'box' && questions[box_gates?.[id]?.presence]?.type !== 'noul') throw new Error('local_judge_box_requires_presence_noul');
    }
    const probeStarted = this.now();
    await this.assertLocalModel();
    const probe_ms = this.now() - probeStarted;   // route reachability + supplemental listing checks
    const started = this.now();
    if (this.transport === 'systemone') return this.#reviewSystemOne({ images, questions, checks, probe_ms, started });
    const { body, headers } = await this.#request('/chat/completions', { method: 'POST', body: JSON.stringify(buildJudgeRequest({ model: this.model, images, questions, target, context })) });
    const served_backend = this.#servedBy(headers, body);
    const plan = localCheckPlan({ questions, checks });
    const base = { provider: 'local', model: `local:${this.model}`, served_backend, calibrated: false, advisory: true, ...plan, latency_ms: this.now() - started, probe_ms, model_request_ms: this.now() - started, usage: body?.usage || null };
    const parsed = parseJudgeJson(body?.choices?.[0]?.message?.content);
    if (!parsed || !plain(parsed.answers)) return { ...base, status: 'review', reason: 'local_judge_unparseable', answers: {}, invalid: Object.keys(questions).map(id => ({ id, reason: 'unparseable' })), observations: [] };
    const answers = {}, invalid = [];
    for (const [id, q] of Object.entries(questions)) {
      const result = validateAnswer(q, parsed.answers[id]);
      if (result.answer) answers[id] = result.answer; else invalid.push({ id, reason: result.invalid });
    }
    return invalid.length
      ? { ...base, status: 'review', reason: 'local_answers_invalid', answers, invalid, observations: [] }
      : { ...base, status: 'reviewed', answers, invalid: [], observations: [] };
  }

  async #reviewSystemOne({ images, questions, checks, probe_ms, started }) {
    if (Object.values(questions).some(q => q.type === 'box')) throw new Error('local_judge_box_unsupported_by_systemone');
    const { body, headers } = await this.#request('/systemone', { method: 'POST', body: JSON.stringify(buildSystemOneRequest({ model: this.model, images, questions })) });
    const served_backend = this.#servedBy(headers, body);
    const plan = localCheckPlan({ questions, checks });
    const base = { provider: 'local', transport: 'systemone', model: `local:${this.model}`, served_backend, calibrated: false, advisory: true, ...plan, latency_ms: this.now() - started, probe_ms, model_request_ms: this.now() - started, usage: body?.usage || null };
    if (!plain(body?.answers)) return { ...base, status: 'review', reason: 'local_judge_unparseable', answers: {}, invalid: Object.keys(questions).map(id => ({ id, reason: 'unparseable' })), observations: [] };
    const answers = {}, invalid = [];
    for (const [id, q] of Object.entries(questions)) {
      const result = validateAnswer(q, systemOneRaw(q, body.answers[id]));
      if (result.answer) answers[id] = result.answer; else invalid.push({ id, reason: result.invalid });
    }
    return invalid.length
      ? { ...base, status: 'review', reason: 'local_answers_invalid', answers, invalid, observations: [] }
      : { ...base, status: 'reviewed', answers, invalid: [], observations: [] };
  }
}

// Judge for one call, from client config only. deps.env exists for tests.
export function playtestJudge(hosted, deps = {}) {
  const kind = judgeMode(deps.env || process.env);
  if (kind === 'hosted') return { kind, ready: async () => {}, review: payload => hosted.call('visual_review', payload) };
  // A fresh judge per call: config (pin, URL) is read each run, and no probe result is shared.
  const local = deps.localJudge || new LocalVisualJudge({ env: deps.env || process.env });
  return { kind, transport: local.transport || judgeTransport(deps.env || process.env), ready: () => local.assertLocalModel(), review: payload => local.review(payload),
    engineLoad: () => (typeof local.engineLoad === 'function' ? local.engineLoad() : Promise.reject(new Error('local_judge_metrics_unavailable'))) };
}

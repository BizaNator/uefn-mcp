import { randomUUID, createHash } from 'node:crypto';
import { hostname, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { mkdir, writeFile, rename, readFile, stat, open } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { currentCaller } from './request-context.js';
import { callBridge } from './cu-bridge-client.js';
import { capturePlaytestFrame } from './playtest-capture.js';
import { readLocalReference } from './playtest-reference.js';
import { MAX_IMAGE_BYTES } from './window-capture.js';
import { PlaytestHostedClient, redactEvidence } from './playtest-hosted.js';
import { playtestJudge, judgeMode, assertLocalQuestions, localCheckPlan, localControlBenchmark } from './playtest-local-judge.js';
import { validateScenario, assertBenchmarkActions, decideStep, guardedBox, playtestLimits, usesPoint, PLAYTEST_KEYS } from './playtest-rules.js';
import { playClipToVirtualMic, createPlaySlot } from './virtual-mic.js';
import { builtInScenario } from './playtest-scenarios.js';
import { startLogCollection, collectPlaytestEvidence } from './playtest-evidence.js';
import { PLAYTEST_LOG_SOURCES } from './config.js';
import { assertBoundCapture, assertRunProject, projectCaptureWindow, refusal } from './editor-instance-binding.js';
import { PLATFORMS, assertConsoleReady, assertPcScenario, assertConsoleFrame, resolveControllerAction, consoleJudgeContext } from './playtest-console.js';
import { normalizeGuid } from './project-identity.js';

const runs = new Map();
let startingControl = false;
// Guard bridges that predate optional max_age_ms (no capabilities.input_max_age_optional)
// keep their existing 3000 ms frame-age semantics: the runner sends at most this value.
const LEGACY_BRIDGE_INPUT_MAX_AGE_MS = 3000;
// Input frame-age limit is an explicit, optional setting (owner ruling): unset means no
// age check. UEFN_PLAYTEST_INPUT_MAX_AGE_MS = positive integer milliseconds.
export function inputMaxAgeSetting(env = process.env) {
  const raw = env.UEFN_PLAYTEST_INPUT_MAX_AGE_MS;
  if (raw === undefined || String(raw).trim() === '') return null;
  const text = String(raw).trim(), value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < 1 || value > 2 ** 31 - 1) {
    throw new Error('invalid_UEFN_PLAYTEST_INPUT_MAX_AGE_MS: positive integer milliseconds');
  }
  return value;
}
// The age the runner enforces and sends as window_input max_age_ms; null = no age check.
export function effectiveInputMaxAge(configured, capabilities) {
  if (capabilities?.input_max_age_optional === true) return configured;
  return Math.min(configured ?? LEGACY_BRIDGE_INPUT_MAX_AGE_MS, LEGACY_BRIDGE_INPUT_MAX_AGE_MS);
}
// Bridges before hold_max_ms accept key holds up to this.
const LEGACY_BRIDGE_HOLD_MAX_MS = 2000;
// voice: playback starts only after the bridge confirms (input_status "held") that the guarded
// key-down happened on the verified window, plus lead_ms; the key is released tail_ms after
// playback ends. The hold is requested with slack for playback start-up (never past the run
// deadline), then released by input_cancel.
const VOICE_DEFAULT_LEAD_MS = 300, VOICE_DEFAULT_TAIL_MS = 300, VOICE_STARTUP_SLACK_MS = 10_000, VOICE_CONFIRM_POLL_MS = 20;
const voiceSlot = createPlaySlot();
// The push-to-talk key for voice actions without their own key. No built-in default.
export function pttKeySetting(env = process.env) {
  const raw = env.UEFN_PLAYTEST_PTT_KEY;
  if (raw === undefined || String(raw).trim() === '') return null;
  const key = String(raw).trim().toLowerCase();
  if (!PLAYTEST_KEYS.has(key)) throw new Error('invalid_UEFN_PLAYTEST_PTT_KEY: one playtest key (a-z, 0-9 or a named key)');
  return key;
}
const inputId = () => `in-${randomUUID()}`;

// Key hold (hold/ptt) with a bridge input_id so stop and the run deadline release the key.
async function heldInput(r, deps, request, deadline) {
  const ms = request.action.ms || 0;
  if (!r.inputCancel || !['hold', 'ptt'].includes(request.action.type)) return deps.bridge(request, { timeoutMs: ms + 30_000 });
  const input_id = inputId();
  const cancel = () => deps.bridge({ cmd: 'input_cancel', input_id }).catch(() => null);
  const timer = setTimeout(cancel, Math.max(0, deadline - Date.now()));
  r.activeInput = { cancel };
  try { return await deps.bridge({ ...request, input_id }, { timeoutMs: ms + 30_000 }); }
  finally { clearTimeout(timer); r.activeInput = null; }
}

// voice: hold the push-to-talk key through the guarded bridge ptt for the clip's length while the
// clip plays to the named virtual mic. Focus/identity loss ends the hold (bridge) and stops playback;
// stop or the run deadline releases the key and stops playback.
async function voiceInput(r, deps, request, deadline, canSendInput) {
  const action = request.action, key = action.key || r.pttKey;
  const lead = action.lead_ms ?? VOICE_DEFAULT_LEAD_MS, tail = action.tail_ms ?? VOICE_DEFAULT_TAIL_MS;
  const input_id = inputId(), playback = new AbortController();
  let hold = null, holdMs = 0, released = false, stopped = false, keyDownConfirmed = false;
  const sendCancel = () => deps.bridge({ cmd: 'input_cancel', input_id }).catch(() => null);
  const cancel = () => { stopped = true; playback.abort(); return sendCancel(); };
  const timer = setTimeout(cancel, Math.max(0, deadline - Date.now()));
  r.activeInput = { cancel };
  try {
    const played = await (deps.playClip || playClipToVirtualMic)({ source: action.source, device: action.device, ...(action.gain_db !== undefined ? { gain_db: action.gain_db } : {}), wait: true }, {
      ...(deps.audio ? { audio: deps.audio } : {}), slot: voiceSlot, signal: playback.signal,
      beforePlayback: async ({ durationMs }) => {
        // The measured clip length plus the action/operator lead and tail must fit the run deadline.
        const needed = lead + durationMs + tail, remaining = deadline - Date.now();
        if (needed > remaining) return { ok: false, code: 'voice_exceeds_run_deadline', error: `needs ${needed} ms, ${Math.max(0, remaining)} ms left` };
        holdMs = Math.min(needed + VOICE_STARTUP_SLACK_MS, remaining);
        if (holdMs > r.holdMax) return { ok: false, code: `voice_duration_bridge_cap_${r.holdMax}`, error: 'update the local bridge' };
        if (!canSendInput() || stopped) return { ok: false, code: 'stopped_before_input', error: 'stopped before the key went down' };
        let holdDone = false;
        hold = Promise.resolve(deps.bridge({ ...request, input_id, action: { type: 'ptt', key, ms: holdMs } }, { timeoutMs: holdMs + 30_000 }))
          .catch(error => ({ ok: false, error: String(error?.message || error) }));
        hold.then(result => { holdDone = true; if (!released) playback.abort(); return result; });
        // Positive key-down: wait for the bridge's "held" on this input_id (guarded press on the
        // verified window). A refused or ended hold, a stop or the deadline never starts playback.
        for (;;) {
          if (holdDone || playback.signal.aborted) return { ok: false, code: 'ptt_not_held', error: 'the push-to-talk key was not confirmed down' };
          const status = await deps.bridge({ cmd: 'input_status', input_id }).catch(() => null);
          if (status?.ok && status.state === 'held') { keyDownConfirmed = true; break; }
          if (status?.ok && status.state === 'released') return { ok: false, code: 'ptt_not_held', error: 'the push-to-talk key was released before playback' };
          await wait(VOICE_CONFIRM_POLL_MS);
        }
        await wait(lead);
        if (playback.signal.aborted || holdDone) return { ok: false, code: 'ptt_not_held', error: 'the push-to-talk hold ended before playback' };
        return { ok: true };
      },
    });
    let cancelReply = null;
    if (hold) {
      if (played.ok && !stopped) { await wait(tail); released = true; }
      cancelReply = await sendCancel();
    }
    let receipt = hold ? await hold : { ok: false, error: played.code || 'voice_not_played' };
    if (released) {
      // Success needs a confirmed immediate release: the cancel was accepted, the bridge ended the
      // hold because of it, and the SAME input_id reports key-up. Otherwise the key stayed down past
      // the tail (the bridge's own hold limit is only a fail-safe): report that distinctly.
      const status = await deps.bridge({ cmd: 'input_status', input_id }).catch(() => null);
      const confirmed = cancelReply?.ok === true && !receipt.ok && receipt.error === 'input_cancelled' && status?.ok && status.state === 'released';
      receipt = confirmed ? { ok: true, released: 'after_playback', release_confirmed: true }
        : { ok: false, error: 'ptt_release_unconfirmed', outcome: 'partial_or_unknown', cancel_accepted: cancelReply?.ok === true,
          hold_end: receipt.ok ? 'hold_limit_expired' : String(receipt.error || 'unknown'), key_state: status?.ok ? status.state : 'unknown' };
    }
    if (receipt.ok && !played.ok) receipt = { ok: false, error: `voice_playback_${played.code || 'failed'}`, outcome: 'partial_or_unknown' };
    return { ...receipt, voice: { key, device: action.device, played: played.ok === true, ...(played.code ? { code: played.code } : {}), started_at: played.started_at || null, ended_at: played.ended_at || null, duration_ms: played.duration_ms ?? null, hold_requested_ms: holdMs, key_down_confirmed: keyDownConfirmed, playback_stopped: played.code === 'playback_stopped' } };
  } finally { clearTimeout(timer); r.activeInput = null; }
}

const owner = () => currentCaller()?.uid || 'local-stdio';
const wait = ms => new Promise(r => setTimeout(r, ms));
const base = () => process.env.UEFN_PLAYTEST_STATE_DIR || join(process.env.UEFN_PROJECT_PATH || homedir(), '.uefn-mcp', 'playtests');
function captureFresh(out, maximum = 5000, started = Infinity) {
  const at = Date.parse(out?.captured_at), now = Date.now();
  return Number.isFinite(at) && at <= now + 1000 && now - Math.min(at, started) <= maximum;
}

function assertMatchingInputCapture(judged, refreshed, window) {
  const before = judged.out, after = refreshed?.out;
  if (!after?.shot || after.shot === before.shot) throw new Error('fresh_window_required_for_input');
  if (!isDeepStrictEqual(window, projectCaptureWindow(after.window))) throw new Error('input_recapture_window_changed');
  if (!before.window?.rect || !before.roi || !before.origin || !Number.isFinite(before.scale)
    || !isDeepStrictEqual(before.window.rect, after.window.rect)
    || !['width', 'height', 'roi', 'origin', 'scale'].every(key => isDeepStrictEqual(before[key], after[key]))) {
    throw new Error('input_recapture_geometry_changed');
  }
  // Compare the exact judged bytes and the scoped capture PNG before JPEG
  // compression so encoding cannot mask a change in the captured pixels.
  if (judged.mimeType !== refreshed.mimeType || !['image', 'png'].every(key =>
    Buffer.isBuffer(judged[key]) && Buffer.isBuffer(refreshed[key]) && judged[key].equals(refreshed[key]))) {
    throw new Error('input_recapture_image_changed');
  }
}

const safeId = id => { if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('invalid_run_id'); return id; };
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));
const errorText = error => String(redactEvidence(error?.message || error)).slice(0, 1000);
const snapshot = r => redactEvidence({ ...(r.console ? { platform: r.console.platform, console_route: r.console.route } : {}), ...(r.checksUnsupported ? { checks_unsupported: r.checksUnsupported } : {}), ...(r.identity ? { project_scope: r.identity } : {}), ...(r.benchmark ? { benchmark: true, step_timings: r.stepTimings } : {}), ...(r.evidenceBudgetInitial ? { evidence_budget: { initial: r.evidenceBudgetInitial, reserved: r.evidenceReserve, hosted_uploads: r.hostedUploads || 0, frames_skipped: r.framesSkippedForBudget || 0, ...(r.evidenceBudgetExhausted ? { exhausted: r.evidenceBudgetExhausted, ...(r.evidenceBudgetLimit ? { limit: r.evidenceBudgetLimit } : {}) } : {}) } } : {}), run_id: r.run_id, client_id: r.client_id, state: r.state, outcome: r.outcome, scenario_state: r.scenarioState, steps: r.steps, inputs: r.inputs, started_at: r.started_at, ended_at: r.ended_at, reason: r.reason, revision: r.revision, evidence: r.evidence, evidence_manifest: r.evidenceManifest, evidence_warnings: r.evidenceWarnings, omitted_hosted_events: r.omittedEvents, timings: r.timings, report: r.report, sync_error: r.syncError, dashboard_url: r.dashboard_url });

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const privateVersionReceiptSchema = z.strictObject({
  project_id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  epic_project_id: z.string().regex(/^(?!0{32}$)[a-f0-9]{32}$/),
  private_version: z.int().positive(),
  build_manifest_sha256: sha256,
  masked_receipt_sha256: sha256,
});

function privateVersionReceipt(args) {
  if (args.private_version_receipt === undefined) return undefined;
  const parsed = privateVersionReceiptSchema.safeParse(args.private_version_receipt);
  if (!parsed.success) throw new Error('invalid_private_version_receipt');
  if (parsed.data.project_id !== String(args.project_id).trim().toLowerCase()) throw new Error('private_version_receipt_project_mismatch');
  if ((args.mode ?? 'observe') !== 'observe' || (args.scenario ?? 'observe') !== 'observe' || args.code !== undefined) {
    throw new Error('private_version_receipt_requires_observe_without_code');
  }
  return { schema_version: 1, source: 'operator', ...parsed.data };
}

// Stop, evidence and event writes all advance the same hosted revision. Never
// replay an uncertain write, and never allow a delayed receipt to move it back.
function acceptRevision(r, receipt) {
  const revision = (receipt?.run || receipt)?.revision;
  if (Number.isInteger(revision)) r.revision = Math.max(r.revision, revision);
  assertPinnedIdentity(r, receipt);
}

// VISL-568 run scope. playtest_run_create is called twice: first with resolve_scope: true (creates
// nothing; returns project_scope {org_id, project_id, display_name}), then with exactly that frozen
// pair. The pair is used for every later run/evidence call and retry; a response naming another pair
// stops the run. The Worker resolves (live canonical identity, normalized GUID alias, registered legacy
// row); the client never picks by display name. A Worker that does not advertise resolve_scope in
// playtest_run_create's tools/list input schema may strip it and create at once, so the client fails
// closed: no resolve, no create.
const SCOPE_ERROR_CODES = new Set(['bad_request', 'forbidden', 'not_found', 'conflict']);
function scopeRequest(args) {
  const project_id = String(args.project_id).trim();
  const guid = normalizeGuid(project_id);
  return { project_id, ...(args.org_id ? { org_id: String(args.org_id).trim() } : {}), ...(guid ? { uefn_project_id: guid } : {}) };
}
function projectScope(value) {
  const c = value?.project_scope;
  if (!c || typeof c.org_id !== 'string' || !c.org_id || typeof c.project_id !== 'string' || !c.project_id) return null;
  return { org_id: c.org_id, project_id: c.project_id, ...(typeof c.display_name === 'string' ? { display_name: c.display_name.slice(0, 200) } : {}) };
}
function assertPinnedIdentity(r, receipt) {
  if (!r?.identity) return;
  for (const c of [receipt?.project_scope, receipt?.run, receipt?.evidence, receipt]) {
    if (!c || typeof c !== 'object') continue;
    if ((typeof c.project_id === 'string' && c.project_id !== r.identity.project_id) || (typeof c.org_id === 'string' && c.org_id !== r.identity.org_id)) {
      r.stop = true;
      throw new Error('run_identity_mismatch');
    }
  }
}
// 400/403/404/409 from scope resolution or create: a tool error naming the code (and candidates, if any).
function scopeError(error) {
  const hosted = error?.hosted;
  const code = typeof hosted?.code === 'string' ? hosted.code : typeof hosted?.error === 'string' ? hosted.error : '';
  if (!SCOPE_ERROR_CODES.has(code) && ![400, 403, 404, 409].includes(hosted?.status)) return null;
  const candidates = (Array.isArray(hosted?.candidates) ? hosted.candidates : []).slice(0, 10)
    .filter(c => c && typeof c.project_id === 'string')
    .map(c => `${String(c.display_name || 'unnamed').slice(0, 80)} (project_id ${c.project_id.slice(0, 64)}${typeof c.org_id === 'string' ? `, org_id ${c.org_id.slice(0, 64)}` : ''})`);
  const hint = { bad_request: 'pass project_id (and org_id when known)', forbidden: 'not a member of that Studio/project, or the selection does not match', not_found: 'no such project; pass the canonical project_id or the native UEFN GUID', conflict: 'ambiguous; pass org_id and the exact project_id' }[code] || 'pass org_id and the exact project_id';
  // The Worker's own actionable message (redacted, bounded) is shown when present.
  const detail = typeof hosted?.message === 'string' && hosted.message.trim() ? hosted.message.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300) : hint;
  return Object.assign(new Error(`playtest_project_scope_unresolved: ${code || hosted?.status || 'error'}; ${detail}${candidates.length ? `; candidates: ${candidates.join('; ')}` : ''}`), { candidates: hosted?.candidates || [] });
}

async function hostedStopRequested(r) {
  const result = await r.hosted.call('playtest_run_get', { ...r.scope, run_id: r.run_id });
  const remote = result.run || result;
  acceptRevision(r, remote);
  noteEvidenceBudget(r, result);
  return remote.stop_requested;
}

// VISL-553: the hosted run's evidence budget (playtest_run_get top-level evidence_budget
// {remaining_count, remaining_bytes}, committed plus pending). Only when the field is present
// (older Workers: unchanged behaviour). Selected frames use what is left after reserving the run
// logs, preflight, attachments (e.g. the authored report record), the witness, an error receipt
// and the final frame.
const EVIDENCE_BUDGET_REASONS = new Set(['run_evidence_count_limit', 'run_evidence_byte_limit']);
const RESERVE_JSON_BYTES = 192 * 1024;
function noteEvidenceBudget(r, result) {
  const budget = result?.evidence_budget ?? result?.run?.evidence_budget;
  if (!budget || !Number.isSafeInteger(budget.remaining_count) || budget.remaining_count < 0 || !Number.isSafeInteger(budget.remaining_bytes) || budget.remaining_bytes < 0) return;
  r.evidenceBudget = { remaining_count: budget.remaining_count, remaining_bytes: budget.remaining_bytes, at_count: r.hostedUploads || 0, at_bytes: r.hostedUploadBytes || 0 };
  r.evidenceBudgetInitial ||= { remaining_count: budget.remaining_count, remaining_bytes: budget.remaining_bytes };
}
async function evidenceReserve(args, scenario) {
  const witness = Object.values(scenario?.states || {}).some(state => state.rules.some(rule => rule.witness)) ? 1 : 0;
  const logs = args.collect_logs !== false ? PLAYTEST_LOG_SOURCES.length : 0;
  const attachments = Array.isArray(args.attachments) ? args.attachments : [];
  let attachmentBytes = 0;
  for (const attachment of attachments) attachmentBytes += (await stat(attachment.path).catch(() => null))?.size ?? 16 * 1024 * 1024;
  const json = logs + (args.preflight ? 1 : 0) + witness + 1;   // + 1 runner-error receipt
  return { count: json + attachments.length, bytes: json * RESERVE_JSON_BYTES + attachmentBytes };
}
// May this selected frame be uploaded? Non-final frames also leave room for the final frame.
function frameFitsBudget(r, bytes, final) {
  const b = r.evidenceBudget;
  if (!b) return true;
  const count = b.remaining_count - ((r.hostedUploads || 0) - b.at_count);
  const left = b.remaining_bytes - ((r.hostedUploadBytes || 0) - b.at_bytes);
  const reserve = r.evidenceReserve || { count: 0, bytes: 0 };
  const finalSlot = final ? 0 : 1, finalBytes = final ? 0 : bytes;
  return count - reserve.count - finalSlot >= 1 && left - reserve.bytes - finalBytes >= bytes;
}
function mutate(r, operation) {
  const next = r.mutations.then(operation);
  r.mutations = next.catch(() => {});
  return next;
}

function recovered(saved) {
  if (saved.owner !== owner()) throw new Error('run_caller_mismatch');
  const { owner: _owner, scope: _scope, ...view } = saved;
  return ['running', 'queued'].includes(saved.state)
    ? { ...view, state: 'interrupted', outcome: 'NOT_WITNESSED', reason: 'runner_process_restarted_no_automatic_replay' } : view;
}

async function claimExecution(dir, scope) {
  await mkdir(dir, { recursive: true });
  try { return recovered(JSON.parse(await readFile(join(dir, 'run.json'), 'utf8'))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  // This exclusive, durable claim also closes the window before the first
  // run.json write and rejects a second process that sees a queued remote run.
  let handle;
  try { handle = await open(join(dir, 'execution-claim.json'), 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const claim = JSON.parse(await readFile(join(dir, 'execution-claim.json'), 'utf8'));
    if (claim.owner !== owner()) throw new Error('run_caller_mismatch');
    return { state: 'interrupted', outcome: 'NOT_WITNESSED', reason: 'runner_process_restarted_no_automatic_replay' };
  }
  try { await handle.writeFile(JSON.stringify({ owner: owner(), scope })); await handle.sync(); }
  finally { await handle.close(); }
  return null;
}

function queueEvent(r, event, local_artifact) {
  const clean = redactEvidence(event), raw = JSON.stringify(clean);
  const bounded = Buffer.byteLength(raw) <= 4000 ? clean : {
    type: clean.type, step: clean.step, state: clean.state, image_sha256: clean.image_sha256,
    detail_omitted: true, local_artifact, detail_sha256: createHash('sha256').update(raw).digest('hex'),
  };
  const bytes = jsonBytes(bounded);
  // The complete step is retained locally; hosted reports explicitly disclose
  // omitted detail. Leave room for evidence metadata and the terminal record.
  if (r.eventBytes + bytes > 32000 || jsonBytes(r.events) + bytes > 20000) { r.omittedEvents++; return; }
  r.eventBytes += bytes; r.events.push(bounded);
}

// Local judge mode keeps media on this machine: logs, receipts, attachments and
// judged inference images are written under <run dir>/local-media and never uploaded.
// The run's selected screenshots (start/transition/final/error frames) are the one
// exception: they go to the run's private evidence unless the operator opts out
// with UEFN_PLAYTEST_LOCAL_MEDIA_ONLY=1 (VISL-560; delivery is independent of the judge).
export function localMediaOnly(env = process.env) {
  const raw = String(env.UEFN_PLAYTEST_LOCAL_MEDIA_ONLY ?? '').trim().toLowerCase();
  if (raw === '' || raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  throw new Error('invalid_UEFN_PLAYTEST_LOCAL_MEDIA_ONLY: 1 or 0');
}

async function retainLocally(r, value) {
  if (r.evidence.length >= 40 || r.evidenceBytes + value.bytes.length > 112 * 1024 * 1024) throw new Error('local_evidence_budget_reached');
  r.evidenceBytes += value.bytes.length;
  const dir = join(r.dir, 'local-media');
  await mkdir(dir, { recursive: true });
  const name = `${String(r.evidence.length).padStart(3, '0')}-${String(value.filename || 'evidence').replace(/[^\w.-]/g, '_').slice(0, 96)}`;
  await writeFile(join(dir, name), value.bytes);
  const item = { id: `local:${createHash('sha256').update(value.bytes).digest('hex').slice(0, 24)}`, retained: 'local', local_path: join('local-media', name), kind: value.kind, bytes: value.bytes.length, sha256: createHash('sha256').update(value.bytes).digest('hex') };
  r.evidence.push(item);
  return { evidence: item };
}

async function upload(r, scope, value, { screenshot = false } = {}) {
  if (r.mediaLocal && !(screenshot && r.screenshotsHosted)) return retainLocally(r, value);
  return mutate(r, async () => {
    const text = value.contentType?.startsWith('text/') || value.contentType === 'application/json';
    const estimated = 1200 + (text ? jsonBytes(value.bytes.toString('utf8').slice(0, 12000)) : 0);
    if (r.evidence.length >= 40 || r.evidenceBytes + value.bytes.length > 112 * 1024 * 1024 || r.evidenceMetadataBytes + estimated > 65000) throw new Error('local_evidence_budget_reached');
    // Charge the attempted bytes even if transport is uncertain: do not retry.
    r.evidenceBytes += value.bytes.length; r.evidenceMetadataBytes += estimated;
    const receipt = await r.hosted.upload({ ...r.scope, run_id: r.run_id, client_id: r.client_id, ...(scope.captured_at ? { captured_at: scope.captured_at } : {}) }, value);
    r.hostedUploads = (r.hostedUploads || 0) + 1; r.hostedUploadBytes = (r.hostedUploadBytes || 0) + value.bytes.length;
    acceptRevision(r, receipt); r.evidence.push(receipt.evidence || receipt);
    return receipt;
  });
}

async function persist(r, overrides = {}) {
  await mkdir(r.dir, { recursive: true });
  const path = join(r.dir, 'run.json');
  await writeFile(path + '.tmp', JSON.stringify({ ...snapshot(r), ...overrides, owner: r.owner, scope: r.scope }, null, 2));
  await rename(path + '.tmp', path);
}

async function update(r, fields = {}) {
  return mutate(r, async () => {
    if (jsonBytes(fields) > 34000) throw new Error('local_event_batch_budget_exceeded');
    const result = await r.hosted.call('playtest_run_update', { ...r.scope, run_id: r.run_id, client_id: r.client_id, expected_revision: r.revision, event_id: randomUUID(), ...fields });
    acceptRevision(r, result);
    return result.run || result;
  });
}

async function witnessStart(scenario) {
  const result = new Map();
  for (const s of Object.values(scenario?.states || {})) for (const rule of s.rules) if (rule.witness) {
    const path = resolve(rule.witness.path);
    if (!/\.(log|txt)$/i.test(path) || /(?:secret|token|password|credential|[\\/]\.env)/i.test(path)) throw new Error('witness_log_path_refused');
    const meta = await stat(path).catch(() => null);
    result.set(path, { size: meta?.size || 0, ino: meta?.ino || null });
  }
  return result;
}

async function witnessSince(w, starts) {
  const path = resolve(w.path), start = starts.get(path);
  const meta = await stat(path).catch(() => null);
  if (!meta || !start || (start.ino !== null && start.ino !== meta.ino) || meta.size < start.size) return { verified: false, reason: 'log_missing_or_rotated' };
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(meta.size - start.size, 1024 * 1024));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, Math.max(start.size, meta.size - buffer.length));
    return { verified: buffer.subarray(0, bytesRead).toString('utf8').includes(w.text), kind: 'log_contains', path, start_offset: start.size, end_offset: meta.size, text: w.text };
  } finally { await handle.close(); }
}

async function saveFrame(r, frame, label) {
  if (r.savedFrames.has(frame)) return;
  if (r.savedFrameCount >= (['final', 'error'].includes(label) ? 12 : 10)) { r.omittedFrames++; return; }
  const extension = frame.mimeType === 'image/jpeg' ? 'jpg' : 'png';
  const filename = `${String(r.steps).padStart(4, '0')}-${label}.${extension}`;
  const hostedFrame = !r.mediaLocal || r.screenshotsHosted;
  if (hostedFrame && (r.evidenceBudgetExhausted || !frameFitsBudget(r, frame.image.length, ['final', 'error'].includes(label)))) {
    // Saved locally without a hosted slot, and not marked saved, so it can still be promoted as the
    // final frame; the hosted budget is reserved for logs, the report record and receipts.
    if ((r.localOnlyFrames = (r.localOnlyFrames || 0) + 1) <= 64) await writeFile(join(r.dir, filename), frame.image);
    r.framesSkippedForBudget = (r.framesSkippedForBudget || 0) + 1; r.omittedFrames++;
    return null;
  }
  r.savedFrames.add(frame); r.savedFrameCount++;
  await writeFile(join(r.dir, filename), frame.image);
  const eligible = r.rememberEditorFrame && r.verifiedEditorFrame === frame;
  const captured_at = eligible ? new Date(frame.out.captured_at).toISOString() : frame.out.captured_at;
  let receipt;
  try {
    receipt = await upload(r, { captured_at }, { bytes: frame.image, filename, kind: 'screenshot', contentType: frame.mimeType }, { screenshot: true });
  } catch (error) {
    if (error?.status === 413 && EVIDENCE_BUDGET_REASONS.has(error.reason)) {
      // Stop uploading frames; the run itself continues.
      r.evidenceBudgetExhausted = error.reason; r.omittedFrames++;
      if (Number.isSafeInteger(error.limit)) r.evidenceBudgetLimit = error.limit;
      if (r.evidenceWarnings.length < 8) r.evidenceWarnings.push(`evidence budget exhausted: ${error.reason}${Number.isSafeInteger(error.limit) ? ` (limit ${error.limit})` : ''}`);
      return null;
    }
    throw error;
  }
  if (eligible) r.rememberEditorFrame({ frame, evidence: receipt.evidence, scope: r.scope, run_id: r.run_id, client_id: r.client_id, captured_at });
  return receipt;
}

export async function reviewScene(args = {}, deps = {}) {
  // Console windows go to a judge only through the playtest console preflight; refuse them here,
  // as source or reference, before any judge probe, capture or upload.
  for (const s of [args.source, args.reference_source]) if (typeof s === 'string' && s.startsWith('console:')) throw refusal('console_source_requires_playtest_preflight');
  const hosted = deps.hosted || new PlaytestHostedClient();
  const judge = playtestJudge(hosted, deps);
  const checks = args.checks ?? (args.reference_path !== undefined ? ['concept_match'] : ['layout']);
  if (judge.kind === 'local') {
    // Refuse before any capture: local judging answers typed questions only.
    assertLocalQuestions(args.questions, checks);
    await judge.ready();
  }
  const source = args.source || 'uefn';
  if (deps.editorBinding && source !== 'uefn') throw refusal('capture_not_bound_to_editor');
  const hasReferencePath = args.reference_path !== undefined;
  if (hasReferencePath && (currentCaller() || deps.editorBinding)) throw new Error('reference_path_requires_local_stdio');
  if (hasReferencePath && args.reference_source) throw new Error('supply_reference_path_or_reference_source');
  if (deps.editorBinding && ['uefn', 'fortnite'].includes(args.reference_source)) throw refusal('capture_not_bound_to_editor');
  const localReference = hasReferencePath ? await readLocalReference(args.reference_path) : null;
  const frame = await (deps.capture || capturePlaytestFrame)({ source, window: projectCaptureWindow(deps.boundWindow) || args.window });
  if (deps.editorBinding) assertBoundCapture(frame, deps.editorBinding, source);
  const images = [{ id: 'frame', role: 'current', format: frame.mimeType === 'image/jpeg' ? 'jpeg' : 'png', data_base64: frame.image.toString('base64') }];
  if (localReference) {
    if (frame.image.length + localReference.bytes.length > MAX_IMAGE_BYTES) throw new Error('reference_images_exceed_review_limit');
    images.push({ id: 'reference', role: 'reference', format: localReference.format, data_base64: localReference.bytes.toString('base64') });
  } else if (args.reference_source) {
    const ref = await (deps.capture || capturePlaytestFrame)({ source: args.reference_source });
    images.push({ id: 'reference', role: 'reference', format: ref.mimeType === 'image/jpeg' ? 'jpeg' : 'png', data_base64: ref.image.toString('base64') });
  }
  const result = await judge.review({ project_id: args.project_id, org_id: args.org_id, request_id: args.request_id || randomUUID(), images, checks, kind: args.kind, target: args.target, questions: args.questions, box_gates: args.box_gates, thresholds: args.thresholds, metrics: args.metrics, context: redactEvidence(args.context || {}) });
  return { ...result, ...(judge.kind === 'local' ? localCheckPlan({ questions: args.questions, checks }) : {}), capture: frame.out };
}

export async function runPlaytest(args, deps = {}) {
  const control = args?.mode === 'control';
  if (control && (startingControl || [...runs.values()].some(r => r.state === 'running' && r.mode === 'control'))) throw new Error('local_input_runner_already_active');
  if (control) startingControl = true;
  try { return await startPlaytest(args, deps); }
  finally { if (control) startingControl = false; }
}

async function startPlaytest(args, deps) {
  if (!args?.project_id) throw new Error('project_id_required');
  // Console platforms (BMON-1313) are refused unless every console gate passes, before any
  // judge probe, capture or hosted run record. pc keeps the existing behavior.
  const platform = args.platform ?? 'pc';
  if (!PLATFORMS.includes(platform)) throw refusal('invalid_playtest_platform');
  let consoleRun = null;
  {
    const recipeP = typeof args.scenario === 'object' ? args.scenario : builtInScenario(args.scenario || 'observe', args);
    const scenarioP = recipeP ? validateScenario(recipeP) : null;
    if (platform === 'pc') assertPcScenario(scenarioP);
    else {
      if ((args.mode || 'observe') === 'control' && !scenarioP) throw new Error('control_requires_scenario');
      consoleRun = await assertConsoleReady({ platform, source: args.source, scenario: scenarioP, mode: args.mode || 'observe' }, { ...deps, bridge: deps.bridge || callBridge });
    }
  }
  const versionReceipt = privateVersionReceipt(args);
  const mediaOnlyLocal = localMediaOnly(deps.env || process.env);
  // Judge selection is client configuration only (UEFN_PLAYTEST_JUDGE); no tool argument selects it.
  const judgeKind = judgeMode(deps.env || process.env);
  // Local + control is allowed only for the operator's opt-in control benchmark; the pin and the
  // per-run reachability probe (ready() below) are still required before capture or run create.
  const benchmark = judgeKind === 'local' && (args.mode || 'observe') === 'control' && localControlBenchmark(deps.env || process.env);
  if (benchmark) {
    // The benchmark is a local-operator path only: local stdio caller, no editor relay binding,
    // and the Fortnite client window. Checked before any route probe, capture or run record.
    if (currentCaller()) throw new Error('local_control_benchmark_requires_local_stdio');
    if (deps.editorBinding) throw new Error('local_control_benchmark_not_on_editor_relay');
    if ((args.source || 'fortnite') !== 'fortnite') throw new Error('local_control_benchmark_requires_fortnite_source');
  }
  if (judgeKind === 'local') {
    // Local answers are advisory by default: observe only, typed questions only, gateway checked,
    // all before any capture or hosted run record.
    if ((args.mode || 'observe') !== 'observe' && !benchmark) throw new Error('local_judge_observe_only: control mode is refused while UEFN_PLAYTEST_JUDGE=local (set UEFN_PLAYTEST_LOCAL_CONTROL_BENCHMARK=1 for the opt-in benchmark)');
    const recipe0 = typeof args.scenario === 'object' ? args.scenario : builtInScenario(args.scenario || 'observe', args);
    const scenario0 = recipe0 ? validateScenario(recipe0) : null;
    assertLocalQuestions(scenario0?.states[scenario0.initial]?.questions, args.checks ?? (scenario0 ? [] : ['gameplay']));
    await playtestJudge(deps.hosted || {}, deps).ready();
  }
  if (deps.editorBinding) {
    if (args.source !== undefined && args.source !== 'uefn') throw refusal('capture_not_bound_to_editor');
    const frame = await (deps.capture || capturePlaytestFrame)({ source: 'uefn', window: projectCaptureWindow(deps.boundWindow) });
    assertBoundCapture(frame, deps.editorBinding, 'uefn');
    deps = { ...deps, boundWindow: projectCaptureWindow(frame.out.window) };
    args = { ...args, source: 'uefn' };
  }
  const mode = args.mode || 'observe';
  if (!['observe', 'control'].includes(mode)) throw new Error('invalid_playtest_mode');
  const source = args.source || 'fortnite';
  if (mode === 'control' && !consoleRun && !['fortnite', 'uefn'].includes(source)) throw new Error('stream_has_no_verified_input_mapping');
  const recipe = typeof args.scenario === 'object' ? args.scenario : builtInScenario(args.scenario || 'observe', args);
  const scenario = recipe ? validateScenario(recipe) : null;
  if (mode === 'control' && !scenario) throw new Error('control_requires_scenario');
  if (benchmark) assertBenchmarkActions(scenario);
  else if (scenario && Object.values(scenario.states).some(st => st.rules.some(rule => rule.action?.type === 'stop'))) throw new Error('stop_action_is_benchmark_only');
  const limits = playtestLimits(args.limits);
  if (limits.max_steps > 500) throw new Error('hosted_limit_max_steps_500');
  if (scenario && jsonBytes(scenario) > 16000) throw new Error('scenario_definition_exceeds_16k');
  if (args.attachments !== undefined && (!Array.isArray(args.attachments) || args.attachments.length > 16 || args.attachments.some(a => !a || Object.keys(a).some(k => !['path', 'kind'].includes(k)) || typeof a.path !== 'string' || a.path.length > 4096 || (a.kind !== undefined && (typeof a.kind !== 'string' || a.kind.length > 64))))) throw new Error('invalid_playtest_attachments');
  const metadata = redactEvidence({ ...args.metadata, scenario_definition: scenario, mode, source, platform, ...(consoleRun ? { console: { route: consoleRun.route, capture_target: consoleRun.target, capture_receipt: consoleRun.capture_receipt, control_receipt: consoleRun.control_receipt, action_map_review: consoleRun.map.review, input_vocabulary: 'controller' } } : {}), judge: judgeKind, ...(judgeKind === 'local' ? { media: 'retained_locally', screenshots: mediaOnlyLocal ? 'local' : 'run_evidence', judge_calibrated: false, judge_advisory: !benchmark, ...(benchmark ? { benchmark: true } : {}), checks_unsupported: Array.isArray(args.checks) ? args.checks.filter(c => typeof c === 'string') : [] } : {}), island_code: args.code, private_version_receipt: versionReceipt, hostname: hostname(), agent: args.agent || process.env.BRAINMON_AGENT_NAME || process.env.AGENT_NAME || null, client_version: '1.0.0' });
  if (jsonBytes(metadata) > 24000) throw new Error('playtest_metadata_exceeds_24k');
  if ([...runs.values()].some(r => r.state === 'running' && r.mode === 'control' && mode === 'control')) throw new Error('local_input_runner_already_active');
  const bridge = deps.bridge || callBridge;
  let inputMaxAge = null, holdMax = LEGACY_BRIDGE_HOLD_MAX_MS, inputCancel = false, pttKey = null;
  // Console runs never take this PC input path (console control is off).
  if (mode === 'control' && !consoleRun) {
    const configuredInputMaxAge = inputMaxAgeSetting(deps.env || process.env);
    const actions = new Set(Object.values(scenario.states).flatMap(state => state.rules.map(rule => rule.action?.type)));
    const gamepad = actions.has('gamepad');
    const health = await bridge(gamepad ? { cmd: 'ping', probe_gamepad: true } : { cmd: 'ping' });
    if (!health?.capabilities?.window_input) throw new Error('scoped_window_input_bridge_required: update the local bridge');
    inputMaxAge = effectiveInputMaxAge(configuredInputMaxAge, health.capabilities);
    for (const type of ['mouse_hold', 'ptt']) {
      if (actions.has(type) && !health.capabilities[type]) throw new Error(`${type}_bridge_required: update the local bridge`);
    }
    const advertisedHold = health.capabilities.hold_max_ms;
    holdMax = Number.isSafeInteger(advertisedHold) && advertisedHold >= 1 ? advertisedHold : LEGACY_BRIDGE_HOLD_MAX_MS;
    inputCancel = health.capabilities.input_cancel === true;
    for (const rule of Object.values(scenario.states).flatMap(state => state.rules)) {
      const a = rule.action;
      if (['hold', 'ptt'].includes(a?.type) && a.ms > holdMax) throw new Error(`${a.type}_duration_bridge_cap_${holdMax}: update the local bridge`);
    }
    if (actions.has('voice')) {
      if (!inputCancel || health.capabilities.input_status !== true || !Number.isSafeInteger(advertisedHold)) throw new Error('voice_bridge_required: update the local bridge (needs hold_max_ms, input_cancel and input_status)');
      pttKey = pttKeySetting(deps.env || process.env);
      if (!pttKey && Object.values(scenario.states).some(state => state.rules.some(rule => rule.action?.type === 'voice' && !rule.action.key))) throw new Error('voice_requires_ptt_key: set UEFN_PLAYTEST_PTT_KEY or the action key');
    }
    if (gamepad && health.gamepad?.available !== true) {
      throw new Error(`gamepad_unavailable: ${health.gamepad?.reason || 'probe_not_supported'}; choose a keyboard/mouse scenario or use a supported Windows seat`);
    }
  }
  const hosted = deps.hosted || new PlaytestHostedClient();
  const judge = playtestJudge(hosted, deps);
  const client_id = args.client_id || `uefn-mcp-${hostname()}`;
  let scope = { project_id: args.project_id, ...(args.org_id ? { org_id: args.org_id } : {}) };
  const request_id = args.request_id || randomUUID();
  const starts = await witnessStart(scenario);
  const logStart = await startLogCollection(args.collect_logs !== false, deps.evidence);
  const scenarioLabel = scenario?.name || 'Observe';
  if (typeof scenarioLabel !== 'string' || scenarioLabel.length < 1 || scenarioLabel.length > 200) throw new Error('playtest_scenario_name_exceeds_200');
  const createArgs = { client_id, request_id, scenario: scenarioLabel, limits: { max_steps: limits.max_steps, max_duration_ms: limits.max_seconds * 1000 }, metadata };
  let created, identity = null;
  try {
    // Editor-relay runs are already bound to a verified project; they create directly.
    if (!deps.editorBinding) {
      const schema = await (hosted.toolInputSchema ? hosted.toolInputSchema('playtest_run_create') : null);
      if (!schema?.properties || !Object.hasOwn(schema.properties, 'resolve_scope')) {
        throw new Error('playtest_project_scope_unsupported: hosted playtest service does not support project scope resolution yet');
      }
      const resolved = await hosted.call('playtest_run_create', { ...scopeRequest(args), resolve_scope: true, ...createArgs });
      identity = projectScope(resolved);
      if (!identity || resolved.run || resolved.run_id) throw new Error('playtest_project_scope_unresolved: no project_scope returned');
      scope = { org_id: identity.org_id, project_id: identity.project_id };   // frozen
    }
    created = await hosted.call('playtest_run_create', { ...scope, ...createArgs });
    const echoed = projectScope(created);
    if (identity && (!echoed || echoed.org_id !== identity.org_id || echoed.project_id !== identity.project_id)) throw new Error('playtest_run_scope_remapped');
  } catch (error) { throw scopeError(error) || error; }
  const remote = created.run || created;
  const id = safeId(remote.run_id || remote.id);
  if (runs.has(id)) { const existing = runs.get(id); if (existing.owner !== owner()) throw new Error('run_caller_mismatch'); return snapshot(existing); }
  if (created.replayed || remote.lifecycle !== 'queued') return { ...remote, local_execution: 'not_replayed' };
  const dir = join(base(), id), prior = await claimExecution(dir, scope);
  if (prior) return { run_id: id, ...prior, local_execution: 'not_replayed' };
  const r = { run_id: id, client_id, scope, identity, hosted, judge, holdMax, inputCancel, pttKey, evidenceReserve: await evidenceReserve(args, scenario), mediaLocal: judge.kind === 'local', screenshotsHosted: !mediaOnlyLocal && Boolean(scope.project_id), benchmark, stepTimings: [], inputMaxAge, owner: owner(), dir, state: 'running', mode, source, console: consoleRun, scenarioState: scenario?.initial, outcome: null, steps: 0, inputs: 0, revision: remote.revision ?? 0, started_at: new Date().toISOString(), evidence: [], timings: [], stop: false, dashboard_url: remote.dashboard_url || created.dashboard_url,
    mutations: Promise.resolve(), logStart, events: [], eventBytes: 0, omittedEvents: 0, omittedFrames: 0, savedFrames: new WeakSet(), savedFrameCount: 0, evidenceBytes: 0, evidenceMetadataBytes: 0, evidenceWarnings: [] };
  if (deps.editorBinding && source === 'uefn' && mode === 'observe') r.rememberEditorFrame = deps.rememberEditorFrame;
  noteEvidenceBudget(r, created);   // returned beside the run by VISL-553/568 Workers
  runs.set(id, r); await persist(r);
  r.task = execute(r, args, scenario, limits, starts, { ...deps, bridge })
    .then(() => finish(r, args, deps), error => finish(r, args, deps, error))
    .catch(async error => { r.state = 'failed'; r.outcome = 'ERROR'; r.syncError = errorText(error); await persist(r).catch(() => {}); });
  return snapshot(r);
}

async function execute(r, args, scenario, limits, starts, deps) {
  const capture = deps.capture || capturePlaytestFrame, started = Date.now();
  const deadline = started + limits.max_seconds * 1000;
  const canSendInput = () => !r.stop && Date.now() < deadline;
  await update(r, { lifecycle: 'running', event: { type: 'started', source: r.source, editor_lock: false } });
  let previousHash, unchanged = 0, lastRule = '', repeated = 0, window;
  for (; r.steps < limits.max_steps && Date.now() < deadline; ) {
    if (r.stop) { r.outcome = 'STOPPED'; r.reason = 'local_stop'; break; }
    if (r.steps % 5 === 0 && await hostedStopRequested(r)) { r.outcome = 'STOPPED'; r.reason = 'hosted_stop'; break; }
    const tick = Date.now();
    const frame = await capture({ source: r.source, window: window || projectCaptureWindow(deps.boundWindow), ...(r.console ? { admission: r.console } : {}) });
    // A frame becomes run evidence (lastFrame, saved on finish) only after every capture check
    // passes; a stop during capture or a rejected frame leaves it out of the evidence.
    if (r.stop) { r.outcome = 'STOPPED'; r.reason = 'local_stop'; break; }
    if (deps.editorBinding) assertBoundCapture(frame, deps.editorBinding, r.source);
    if (!captureFresh(frame.out)) throw new Error('stale_capture');
    if (r.console) assertConsoleFrame(frame, r.console, window);
    r.lastFrame = frame;
    if (frame.out.window) window = Object.fromEntries(['hwnd', 'pid', 'process_started'].map(k => [k, frame.out.window[k]]));
    unchanged = previousHash === frame.out.sha256 ? unchanged + 1 : 0; previousHash = frame.out.sha256;
    const state = scenario?.states[r.scenarioState];
    const questions = { ...state?.questions,
      runner_login: { type: 'noul', instructions: 'Does @image:frame show an expired login, account sign-in, password entry or authentication error?' },
      runner_disconnect: { type: 'noul', instructions: 'Does @image:frame show a disconnected or crashed game?' },
    };
    const box_gates = { ...state?.box_gates };
    for (const rule of state?.rules || []) if (usesPoint(rule.action?.type)) box_gates[rule.action.box] = { presence: rule.action.presence };
    const judgeStarted = Date.now();
    let judged;
    try { judged = await r.judge.review({ ...r.scope, request_id: `${r.run_id}-${r.steps}`, images: [{ id: 'frame', role: 'current', format: frame.mimeType === 'image/jpeg' ? 'jpeg' : 'png', data_base64: frame.image.toString('base64') }], questions, box_gates, ...(r.console ? { context: consoleJudgeContext(r.console) } : {}), checks: r.judge.kind === 'local' ? (Array.isArray(args.checks) ? args.checks : []) : (scenario ? [] : (args.checks || ['gameplay'])), target: args.target }); }
    catch (error) {
      if (r.benchmark) r.stepTimings.push({ step: r.steps + 1, phase: 'model', reason: String(error?.message || error).slice(0, 200), model_decision_ms: Date.now() - judgeStarted });
      throw error;
    }
    if (r.stop) { r.outcome = 'STOPPED'; r.reason = 'local_stop'; break; }
    const answers = judged.answers;
    const modelDecisionMs = Date.now() - judgeStarted;
    // Benchmark timing phases are disjoint: model_decision_ms (judge call total, of which probe_ms is
    // the route probe and model_request_ms the inference), pre_press_ms (freshness/identity checks,
    // EXCLUDING recapture_ms), recapture_ms (the single exact-frame recapture capture) and input_ms.
    const modelPhases = { model_decision_ms: modelDecisionMs, probe_ms: judged?.probe_ms ?? null, model_request_ms: judged?.model_request_ms ?? null };
    let observed = false;
    if (r.judge.kind === 'local') {
      r.checksUnsupported = judged.checks_unsupported || [];
      // Advisory observation only: never applied to runner stops, rule transitions or input.
      r.steps++; r.timings.push(Date.now() - tick);
      const event = { type: 'observation', step: r.steps, state: r.scenarioState, image_sha256: frame.out.sha256, captured_at: frame.out.captured_at, model: judged.model, served_backend: judged.served_backend, calibrated: false, advisory: !r.benchmark, ...(r.benchmark ? { benchmark: true } : {}), status: judged.status, answers, invalid: judged.invalid, checks_run: judged.checks_run, checks_unsupported: judged.checks_unsupported };
      const localArtifact = `${String(r.steps).padStart(4, '0')}-observation.json`;
      await writeFile(join(r.dir, localArtifact), JSON.stringify(redactEvidence(event)));
      queueEvent(r, event, localArtifact);
      if (judged.status !== 'reviewed' && r.benchmark) r.stepTimings.push({ step: r.steps, phase: 'validation', reason: judged.reason || 'local_answers_invalid', ...modelPhases });
      if (judged.status !== 'reviewed') { r.outcome = 'CONTROLLER_REVIEW'; r.reason = `${judged.reason || 'local_answers_invalid'}:${(judged.invalid || []).map(i => `${i.id}=${i.reason}`).join(',').slice(0, 400)}`; break; }
      if (r.steps === 1) await saveFrame(r, frame, 'start');
      if (r.benchmark) {
        // Opt-in control benchmark: validated local answers drive the same stops, rules and guarded
        // input path as hosted answers below. Every control guard stays unchanged.
        observed = true;
      } else {
      if (r.steps % 5 === 0) {
        if (r.events.length) { await update(r, { event: { type: 'batch', events: r.events }, metrics: { steps: r.steps, inputs: r.inputs } }); r.events = []; }
        await persist(r);
      }
      await wait(limits.settle_ms);
      continue;
      }
    }
    if (!observed) {
      if (!answers || judged.status === 'error') throw new Error('jev_no_completed_judgment');
      r.steps++; r.timings.push(Date.now() - tick);
      const event = { type: 'observation', step: r.steps, state: r.scenarioState, image_sha256: frame.out.sha256, captured_at: frame.out.captured_at, model: judged.model, answers, interpretation: judged.observations };
      const localArtifact = `${String(r.steps).padStart(4, '0')}-observation.json`;
      await writeFile(join(r.dir, localArtifact), JSON.stringify(redactEvidence(event)));
      queueEvent(r, event, localArtifact);
    }
    if (answers.runner_login?.noul >= 0.7) { r.outcome = 'NOT_WITNESSED'; r.reason = 'owner_sign_in_required'; break; }
    if (answers.runner_disconnect?.noul >= 0.8) { r.outcome = 'NOT_WITNESSED'; r.reason = 'client_disconnected'; break; }
    if (r.rememberEditorFrame) r.verifiedEditorFrame = frame;
    if (scenario) {
      const decision = decideStep(state, answers);
      if (decision.kind === 'review') { r.outcome = 'CONTROLLER_REVIEW'; r.reason = decision.reason; break; }
      const rule = decision.rule;
      if (rule.outcome) {
        const witness = rule.witness ? await witnessSince(rule.witness, starts) : null;
        r.outcome = rule.outcome === 'PASS' && !witness?.verified ? 'NOT_WITNESSED' : rule.outcome;
        if (witness?.verified) {
          const receipt = await upload(r, { ...r.scope, run_id: r.run_id, client_id: r.client_id }, { bytes: Buffer.from(JSON.stringify(redactEvidence(witness))), filename: 'terminal-witness.json', kind: 'deterministic', contentType: 'application/json' });
          const item = receipt.evidence || receipt;
          r.checks = [{ id: 'terminal-log-witness', status: 'PASS', kind: 'deterministic', evidence_ids: [item.id], detail: 'Declared marker occurred in newly appended log bytes during this run.' }];
        }
        queueEvent(r, { type: 'terminal', outcome: r.outcome, witness }); break;
      }
      const fingerprint = `${r.scenarioState}:${state.rules.indexOf(rule)}`;
      repeated = lastRule === fingerprint ? repeated + 1 : 0; lastRule = fingerprint;
      if (repeated >= limits.no_progress_steps || unchanged >= limits.no_progress_steps) { r.outcome = 'CONTROLLER_REVIEW'; r.reason = 'no_progress'; break; }
      if (rule.action && r.mode !== 'control') { r.outcome = 'CONTROLLER_REVIEW'; r.reason = 'scenario_requires_control_mode'; break; }
      if (rule.action && r.mode === 'control') {
        let action = { ...rule.action }, controller;
        if (action.type === 'controller') {
          // Console runs only: the typed choice resolves through the reviewed action map.
          const resolved = resolveControllerAction(action, answers, state, r.console);
          if (resolved.review) { r.outcome = 'CONTROLLER_REVIEW'; r.reason = resolved.review; break; }
          action = resolved.dispatch; controller = resolved.controller;
        }
        if (action.type === 'stop') {
          // A `stop` choice ends the run before any input; recorded, never dispatched.
          r.outcome = 'STOPPED'; r.reason = r.benchmark ? 'benchmark_stop' : 'scenario_stop';
          if (r.benchmark) r.stepTimings.push({ step: r.steps, action: 'stop', phase: 'stop', ...modelPhases, pre_press_ms: 0, recapture_ms: 0, input_ms: 0 });
          queueEvent(r, { type: 'terminal', outcome: r.outcome, reason: r.reason }); break;
        }
        const prePressStarted = Date.now(); let recaptureMs = 0, inputStarted = null;
        // Early exits before input (hosted stop, local stop, deadline) still record the attempted step.
        const benchStop = reason => { if (r.benchmark) r.stepTimings.push({ step: r.steps, action: action.type === 'key' || action.type === 'hold' ? `${action.type}:${action.key}` : action.type, phase: 'pre_press', reason, ...modelPhases, pre_press_ms: Date.now() - prePressStarted - recaptureMs, recapture_ms: recaptureMs, input_ms: 0 }); };
        if (action.type === 'wait') await wait(action.ms);
        else try {
          if (!window || !frame.out.shot) throw new Error('fresh_window_required_for_input');
          if (usesPoint(action.type)) {
            const center = guardedBox(answers[action.box], answers[action.presence]);
            action.x = Math.round(center.x * frame.out.width);
            action.y = Math.round(center.y * frame.out.height);
            delete action.box; delete action.presence;
          }
          let inputFrame = frame, inputCaptureStarted = tick;
          // With no input age limit (default) the judged frame's scoped shot is pressed as-is;
          // the bridge still checks shot, identity, foreground and hit-test before dispatch.
          const ageLimited = r.inputMaxAge !== null;
          if (ageLimited && !captureFresh(frame.out, r.inputMaxAge, tick) && canSendInput()) {
            // Check for a hosted stop before refreshing so dispatch needs no
            // network round trip after taking the new shot.
            if (await hostedStopRequested(r)) { r.outcome = 'STOPPED'; r.reason = 'hosted_stop'; benchStop('hosted_stop'); break; }
            if (canSendInput()) {
              const judgedWindow = projectCaptureWindow(frame.out.window);
              if (!judgedWindow || Object.keys(judgedWindow).length !== 3 || !isDeepStrictEqual(judgedWindow, window)) {
                throw new Error('fresh_window_required_for_input');
              }
              inputCaptureStarted = Date.now();
              try {
                inputFrame = await capture({ source: r.source, window: judgedWindow, ...(r.console ? { admission: r.console } : {}) });
              } catch (error) {
                if (canSendInput()) throw error;
              } finally {
                // Measured even when the recapture throws, so pre_press_ms never absorbs it.
                recaptureMs = Date.now() - inputCaptureStarted;
              }
              if (canSendInput()) {
                if (deps.editorBinding) assertBoundCapture(inputFrame, deps.editorBinding, r.source);
                if (r.console) assertConsoleFrame(inputFrame, r.console, judgedWindow);
                assertMatchingInputCapture(frame, inputFrame, judgedWindow);
              }
            }
          }
          if (!canSendInput()) { r.outcome = r.stop ? 'STOPPED' : 'NOT_WITNESSED'; r.reason = 'stopped_before_input'; benchStop('stopped_before_input'); break; }
          if (ageLimited && !captureFresh(inputFrame.out, r.inputMaxAge, inputCaptureStarted)) throw new Error('fresh_window_required_for_input');
          inputStarted = Date.now(); const prePressMs = inputStarted - prePressStarted - recaptureMs;
          const request = { cmd: 'window_input', shot: inputFrame.out.shot, window, action, ...(ageLimited ? { max_age_ms: r.inputMaxAge } : {}) };
          const receipt = action.type === 'voice' ? await voiceInput(r, deps, request, deadline, canSendInput) : await heldInput(r, deps, request, deadline);
          const inputMs = Date.now() - inputStarted;
          if (!receipt?.ok && !canSendInput() && receipt?.error !== 'ptt_release_unconfirmed') {
            // Stop or the run deadline released a held key / stopped a voice line mid-action.
            queueEvent(r, { type: 'input', step: r.steps, action, receipt, interrupted: true });
            r.outcome = r.stop ? 'STOPPED' : 'NOT_WITNESSED'; r.reason = 'stopped_during_input'; break;
          }
          if (receipt?.error === 'ptt_release_unconfirmed') queueEvent(r, { type: 'input', step: r.steps, action, receipt, release_unconfirmed: true });
          if (!receipt?.ok) throw new Error(`scoped_input_refused: ${receipt?.error || 'unknown'}`);
          const recapture = inputFrame === frame ? {} : { recapture: { shot: inputFrame.out.shot, captured_at: inputFrame.out.captured_at, image_sha256: inputFrame.out.sha256 } };
          const timing = r.benchmark ? { timings: { ...modelPhases, pre_press_ms: prePressMs, recapture_ms: recaptureMs, input_ms: inputMs } } : {};
          if (r.benchmark) r.stepTimings.push({ step: r.steps, action: action.type === 'key' || action.type === 'hold' ? `${action.type}:${action.key}` : action.type, ...timing.timings });
          r.inputs++; queueEvent(r, { type: 'input', step: r.steps, action, ...(controller ? { controller } : {}), receipt, ...recapture, ...timing });
        } catch (error) {
          if (r.benchmark) {
            const now = Date.now();
            r.stepTimings.push({ step: r.steps, action: action.type === 'key' || action.type === 'hold' ? `${action.type}:${action.key}` : action.type, phase: inputStarted ? 'input' : 'pre_press',
              reason: String(error?.message || error).slice(0, 200), ...modelPhases,
              pre_press_ms: (inputStarted ?? now) - prePressStarted - recaptureMs, recapture_ms: recaptureMs, input_ms: inputStarted ? now - inputStarted : 0 });
          }
          throw error;
        }
      }
      if (rule.next && rule.next !== r.scenarioState) { await saveFrame(r, frame, 'transition'); r.scenarioState = rule.next; }
    }
    // Upload only after this frame's action; a slow upload must not age the
    // screenshot used by the scoped input guard.
    if (r.steps === 1) await saveFrame(r, frame, 'start');
    if (r.steps % 5 === 0) {
      if (r.events.length) { await update(r, { event: { type: 'batch', events: r.events }, metrics: { steps: r.steps, inputs: r.inputs } }); r.events = []; }
      await persist(r);
    }
    await wait(limits.settle_ms);
  }
  r.outcome ||= r.mode === 'observe' ? 'OBSERVED' : 'NOT_WITNESSED';
  r.reason ||= 'budget_or_scenario_complete';
}

async function finish(r, args, deps, error) {
  const scope = { ...r.scope, run_id: r.run_id, client_id: r.client_id };
  const warning = e => { if (r.evidenceWarnings.length < 8) r.evidenceWarnings.push(errorText(e).slice(0, 300)); };
  if (error) {
    r.outcome = 'ERROR'; r.reason = errorText(error);
    const evidence = Buffer.from(JSON.stringify({ type: 'runner_error', message: r.reason, step: r.steps, scenario_state: r.scenarioState, captured_at: r.lastFrame?.out.captured_at, image_sha256: r.lastFrame?.out.sha256 }));
    try {
      await writeFile(join(r.dir, 'runner-error.json'), evidence);
      await upload(r, scope, { bytes: evidence, filename: 'runner-error.json', kind: 'client_log', contentType: 'application/json' });
    } catch (failure) { warning(failure); }
  }
  if (r.lastFrame) { try { await saveFrame(r, r.lastFrame, error ? 'error' : 'final'); } catch (failure) { warning(failure); } }
  // The collector's upload adapter joins the same queue as stop/update. Each
  // receipt is accounted exactly once; collection is never replayed on error.
  try {
    const manifest = await collectPlaytestEvidence(args, r.logStart, scope, { upload: (s, value) => upload(r, s, value) }, receipt => acceptRevision(r, receipt), deps.evidence);
    r.evidenceManifest = manifest.slice(0, 32).map(item => ({ source: String(item.source).slice(0, 64), status: String(item.status).slice(0, 32), ...(item.evidence_id ? { evidence_id: item.evidence_id } : {}), ...(item.reason ? { reason: String(redactEvidence(item.reason)).slice(0, 256) } : {}) }));
  } catch (failure) { warning(failure); }
  if (r.stop && !error) { r.outcome = 'STOPPED'; r.reason = 'local_stop'; }
  const state = r.outcome === 'STOPPED' ? 'stopped' : ['ERROR', 'FAIL'].includes(r.outcome) ? 'failed' : 'completed';
  r.ended_at = new Date().toISOString();
  const event = { type: error ? 'error' : 'finished', reason: r.reason, events: r.events, evidence_manifest: r.evidenceManifest, evidence_warnings: r.evidenceWarnings, omitted_hosted_events: r.omittedEvents, omitted_frames: r.omittedFrames };
  if (jsonBytes(event) > 27000) { event.omitted_hosted_events += r.events.length; event.events = []; }
  let synchronized = false;
  try {
    await update(r, { lifecycle: state, outcome: r.outcome, checks: r.checks || [], event, metrics: { steps: r.steps, inputs: r.inputs, capture_judge_ms: r.timings } });
    synchronized = true;
  } catch (failure) { r.syncError = errorText(failure); }
  if (args.report !== false) {
    if (synchronized) {
      try { r.report = await mutate(r, () => r.hosted.call('playtest_report_generate', { ...r.scope, run_id: r.run_id, request_id: `${r.run_id}-report` })); }
      catch (failure) { r.report = { status: 'error', error: errorText(failure) }; }
    } else r.report = { status: 'not_requested', reason: 'terminal_update_not_confirmed' };
  }
  await persist(r, { state });
  r.state = state;
  r.lastFrame = null;
}

export async function playtestStatus({ run_id }, deps = {}) {
  const id = safeId(run_id), r = runs.get(id);
  if (r) {
    if (r.owner !== owner()) throw new Error('run_caller_mismatch');
    assertRunProject(r.scope, deps.editorBinding);
    return snapshot(r);
  }
  const saved = JSON.parse(await readFile(join(base(), id, 'run.json'), 'utf8'));
  assertRunProject(saved.scope, deps.editorBinding);
  return recovered(saved);
}

export async function stopPlaytest({ run_id, reason = 'caller_stop' }, deps = {}) {
  const r = runs.get(safeId(run_id));
  if (!r) return playtestStatus({ run_id }, deps);
  if (r.owner !== owner()) throw new Error('run_caller_mismatch');
  assertRunProject(r.scope, deps.editorBinding);
  if (r.state !== 'running') return snapshot(r);
  r.stop = true;
  // Release a held key and stop voice playback now; the bridge releases at its next tick.
  try { await r.activeInput?.cancel(); } catch { /* the hold's own guards still end it */ }
  try { await mutate(r, async () => { const receipt = await r.hosted.call('playtest_run_stop', { ...r.scope, run_id, request_id: `${run_id}-local-stop`, reason: String(redactEvidence(reason)).slice(0, 1000) }); acceptRevision(r, receipt); }); } catch (error) { r.syncError = errorText(error); }
  return { ...snapshot(r), stop_requested: true };
}

// BMON-1646 bridge-age regression (vi-lead blocker on #260): deployed bridges cap window_input
// max_age_ms at 3000; the runner must work against them with UEFN_PLAYTEST_INPUT_MAX_AGE_MS=15000.
// Also: the REAL Python bridge accepts 15000, and the optional operator window pin.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { runPlaytest, playtestStatus } from '../src/playtest-runner.js';
import { withProjectScope } from './fixtures/hosted-scope.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
const png2 = Buffer.concat([png, Buffer.from([0])]);   // different pixels/bytes, same window
let directory, previous;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'bridge-age-')); previous = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previous === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previous; await rm(directory, { recursive: true, force: true }); });

const WIN = { hwnd: '42', pid: 99, process_started: 'fixture-start' };
const geo = (img = png, window = WIN) => ({ image: img, png: img, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at: new Date().toISOString(), width: 280, height: 280, roi: [0, 0, 280, 280], origin: [0, 0], scale: 1, sha256: createHash('sha256').update(img).digest('hex'), shot: `shot-${randomUUID()}`, window: { ...window, rect: [0, 0, 280, 280] } } });
const MOVE = { name: 'Move once', initial: 'go', states: {
  go: { questions: { lane: { type: 'noul', instructions: 'Is the lane ahead in @image:frame?' } }, rules: [{ when: { question: 'lane', gte: 0.8 }, action: { type: 'key', key: 'e' }, next: 'after' }] },
  after: { questions: { lane: { type: 'noul', instructions: 'Is the lane ahead in @image:frame?' } }, rules: [{ when: { question: 'lane', gte: 0 }, outcome: 'OBSERVED' }] },
} };
const ARGS = { project_id: 'p', mode: 'control', scenario: MOVE, limits: { max_steps: 3, max_seconds: 30, settle_ms: 0 }, report: false };
const ENV = { UEFN_PLAYTEST_JUDGE: 'local', UEFN_PLAYTEST_LOCAL_CONTROL_BENCHMARK: '1', UEFN_PLAYTEST_INPUT_MAX_AGE_MS: '15000' };

// A JS model of the DEPLOYED (Dec 1) bridge: no advertised cap; max_age_ms must be 1..3000
// (invalid_capture_age), the shot must be younger than max_age_ms, and the identity must match.
function deployedBridge(shots, inputs) {
  return async req => {
    if (req.cmd === 'ping') return { capabilities: { window_input: 1, mouse_hold: true, ptt: true } };
    if (!Number.isInteger(req.max_age_ms) || req.max_age_ms < 1 || req.max_age_ms > 3000) return { ok: false, error: 'invalid_capture_age' };
    const shot = shots.get(req.shot);
    if (!shot) return { ok: false, error: 'shot_stale' };
    if (Date.now() - Date.parse(shot.captured_at) > req.max_age_ms) return { ok: false, error: 'capture_too_old' };
    if (['hwnd', 'pid', 'process_started'].some(k => shot.window[k] !== req.window[k])) return { ok: false, error: 'window_identity_changed' };
    inputs.push(req); return { ok: true };
  };
}

function harness({ env = ENV, delay = () => 0, capture = null } = {}) {
  const calls = [], inputs = [], frames = [], shots = new Map(); let revision = 0, judged = 0;
  const id = `fixture-${randomUUID()}`;
  const created = () => calls.some(c => c.name === 'playtest_run_create');
  const hosted = { call: async (name, args) => {
    calls.push({ name, args });
    if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
    if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
    if (name === 'playtest_run_update') return { run: { revision: ++revision } };
    return { status: 'ok' };
  }, upload: async () => ({ revision: ++revision, evidence: { id: 'e1' } }) };
  const deps = { env, hosted: withProjectScope(hosted), evidence: { resolve: () => null },
    capture: async req => {
      const f = capture ? capture(frames.length, req, created()) : geo();
      if (created()) frames.push(f); shots.set(f.out.shot, f.out); return f;
    },
    bridge: deployedBridge(shots, inputs),
    localJudge: { assertLocalModel: async () => {}, review: async payload => {
      const ms = delay(++judged); if (ms) await new Promise(r => setTimeout(r, ms));
      return { status: 'reviewed', model: 'local:decider-4b-v2.1', served_backend: 'direct:decider-4b-v2.1', calibrated: false, advisory: true, checks_run: Object.keys(payload.questions), checks_unsupported: [], invalid: [],
        answers: Object.fromEntries(Object.keys(payload.questions).map(k => [k, { type: 'noul', noul: k.startsWith('runner_') ? 0.01 : 0.99 }])) };
    } } };
  return { calls, inputs, frames, deps, creates: () => calls.filter(c => c.name === 'playtest_run_create').length };
}
async function done(run_id) {
  for (let i = 0; i < 800; i++) { const s = await playtestStatus({ run_id }); if (s.state !== 'running') return s; await new Promise(r => setTimeout(r, 25)); }
  throw new Error('run did not finish');
}

test('REAL Python bridge: window_input accepts max_age_ms 15000, type bound 1..2^31-1, identity still enforced, optional age advertised', { skip: spawnSync('python3', ['--version']).status !== 0 && 'python3 not available' }, () => {
  const out = spawnSync('python3', ['-m', 'unittest', '-v',
    'test_playtest_input.ScopedInput.test_window_input_accepts_configured_age_15000',
    'test_playtest_input.ScopedInput.test_window_input_age_bounds_and_identity_still_enforced_at_15000',
    'test_playtest_input.ScopedInput.test_stale_capture_focus_loss_and_rect_drift_refuse_without_input'], { cwd: join(ROOT, 'client'), encoding: 'utf8', timeout: 120_000 });
  assert.equal(out.status, 0, `${out.stdout}\n${out.stderr}`);
  assert.match(out.stderr, /Ran 3 tests/); assert.match(out.stderr, /\nOK/);
});

test('deployed 3000-cap bridge: 5 s judgment, fresh capture of the SAME window right before the press, accepted with max_age_ms 3000 (pixels may differ)', async () => {
  const h = harness({ delay: n => (n === 1 ? 5000 : 0), capture: i => geo(i === 1 ? png2 : png) });
  const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
  assert.equal(d.outcome, 'OBSERVED', d.reason); assert.equal(h.inputs.length, 1);
  assert.equal(h.inputs[0].max_age_ms, 3000, 'never above the deployed cap');
  assert.equal(h.inputs[0].shot, h.frames[1].out.shot, 'press on the fresh shot');
  assert.deepEqual(h.inputs[0].window, WIN);
  const t = d.step_timings.find(x => x.action === 'key:e');
  assert.equal(t.bridge_max_age_ms, 3000); assert.equal(t.press_refresh, true);
  assert.equal(t.judged_frame_age_ms >= 5000, true, `judged ${t.judged_frame_age_ms}`);
  assert.equal(t.press_frame_age_ms < 3000, true, `press ${t.press_frame_age_ms}`);
});

test('deployed 3000-cap bridge: identity mismatch on the fresh press capture refuses before input', async () => {
  const h = harness({ delay: n => (n === 1 ? 5000 : 0), capture: i => (i === 1 ? geo(png, { ...WIN, pid: 100 }) : geo()) });
  const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
  assert.equal(h.inputs.length, 0); assert.equal(d.inputs, 0); assert.match(d.reason || '', /input_recapture_window_changed/);
});

test('default (unset): unchanged exact-frame rule; a changed recapture still refuses', async () => {
  const h = harness({ env: { ...ENV, UEFN_PLAYTEST_INPUT_MAX_AGE_MS: undefined }, delay: n => (n === 1 ? 3200 : 0), capture: i => geo(i === 1 ? png2 : png) });
  delete h.deps.env.UEFN_PLAYTEST_INPUT_MAX_AGE_MS;
  const st = await runPlaytest(ARGS, h.deps); const d = await done(st.run_id);
  assert.equal(h.inputs.length, 0); assert.match(d.reason || '', /input_recapture_image_changed/);
});

test('window pin: first capture matches -> run proceeds and every capture stays on the pinned instance', async () => {
  const seen = [];
  const h = harness({ env: { ...ENV, UEFN_PLAYTEST_INPUT_MAX_AGE_MS: undefined }, capture: (i, req) => { seen.push(req.window); return geo(); } });
  delete h.deps.env.UEFN_PLAYTEST_INPUT_MAX_AGE_MS;
  const st = await runPlaytest({ ...ARGS, window: { hwnd: 42, pid: 99, process_started: 'fixture-start' } }, h.deps); const d = await done(st.run_id);
  assert.equal(d.outcome, 'OBSERVED', d.reason); assert.equal(h.inputs.length, 1);
  assert.deepEqual(seen[0], { hwnd: '42', pid: 99, process_started: 'fixture-start' }, 'pre-create capture targets the pinned instance');
});

test('window pin: first capture mismatch refuses before run create; a later identity change stops before input', async () => {
  const h = harness({ capture: () => geo(png, { ...WIN, process_started: 'other-start' }) });
  await assert.rejects(runPlaytest({ ...ARGS, window: WIN }, h.deps), /window_pin_mismatch/);
  assert.equal(h.creates(), 0); assert.equal(h.inputs.length, 0);
  for (const bad of [{ hwnd: '42', pid: 99 }, { hwnd: '42', pid: -1, process_started: 'x' }, { ...WIN, extra: 1 }]) {
    const hb = harness();
    await assert.rejects(runPlaytest({ ...ARGS, window: bad }, hb.deps), /invalid_window_pin/);
    assert.equal(hb.creates(), 0);
  }
  // Pre-create capture matches, the first in-run capture is a different process: window_pin_mismatch, no input.
  const h2 = harness({ capture: (i, req, created) => (created ? geo(png, { ...WIN, pid: 100 }) : geo()) });
  const st = await runPlaytest({ ...ARGS, window: WIN }, h2.deps); const d = await done(st.run_id);
  assert.equal(h2.inputs.length, 0); assert.match(d.reason || '', /window_pin_mismatch/);
});

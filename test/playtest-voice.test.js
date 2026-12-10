// VISL-562 PR A: configured push-to-talk voice line. The runner holds the PTT key through the
// guarded bridge ptt while the clip plays to the named virtual mic; stop/deadline/focus loss
// release the key and stop playback. Hold length has no 2 s cap (type bound only).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { runPlaytest, playtestStatus, stopPlaytest, pttKeySetting } from '../src/playtest-runner.js';
import { validateScenario, HOLD_MS_TYPE_BOUND } from '../src/playtest-rules.js';
import { playClipToVirtualMic, encodePcm16Wav, playWithScript } from '../src/virtual-mic.js';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PassThrough } from 'node:stream';
import { withProjectScope } from './fixtures/hosted-scope.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
let directory, previous;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'voice-')); previous = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previous === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previous; await rm(directory, { recursive: true, force: true }); });

const WINDOW = { hwnd: '101', pid: 42, process_started: '123' };
const frame = () => ({ image: png, png, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at: new Date().toISOString(), width: 280, height: 280, roi: [0, 0, 280, 280], origin: [0, 0], scale: 1, sha256: createHash('sha256').update(png).digest('hex'), shot: `w${randomUUID().replaceAll('-', '')}`, window: { ...WINDOW, rect: [0, 0, 280, 280] } } });
const scenario = action => ({ name: 'Persona line', initial: 'speak', states: {
  speak: { questions: {}, rules: [{ action, next: 'done' }] },
  done: { questions: {}, rules: [{ outcome: 'OBSERVED' }] },
} });
const ARGS = action => ({ project_id: 'fixture-project', mode: 'control', scenario: scenario(action), limits: { max_steps: 2, max_seconds: 30, settle_ms: 0 }, report: false });
const VOICE = { type: 'voice', source: 'C:/clips/mayor.wav', device: 'CABLE Input (VB-Audio Virtual Cable)', lead_ms: 20, tail_ms: 20 };
const CAPS = { window_input: 1, mouse_hold: true, ptt: true, input_max_age_optional: true, hold_max_ms: HOLD_MS_TYPE_BOUND, input_cancel: true, input_status: true };

// A JS model of the bridge hold contract (the Python side is covered in client/test_playtest_input.py):
// key down, tick until ms, cancel by input_id at the next tick, focus loss ends the hold; key up always.
function fakeBridge({ caps = CAPS, focusLossAfterMs = null, refuseAtPress = null, confirmDelayMs = 30, cancelFails = false } = {}) {
  const log = [], cancelled = new Set(), requests = [], state = new Map();
  const bridge = async (req, opts) => {
    requests.push({ req, opts });
    if (req.cmd === 'ping') return { capabilities: caps };
    if (req.cmd === 'input_cancel') { log.push(['cancel', req.input_id]); if (cancelFails) throw new Error('CU bridge timed out'); cancelled.add(req.input_id); return { ok: true }; }
    if (req.cmd === 'input_status') return { ok: true, input_id: req.input_id, state: state.get(req.input_id) || 'pending' };
    const { action } = req;
    if (!['ptt', 'hold', 'key'].includes(action.type)) return { ok: false, error: 'unexpected_action' };
    if (cancelled.has(req.input_id)) return { ok: false, error: 'input_cancelled' };
    // Guards before the press (the real bridge: identity, foreground, modifiers, shot).
    await new Promise(r => setTimeout(r, confirmDelayMs));
    if (refuseAtPress) return { ok: false, error: refuseAtPress };
    log.push(['down', action.key, Date.now()]);
    if (req.input_id) { state.set(req.input_id, 'held'); log.push(['held', req.input_id, Date.now()]); }
    const started = Date.now();
    try {
      while (Date.now() - started < (action.ms || 0)) {
        await new Promise(r => setTimeout(r, 5));
        if (cancelled.has(req.input_id)) return { ok: false, error: 'input_cancelled', outcome: 'partial_or_unknown' };
        if (focusLossAfterMs !== null && Date.now() - started >= focusLossAfterMs) return { ok: false, error: 'window_focus_changed', outcome: 'partial_or_unknown' };
      }
      return { ok: true };
    } finally { log.push(['up', action.key, Date.now()]); if (req.input_id) state.set(req.input_id, 'released'); }
  };
  return { bridge, log, requests };
}

// The real playClipToVirtualMic with a fake Windows audio backend (no device, no PowerShell).
function fakeAudio({ playMs = 120 } = {}) {
  const events = [];
  return {
    events,
    audio: {
      platform: 'win32',
      listDevices: async () => ({ ok: true, playback: [{ name: 'CABLE Input (VB-Audio Virtual Cable)', id: 'cable' }], capture: [] }),
      play: async ({ device }) => {
        const started_at = new Date().toISOString(); events.push(['play', device, Date.now()]);
        let stop; const done = new Promise((resolve, reject) => {
          const timer = setTimeout(() => { events.push(['end', Date.now()]); resolve({ ended_at: new Date().toISOString() }); }, playMs);
          stop = () => { clearTimeout(timer); events.push(['stopped', Date.now()]); reject(new Error('killed')); };
        });
        return { started_at, done, stop };
      },
    },
  };
}

function harness({ bridge, audio, env = { UEFN_PLAYTEST_PTT_KEY: 'y' }, clipMs = 100 }) {
  let revision = 0; const id = `fixture-${randomUUID()}`, calls = [];
  const hosted = { call: async (name, args) => {
    calls.push({ name, args });
    if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
    if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
    if (name === 'playtest_run_update') return { run: { revision: ++revision } };
    if (name === 'visual_review') return { status: 'reviewed', model: 'jev-1.14.0', observations: [], answers: {} };
    return { status: 'ok' };
  }, upload: async () => ({ revision: ++revision, evidence: { id: 'e' } }) };
  // A real wav in the workspace: the real playClipToVirtualMic reads it and computes its duration.
  const wavPath = join(directory, `line-${randomUUID()}.wav`);
  const ready = writeFile(wavPath, encodePcm16Wav({ sampleRate: 16000, channels: 1, samples: new Int16Array(Math.round(16 * clipMs)) }));
  const playClip = async (args, deps) => { await ready; return playClipToVirtualMic({ ...args, source: wavPath }, { ...deps, audio, workspace: directory }); };
  return { id, calls, deps: { env, hosted: withProjectScope(hosted), evidence: { resolve: () => null }, capture: async () => frame(), bridge, playClip } };
}
async function done(run_id) {
  for (let i = 0; i < 1000; i++) { const s = await playtestStatus({ run_id }); if (s.state !== 'running') return s; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('run did not finish');
}
const inputEvent = h => h.calls.flatMap(c => c.args.event?.events || []).find(e => e.type === 'input');

test('scenario: y and every bridge key are allowed; ptt/hold length has no 2 s cap (type bound only); voice fields validated', () => {
  assert.doesNotThrow(() => validateScenario(scenario({ type: 'ptt', key: 'y', ms: 45000 })));
  assert.doesNotThrow(() => validateScenario(scenario({ type: 'hold', key: 'g', ms: HOLD_MS_TYPE_BOUND })));
  assert.throws(() => validateScenario(scenario({ type: 'ptt', key: 'y', ms: HOLD_MS_TYPE_BOUND + 1 })), /invalid_action_duration/);
  assert.throws(() => validateScenario(scenario({ type: 'ptt', key: 'y' })), /invalid_action_fields/, 'ms stays required');
  assert.throws(() => validateScenario(scenario({ type: 'mouse_hold', box: 'b', presence: 'p', button: 'left', ms: 2001 })), /duration|box/);
  assert.throws(() => validateScenario(scenario({ type: 'key', key: 'ctrl' })), /invalid_action_key/);
  assert.doesNotThrow(() => validateScenario(scenario(VOICE)));
  assert.doesNotThrow(() => validateScenario(scenario({ ...VOICE, key: 'y', gain_db: -3 })));
  for (const bad of [{ ...VOICE, key: 'win' }, { ...VOICE, gain_db: 9 }, { ...VOICE, lead_ms: -1 }, { ...VOICE, extra: 1 }, { type: 'voice', source: 'x' }, { ...VOICE, device: ' ' }]) {
    assert.throws(() => validateScenario(scenario(bad)), /invalid_/, JSON.stringify(bad));
  }
  assert.equal(pttKeySetting({}), null);
  assert.equal(pttKeySetting({ UEFN_PLAYTEST_PTT_KEY: 'Y' }), 'y');
  assert.throws(() => pttKeySetting({ UEFN_PLAYTEST_PTT_KEY: 'alt' }), /invalid_UEFN_PLAYTEST_PTT_KEY/);
});

test('voice: the PTT key is down before playback starts and released after it ends; focus-checked bridge ptt with the configured key', async () => {
  const b = fakeBridge(), a = fakeAudio({ playMs: 120 });
  const h = harness({ bridge: b.bridge, audio: a.audio });
  await runPlaytest(ARGS(VOICE), h.deps);
  const result = await done(h.id);
  assert.equal(result.inputs, 1, result.reason);
  const down = b.log.find(e => e[0] === 'down'), up = b.log.find(e => e[0] === 'up');
  const play = a.events.find(e => e[0] === 'play'), end = a.events.find(e => e[0] === 'end');
  assert.equal(down[1], 'y');
  const held = b.log.find(e => e[0] === 'held');
  assert.ok(down[2] <= play[2], 'key down before playback');
  assert.ok(held[2] + 20 <= play[2], 'playback starts only after the bridge confirmed the key down, plus lead_ms');
  assert.ok(b.requests.some(r => r.req.cmd === 'input_status' && r.req.input_id === held[1]));
  assert.ok(up[2] >= end[1], 'key up after playback ends');
  const hold = b.requests.find(r => r.req.cmd === 'window_input').req;
  assert.deepEqual(hold.window, WINDOW); assert.equal(hold.action.type, 'ptt'); assert.match(hold.input_id, /^in-/);
  const event = inputEvent(h);
  assert.equal(event.receipt.ok, true); assert.equal(event.receipt.released, 'after_playback');
  assert.equal(event.receipt.voice.played, true); assert.equal(event.receipt.voice.key, 'y'); assert.equal(event.receipt.voice.key_down_confirmed, true);
});

test('voice: focus loss during the line releases the key (bridge) and stops playback; no success', async () => {
  const b = fakeBridge({ focusLossAfterMs: 60 }), a = fakeAudio({ playMs: 2000 });
  const h = harness({ bridge: b.bridge, audio: a.audio, clipMs: 2000 });
  await runPlaytest(ARGS(VOICE), h.deps);
  const result = await done(h.id);
  assert.equal(result.inputs, 0);
  assert.equal(result.reason, 'scoped_input_refused: window_focus_changed');
  assert.ok(b.log.some(e => e[0] === 'up'));
  assert.ok(a.events.some(e => e[0] === 'stopped'), 'audio stopped');
  assert.equal(a.events.some(e => e[0] === 'end'), false, 'the clip did not play to its end');
  const stoppedAt = a.events.find(e => e[0] === 'stopped')[1], upAt = b.log.find(e => e[0] === 'up')[2];
  assert.ok(stoppedAt - upAt < 200, 'audio stops promptly after the key is released');
});

test('voice: a key-down the bridge never confirms (refused at the press) never starts playback', async () => {
  for (const error of ['window_focus_changed', 'window_identity_changed', 'external_modifier_held']) {
    const b = fakeBridge({ refuseAtPress: error }), a = fakeAudio({ playMs: 200 });
    const h = harness({ bridge: b.bridge, audio: a.audio });
    await runPlaytest(ARGS(VOICE), h.deps);
    const result = await done(h.id);
    assert.equal(result.inputs, 0); assert.equal(result.reason, `scoped_input_refused: ${error}`);
    assert.deepEqual(a.events, [], 'no audio at all');
    assert.equal(b.log.some(e => e[0] === 'down'), false);
  }
});

test('voice: a clip that does not fit the run deadline is refused before any key or audio', async () => {
  const b = fakeBridge(), a = fakeAudio({ playMs: 200 });
  const h = harness({ bridge: b.bridge, audio: a.audio, clipMs: 5000 });
  const args = ARGS(VOICE); args.limits = { ...args.limits, max_seconds: 3 };
  await runPlaytest(args, h.deps);
  const result = await done(h.id);
  assert.equal(result.inputs, 0); assert.match(result.reason, /voice_exceeds_run_deadline/);
  assert.deepEqual(a.events, []); assert.equal(b.log.some(e => e[0] === 'down'), false);
});

test('voice: stop_playtest releases the key and stops playback', async () => {
  const b = fakeBridge(), a = fakeAudio({ playMs: 5000 });
  const h = harness({ bridge: b.bridge, audio: a.audio, clipMs: 5000 });
  await runPlaytest(ARGS(VOICE), h.deps);
  for (let i = 0; i < 200 && !a.events.some(e => e[0] === 'play'); i++) await new Promise(r => setTimeout(r, 5));
  await stopPlaytest({ run_id: h.id });
  const result = await done(h.id);
  assert.equal(result.outcome, 'STOPPED');
  assert.equal(result.inputs, 0);
  assert.ok(b.log.some(e => e[0] === 'cancel'), 'input_cancel sent');
  assert.ok(b.log.some(e => e[0] === 'up'), 'key released');
  assert.ok(a.events.some(e => e[0] === 'stopped'), 'audio stopped');
  assert.equal(a.events.some(e => e[0] === 'end'), false, 'the clip did not play to its end');
  assert.equal(inputEvent(h)?.receipt?.voice?.playback_stopped, true);
});

test('long ptt (12 s) is sent as one hold with a matching bridge timeout; stop releases it via input_cancel', async () => {
  const b = fakeBridge();
  const h = harness({ bridge: b.bridge, audio: fakeAudio().audio });
  await runPlaytest(ARGS({ type: 'ptt', key: 'y', ms: 12000 }), h.deps);
  for (let i = 0; i < 200 && !b.log.some(e => e[0] === 'down'); i++) await new Promise(r => setTimeout(r, 5));
  const sent = b.requests.find(r => r.req.cmd === 'window_input');
  assert.equal(sent.req.action.ms, 12000); assert.ok(sent.opts.timeoutMs >= 12000);
  await stopPlaytest({ run_id: h.id });
  const result = await done(h.id);
  assert.equal(result.outcome, 'STOPPED');
  assert.ok(b.log.some(e => e[0] === 'up'));
});

test('voice needs input_status too: a bridge with hold/cancel but no key-down confirmation is refused before run create', async () => {
  const b = fakeBridge({ caps: { ...CAPS, input_status: undefined } }); const h = harness({ bridge: b.bridge, audio: fakeAudio().audio });
  await assert.rejects(runPlaytest(ARGS(VOICE), h.deps), /voice_bridge_required/);
});

test('old bridge (no hold_max_ms/input_cancel, e.g. a Dec 1 install): ptt <= 2000 unchanged; longer holds and voice refused before run create', async () => {
  const legacy = { window_input: 1, mouse_hold: true, ptt: true };
  let b = fakeBridge({ caps: legacy });
  let h = harness({ bridge: b.bridge, audio: fakeAudio().audio });
  await runPlaytest(ARGS({ type: 'ptt', key: 'y', ms: 500 }), h.deps);
  assert.equal((await done(h.id)).inputs, 1);
  assert.equal(Object.hasOwn(b.requests.find(r => r.req.cmd === 'window_input').req, 'input_id'), false, 'old bridges get no input_id');
  for (const [action, error] of [[{ type: 'ptt', key: 'y', ms: 2001 }, /ptt_duration_bridge_cap_2000/], [VOICE, /voice_bridge_required/]]) {
    b = fakeBridge({ caps: legacy }); h = harness({ bridge: b.bridge, audio: fakeAudio().audio });
    await assert.rejects(runPlaytest(ARGS(action), h.deps), error);
    assert.equal(h.calls.filter(c => c.name === 'playtest_run_create').length, 0);
  }
});

test('voice without a key and without UEFN_PLAYTEST_PTT_KEY is refused before run create; the action key wins over the setting', async () => {
  let b = fakeBridge(); let h = harness({ bridge: b.bridge, audio: fakeAudio().audio, env: {} });
  await assert.rejects(runPlaytest(ARGS(VOICE), h.deps), /voice_requires_ptt_key/);
  assert.equal(h.calls.filter(c => c.name === 'playtest_run_create').length, 0);
  b = fakeBridge(); h = harness({ bridge: b.bridge, audio: fakeAudio().audio, env: { UEFN_PLAYTEST_PTT_KEY: 'y' } });
  await runPlaytest(ARGS({ ...VOICE, key: 't' }), h.deps);
  assert.equal((await done(h.id)).inputs, 1);
  assert.equal(b.log.find(e => e[0] === 'down')[1], 't');
});

// Models the real Windows -Wait backend: the child starts audio after a start-up delay and its first
// receipt (the play() promise) only arrives when playback ENDS. The signal kills that exact child.
function waitBackend({ startDelayMs = 150, playMs = 2000 } = {}) {
  const events = [];
  return {
    events,
    audio: {
      platform: 'win32',
      listDevices: async () => ({ ok: true, playback: [{ name: 'CABLE Input (VB-Audio Virtual Cable)', id: 'cable' }], capture: [] }),
      play: ({ signal }) => new Promise((resolve, reject) => {
        events.push(['spawned', Date.now()]);
        const start = setTimeout(() => events.push(['play', Date.now()]), startDelayMs);
        const end = setTimeout(() => { events.push(['end', Date.now()]); const at = new Date().toISOString(); resolve({ started_at: at, done: Promise.resolve({ ended_at: at }) }); }, startDelayMs + playMs);
        signal?.addEventListener('abort', () => { clearTimeout(start); clearTimeout(end); events.push(['killed', Date.now()]); reject(Object.assign(new Error('playback stopped'), { result: { code: 'playback_stopped' } })); }, { once: true });
      }),
    },
  };
}

test('voice: key-up during the playback start-up kills the child before its first receipt; no audio after key-up', async () => {
  const b = fakeBridge({ focusLossAfterMs: 40 }), a = waitBackend({ startDelayMs: 300 });
  const h = harness({ bridge: b.bridge, audio: a.audio, clipMs: 2000 });
  await runPlaytest(ARGS(VOICE), h.deps);
  const result = await done(h.id);
  assert.equal(result.reason, 'scoped_input_refused: window_focus_changed');
  const upAt = b.log.find(e => e[0] === 'up')[2];
  assert.ok(a.events.some(e => e[0] === 'killed'), 'playback child killed');
  assert.equal(a.events.some(e => e[0] === 'play'), false, 'no audio started');
  assert.ok(a.events.filter(e => e[0] === 'play' || e[0] === 'end').every(e => e[1] <= upAt), 'nothing after key-up');
});

test('voice: key-up during playback with the -Wait backend kills the child promptly', async () => {
  const b = fakeBridge({ focusLossAfterMs: 250 }), a = waitBackend({ startDelayMs: 20, playMs: 3000 });
  const h = harness({ bridge: b.bridge, audio: a.audio, clipMs: 3000 });
  await runPlaytest(ARGS(VOICE), h.deps);
  const result = await done(h.id);
  assert.equal(result.reason, 'scoped_input_refused: window_focus_changed');
  const upAt = b.log.find(e => e[0] === 'up')[2], killedAt = a.events.find(e => e[0] === 'killed')[1];
  assert.ok(killedAt - upAt < 100, `killed ${killedAt - upAt} ms after key-up`);
  assert.equal(a.events.some(e => e[0] === 'end'), false);
});

test('voice: stop during the playback start-up kills the child before its first receipt', async () => {
  const b = fakeBridge(), a = waitBackend({ startDelayMs: 400, playMs: 2000 });
  const h = harness({ bridge: b.bridge, audio: a.audio, clipMs: 2000 });
  await runPlaytest(ARGS(VOICE), h.deps);
  for (let i = 0; i < 400 && !a.events.some(e => e[0] === 'spawned'); i++) await new Promise(r => setTimeout(r, 5));
  await stopPlaytest({ run_id: h.id });
  const result = await done(h.id);
  assert.equal(result.outcome, 'STOPPED');
  assert.ok(a.events.some(e => e[0] === 'killed')); assert.equal(a.events.some(e => e[0] === 'play'), false);
  assert.ok(b.log.some(e => e[0] === 'up'));
});

test('voice: a failed release (input_cancel not accepted) is not success even when the hold later expires', async () => {
  const b = fakeBridge({ cancelFails: true }), a = fakeAudio({ playMs: 80 });
  const h = harness({ bridge: b.bridge, audio: a.audio, clipMs: 80 });
  const args = ARGS(VOICE); args.limits = { ...args.limits, max_seconds: 2 };   // the hold limit (fail-safe) is the run deadline
  await runPlaytest(args, h.deps);
  const result = await done(h.id);
  assert.equal(result.inputs, 0);
  assert.equal(result.reason, 'scoped_input_refused: ptt_release_unconfirmed');
  const endAt = a.events.find(e => e[0] === 'end')[1], upAt = b.log.find(e => e[0] === 'up')[2];
  assert.ok(upAt - endAt > 500, 'the key really stayed down past the tail');
});

test('voice: success requires the same input_id to report released', async () => {
  const b = fakeBridge(), a = fakeAudio({ playMs: 80 });
  const statusOf = b.bridge;
  // A bridge that accepts the cancel but never reports key-up for this input_id.
  const bridge = async (req, opts) => (req.cmd === 'input_status' && b.log.some(e => e[0] === 'cancel') ? { ok: true, input_id: req.input_id, state: 'held' } : statusOf(req, opts));
  const h = harness({ bridge, audio: a.audio, clipMs: 80 });
  await runPlaytest(ARGS(VOICE), h.deps);
  const result = await done(h.id);
  assert.equal(result.reason, 'scoped_input_refused: ptt_release_unconfirmed');
});

test('playWithScript: abort kills the exact playback child before its first receipt, and after it', async () => {
  const child = () => {
    const c = new EventEmitter(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.killed = 0;
    c.kill = () => { c.killed++; setImmediate(() => { c.stdout.end(); c.emit('close', 1); }); return true; };
    return c;
  };
  const first = child(), controller = new AbortController();
  const pending = playWithScript({ device: 'CABLE', path: 'x.wav', wait: true, maxMs: 60000, signal: controller.signal }, { spawnImpl: () => first, scriptExists: () => true });
  await new Promise(r => setTimeout(r, 20));
  controller.abort();
  await assert.rejects(pending, err => err.result?.code === 'playback_stopped');
  assert.equal(first.killed >= 1, true, 'killed before any receipt');
  const second = child(), later = new AbortController();
  const session = playWithScript({ device: 'CABLE', path: 'x.wav', wait: false, maxMs: 60000, signal: later.signal }, { spawnImpl: () => second, scriptExists: () => true });
  second.stdout.write(`${JSON.stringify({ ok: true, played: true, started_at: new Date().toISOString() })}\n`);
  const started = await session;
  later.abort();
  await assert.rejects(started.done);
  assert.equal(second.killed >= 1, true, 'killed during playback');
  await assert.rejects(playWithScript({ device: 'CABLE', path: 'x.wav', wait: true, maxMs: 1000, signal: AbortSignal.abort() }, { spawnImpl: () => { throw new Error('must not spawn'); }, scriptExists: () => true }), err => err.result?.code === 'playback_stopped');
});

test('playWithScript: receipt, then abort in the same turn, then close(1): no unhandled rejection (strict mode); still playback_stopped', () => {
  const mic = pathToFileURL(fileURLToPath(new URL('../src/virtual-mic.js', import.meta.url))).href;
  const script = `
    import { EventEmitter } from 'node:events';
    import { PassThrough } from 'node:stream';
    import { playWithScript } from ${JSON.stringify(mic)};
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { setImmediate(() => { child.stdout.end(); child.emit('close', 1); }); return true; };
    const controller = new AbortController();
    const pending = playWithScript({ device: 'CABLE', path: 'x.wav', wait: true, maxMs: 60000, signal: controller.signal }, { spawnImpl: () => child, scriptExists: () => true });
    // The successful receipt line arrives, and the abort happens before its callback runs.
    child.stdout.write(JSON.stringify({ ok: true, played: true, started_at: new Date().toISOString(), ended_at: new Date().toISOString() }) + '\\n');
    controller.abort();
    try { await pending; console.log('resolved'); } catch (error) { console.log(error.result?.code); }
    await new Promise(resolve => setTimeout(resolve, 100));   // let close(1) and any stray rejection run
    console.log('clean-exit');
  `;
  const out = spawnSync(process.execPath, ['--unhandled-rejections=strict', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(out.stdout.trim().split('\n'), ['playback_stopped', 'clean-exit']);
});

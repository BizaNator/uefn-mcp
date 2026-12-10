// Input frame age is an explicit optional setting, off when unset (owner ruling). These
// tests drive the Node runner against the REAL client/uefn_cu_bridge.py (_run_one on inert
// OS doubles via test/fixtures/real_bridge_input.py), not a JS model of the bridge.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { runPlaytest, playtestStatus, inputMaxAgeSetting, effectiveInputMaxAge } from '../src/playtest-runner.js';
import { withProjectScope } from './fixtures/hosted-scope.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS = join(ROOT, 'test', 'fixtures', 'real_bridge_input.py');
const noPython = spawnSync('python3', ['--version']).status !== 0 && 'python3 not available';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
const WINDOW = { hwnd: '101', pid: 42, process_started: '123' };
const IDENTITY = { ...WINDOW, executable: 'FortniteClient-Win64-Shipping.exe', rect: [0, 0, 280, 280], owner_chain: [] };
// The guard bridge as deployed before this change (#236, merge 5442a3ad): max_age_ms 1..3000,
// default 3000, no input_max_age_optional capability. Real code from git history.
const directory = mkdtempSync(join(tmpdir(), 'input-age-'));
let oldBridgeDir;
const old = spawnSync('git', ['show', '5442a3ad:client/uefn_cu_bridge.py'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 << 20 });
if (old.status === 0) { oldBridgeDir = join(directory, 'old-bridge'); mkdirSync(oldBridgeDir); writeFileSync(join(oldBridgeDir, 'uefn_cu_bridge.py'), old.stdout); }
let previous;
before(() => { previous = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = join(directory, 'state'); });
after(async () => { if (previous === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previous; await rm(directory, { recursive: true, force: true }); });

function realBridge(spec) {
  const out = spawnSync('python3', ['-I', HARNESS], { input: JSON.stringify(spec), encoding: 'utf8', timeout: 60_000 });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
}

const scenario = { name: 'Press once', initial: 'act', states: {
  act: { questions: {}, rules: [{ action: { type: 'key', key: 'w' }, next: 'done' }] },
  done: { questions: {}, rules: [{ outcome: 'OBSERVED' }] },
} };
const ARGS = { project_id: 'fixture-project', mode: 'control', scenario, limits: { max_steps: 2, max_seconds: 60, settle_ms: 0 }, report: false };

// Judgment takes judgeMs (mocked clock). The bridge dependency forwards to the real Python bridge;
// the shot's age there is the runner clock's age of the frame it presses.
function harness(t, { env = {}, judgeMs = 10_000, bridgeDir, live = {}, foreground, captureAge = () => 0 } = {}) {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const id = `fixture-${randomUUID()}`, calls = [], requests = [], events = [], captures = [], shots = new Map(), issued = [];
  let revision = 0;
  const hosted = { call: async (name, args) => {
    calls.push({ name, args });
    if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
    if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
    if (name === 'playtest_run_update') return { run: { revision: ++revision } };
    if (name === 'visual_review') { now += judgeMs; return { status: 'reviewed', model: 'jev-1.14.0', observations: [], answers: {} }; }
    return { status: 'ok' };
  }, upload: async () => ({ revision: ++revision, evidence: { id: 'e1' } }) };
  const capture = async request => {
    captures.push(request);
    const shot = `w${randomUUID().replaceAll('-', '')}`, captured_at = new Date(now - captureAge(captures.length)).toISOString();
    shots.set(shot, captured_at); issued.push(shot);
    return { image: png, png, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at, width: 280, height: 280, roi: [0, 0, 280, 280], origin: [0, 0], scale: 1, sha256: createHash('sha256').update(png).digest('hex'), shot, window: { ...WINDOW, rect: [0, 0, 280, 280] } } };
  };
  const bridge = async req => {
    requests.push(req);
    const frame_age_ms = req.shot ? now - Date.parse(shots.get(req.shot)) : 0;
    const out = realBridge({ req, bridge_dir: bridgeDir, frame_age_ms, identity: IDENTITY, live_changes: live, ...(foreground ? { foreground } : {}) });
    events.push(...out.events);
    return out.result;
  };
  return { id, calls, requests, events, captures, issued, deps: { env, hosted: withProjectScope(hosted), evidence: { resolve: () => null }, capture, bridge } };
}
async function done(run_id) {
  for (let i = 0; i < 800; i++) { const s = await playtestStatus({ run_id }); if (s.state !== 'running') return s; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('run did not finish');
}
const inputs = h => h.requests.filter(r => r.cmd === 'window_input');

test('setting: unset/blank is off; explicit positive integer ms; malformed refuses', () => {
  assert.equal(inputMaxAgeSetting({}), null);
  assert.equal(inputMaxAgeSetting({ UEFN_PLAYTEST_INPUT_MAX_AGE_MS: '' }), null);
  assert.equal(inputMaxAgeSetting({ UEFN_PLAYTEST_INPUT_MAX_AGE_MS: '15000' }), 15000);
  for (const bad of ['0', '-1', '1.5', 'abc', '3e3']) assert.throws(() => inputMaxAgeSetting({ UEFN_PLAYTEST_INPUT_MAX_AGE_MS: bad }), /invalid_UEFN_PLAYTEST_INPUT_MAX_AGE_MS/);
  assert.equal(effectiveInputMaxAge(null, { input_max_age_optional: true }), null);
  assert.equal(effectiveInputMaxAge(15000, { input_max_age_optional: true }), 15000);
  assert.equal(effectiveInputMaxAge(null, { window_input: 1 }), 3000, 'old bridge keeps its 3000 ms guard');
  assert.equal(effectiveInputMaxAge(15000, { window_input: 1 }), 3000, 'never above an old bridge\'s accepted range');
  assert.equal(effectiveInputMaxAge(1000, { window_input: 1 }), 1000);
});

test('REAL bridge advertises optional max_age_ms in ping', { skip: noPython }, () => {
  assert.equal(realBridge({ req: { cmd: 'ping' } }).result.capabilities.input_max_age_optional, true);
});

test('(1) unset: a 10 s old frame is pressed as judged, no age field sent, the real bridge dispatches', { skip: noPython }, async t => {
  const h = harness(t);
  await runPlaytest(ARGS, h.deps);
  const result = await done(h.id);
  assert.equal(result.inputs, 1, result.reason);
  assert.equal(inputs(h).length, 1);
  assert.equal(inputs(h)[0].shot, h.issued[0], 'no age-driven recapture: the judged shot is pressed');
  assert.equal(Object.hasOwn(inputs(h)[0], 'max_age_ms'), false);
  assert.deepEqual(inputs(h)[0].window, WINDOW);
  assert.deepEqual(h.events, [['key', 87, false], ['key', 87, true]]);
});

test('(2) explicit limit: the real bridge refuses a stale shot; the runner refuses a stale press frame', { skip: noPython }, async t => {
  const req = { cmd: 'window_input', shot: 'wstale', window: WINDOW, action: { type: 'key', key: 'w' } };
  const stale = realBridge({ req: { ...req, max_age_ms: 3000 }, frame_age_ms: 10_000, identity: IDENTITY });
  assert.equal(stale.result.ok, false); assert.equal(stale.result.error, 'shot_stale'); assert.deepEqual(stale.events, []);
  assert.equal(realBridge({ req: { ...req, max_age_ms: 15000 }, frame_age_ms: 10_000, identity: IDENTITY }).result.ok, true);
  assert.equal(realBridge({ req, frame_age_ms: 10_000, identity: IDENTITY }).result.ok, true, 'absent = no age check');
  for (const bad of [0, '3000', true, 1.5, -1]) assert.equal(realBridge({ req: { ...req, max_age_ms: bad }, identity: IDENTITY }).result.error, 'invalid_capture_age');

  // Runner with UEFN_PLAYTEST_INPUT_MAX_AGE_MS=3000: the judged frame is 10 s old, the recapture is also stale.
  const h = harness(t, { env: { UEFN_PLAYTEST_INPUT_MAX_AGE_MS: '3000' }, captureAge: n => (n === 2 ? 5000 : 0) });
  await runPlaytest(ARGS, h.deps);
  const result = await done(h.id);
  assert.equal(result.reason, 'fresh_window_required_for_input');
  assert.equal(h.captures.length, 2, 'judged frame + one stale recapture'); assert.deepEqual(inputs(h), []); assert.deepEqual(h.events, []);

  // With a fresh recapture the configured limit is sent and the real bridge accepts.
  const ok = harness(t, { env: { UEFN_PLAYTEST_INPUT_MAX_AGE_MS: '3000' } });
  await runPlaytest(ARGS, ok.deps);
  assert.equal((await done(ok.id)).inputs, 1);
  assert.equal(inputs(ok)[0].max_age_ms, 3000);
  assert.equal(inputs(ok)[0].shot, ok.issued[1], 'pressed on the fresh recapture');
});

for (const [name, opts, error] of [
  ['foreground window', { foreground: '999' }, 'window_focus_changed'],
  ['process start', { live: { process_started: '124' } }, 'window_identity_changed'],
  ['window rectangle', { live: { rect: [1, 0, 280, 280] } }, 'window_identity_changed'],
  ['executable', { live: { executable: 'notepad.exe' } }, 'window_identity_changed'],
]) {
  test(`(3) limit off: changed ${name} still refuses in the real bridge with no input`, { skip: noPython }, async t => {
    const h = harness(t, opts);
    await runPlaytest(ARGS, h.deps);
    const result = await done(h.id);
    assert.equal(result.inputs, 0);
    assert.equal(result.reason, `scoped_input_refused: ${error}`);
    assert.equal(Object.hasOwn(inputs(h)[0], 'max_age_ms'), false);
    assert.deepEqual(h.events, []);
  });
}

test('(3) limit off: a shot the bridge never issued is refused', { skip: noPython }, () => {
  const out = realBridge({ req: { cmd: 'window_input', shot: 'wunknown', window: WINDOW, action: { type: 'key', key: 'w' } }, identity: IDENTITY, register_shot: false });
  assert.equal(out.result.error, 'shot_stale'); assert.deepEqual(out.events, []);
});

test('(4) old bridge (#236, real code at 5442a3ad): runner sends the old 3000 ms default and keeps the recapture rule', { skip: noPython || (!oldBridgeDir && 'git history unavailable') }, async t => {
  assert.equal(realBridge({ req: { cmd: 'ping' }, bridge_dir: oldBridgeDir }).result.capabilities.input_max_age_optional, undefined);
  for (const env of [{}, { UEFN_PLAYTEST_INPUT_MAX_AGE_MS: '15000' }]) {
    const h = harness(t, { env, bridgeDir: oldBridgeDir });
    await runPlaytest(ARGS, h.deps);
    const result = await done(h.id);
    assert.equal(result.inputs, 1, result.reason);
    assert.equal(inputs(h)[0].shot, h.issued[1], 'old guard semantics: a 10 s old judged frame is recaptured before the press');
    assert.equal(inputs(h)[0].max_age_ms, 3000);
    assert.deepEqual(h.events, [['key', 87, false], ['key', 87, true]]);
  }
  // The old bridge's own guard is unchanged: a stale shot at 3000 ms is refused.
  const stale = realBridge({ req: { cmd: 'window_input', shot: 'wold', window: WINDOW, action: { type: 'key', key: 'w' }, max_age_ms: 3000 }, bridge_dir: oldBridgeDir, frame_age_ms: 10_000, identity: IDENTITY });
  assert.equal(stale.result.error, 'shot_stale');
});

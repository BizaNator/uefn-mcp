// VISL-564 runner timeline: compact typed events (frame_capture, model_decision, input_delivered,
// game_log) under stable event_ids, staged in the hosted run timeline before the terminal update.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, appendFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { runPlaytest, playtestStatus, HOST_MONOTONIC_CLOCK_ID, TIMELINE_SOURCE_KINDS } from '../src/playtest-runner.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
let directory, previous;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'timeline-')); previous = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previous === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previous; await rm(directory, { recursive: true, force: true }); });

const WINDOW = { hwnd: '101', pid: 42, process_started: '123' };
const stamps = [];
const frame = () => {
  const captured_at = new Date(Date.now() - 2).toISOString(); stamps.push(captured_at);
  return { image: png, png, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at, width: 280, height: 280, roi: [0, 0, 280, 280], origin: [0, 0], scale: 1, sha256: createHash('sha256').update(png).digest('hex'), shot: `w${randomUUID().replaceAll('-', '')}`, window: { ...WINDOW, rect: [0, 0, 280, 280] } } };
};

function harness({ receipt = { ok: true }, log } = {}) {
  let revision = 0, step = 0; const id = `fixture-${randomUUID()}`, calls = [];
  const hosted = { call: async (name, args) => {
    calls.push({ name, args });
    if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
    if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
    if (name === 'playtest_run_update') return { run: { revision: ++revision } };
    if (name === 'visual_review') { step++; return { status: 'reviewed', model: 'jev-1.14.0', observations: [], answers: { done: { type: 'noul', noul: step >= 2 ? 0.99 : 0.01 } } }; }
    return { status: 'ok' };
  }, upload: async () => ({ revision: ++revision, evidence: { id: `e${revision}` } }) };
  const bridge = async req => {
    if (req.cmd === 'ping') return { capabilities: { window_input: 1, mouse_hold: true, ptt: true, input_max_age_optional: true } };
    await new Promise(r => setTimeout(r, 3));
    if (log) await appendFile(log, 'MISSION_DONE\n');   // the press makes the game log the marker
    return receipt;
  };
  return { id, calls, deps: { env: {}, hosted, evidence: { resolve: () => null }, capture: async () => frame(), bridge } };
}
const scenarioWith = log => ({ name: 'Press then witness', initial: 'act', states: {
  act: { questions: { done: { type: 'noul', instructions: 'Done in @image:frame?' } }, rules: [{ action: { type: 'key', key: 'e' }, next: 'verify' }] },
  verify: { questions: { done: { type: 'noul', instructions: 'Done in @image:frame?' } }, rules: [{ when: { question: 'done', gte: 0.8 }, outcome: 'PASS', witness: { kind: 'log_contains', path: log, text: 'MISSION_DONE' } }] },
} });
async function done(run_id) {
  for (let i = 0; i < 1000; i++) { const s = await playtestStatus({ run_id }); if (s.state !== 'running') return s; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('run did not finish');
}

test('frame capture, judge completion, bridge-confirmed input and the log witness each emit a typed event in order', async () => {
  const log = join(directory, `game-${randomUUID()}.log`); await writeFile(log, 'boot\n');
  const h = harness({ log });
  const first = stamps.length;
  await runPlaytest({ project_id: 'p', mode: 'control', scenario: scenarioWith(log), limits: { max_steps: 3, max_seconds: 20, settle_ms: 0 }, report: false }, h.deps);
  const result = await done(h.id);
  assert.equal(result.outcome, 'PASS', result.reason);
  const tl = result.timeline;
  assert.deepEqual(tl.map(e => `${e.source_kind}:${e.step}`), ['frame_capture:1', 'model_decision:1', 'input_delivered:1', 'frame_capture:2', 'model_decision:2', 'game_log:2']);
  for (const e of tl) {
    assert.ok(TIMELINE_SOURCE_KINDS.includes(e.source_kind));
    assert.equal(e.event_id, `${h.id}:${e.source_kind}:${e.source_sequence}`);
    assert.ok(Number.isFinite(Date.parse(e.normalized_utc)) && e.uncertainty_ms >= 0 && typeof e.tag === 'string');
    assert.deepEqual(Object.keys(e).filter(k => !['event_id', 'source_kind', 'source_sequence', 'clock_id', 'original_time', 'normalized_utc', 'step', 'evidence_ids', 'tag', 'uncertainty_ms', 'bracket_ms'].includes(k)), []);
  }
  assert.deepEqual(tl.filter(e => e.source_kind === 'frame_capture').map(e => e.source_sequence), [1, 2]);
  // Host monotonic events share one clock_id and are ordered on it.
  const host = tl.filter(e => e.clock_id === HOST_MONOTONIC_CLOCK_ID);
  assert.equal(host.length, 5);
  for (let i = 1; i < host.length; i++) assert.ok(host[i].original_time >= host[i - 1].original_time, `${host[i].event_id} after ${host[i - 1].event_id}`);
  // Frame capture carries the bridge's own capture stamp.
  assert.equal(tl[0].normalized_utc, stamps[first]); assert.equal(tl[0].tag, 'frame:fortnite');
  // No bridge time reported: an explicit [before, after] bracket around the confirmed call.
  const input = tl[2];
  assert.equal(input.tag, 'input:key:e'); assert.equal(input.bracket_ms.length, 2);
  assert.ok(input.bracket_ms[0] <= input.bracket_ms[1]); assert.equal(input.original_time, input.bracket_ms[0]);
  assert.equal(input.uncertainty_ms, Math.round((input.bracket_ms[1] - input.bracket_ms[0]) / 2 * 1000) / 1000);
  // Game log: position in bytes, no path, no raw text.
  const logEvent = tl[5];
  assert.equal(logEvent.clock_id, 'game_log_bytes'); assert.ok(logEvent.original_time > 0); assert.equal(logEvent.tag, 'log_witness');
  const text = JSON.stringify(tl);
  assert.equal(text.includes(log), false); assert.equal(text.includes('MISSION_DONE'), false); assert.equal(/https?:/.test(text), false);
  // Clock id is compatible with recorder anchors on this host (host_monotonic_ms) without naming the host.
  assert.match(HOST_MONOTONIC_CLOCK_ID, /^host_monotonic_ms:[0-9a-f]{12}:boot=\d{4}-/);
  // Kept locally as well.
  const local = JSON.parse(await readFile(join(directory, h.id, 'timeline.json'), 'utf8'));
  assert.equal(local.events.length, tl.length);
});

test('timeline events reach the hosted run before the terminal update; the terminal record is unchanged', async () => {
  const log = join(directory, `game-${randomUUID()}.log`); await writeFile(log, 'boot\n');
  const h = harness({ log });
  await runPlaytest({ project_id: 'p', mode: 'control', scenario: scenarioWith(log), limits: { max_steps: 3, max_seconds: 20, settle_ms: 0 }, report: false }, h.deps);
  const result = await done(h.id);
  const updates = h.calls.filter(c => c.name === 'playtest_run_update');
  const terminalIndex = updates.findIndex(c => c.args.lifecycle && c.args.lifecycle !== 'running');
  assert.ok(terminalIndex > 0);
  const hostedTimeline = updates.slice(0, terminalIndex).flatMap(c => c.args.event?.events || []).filter(e => e.type === 'timeline');
  assert.deepEqual(hostedTimeline.map(e => e.event_id), result.timeline.map(e => e.event_id));
  const terminalEvents = updates[terminalIndex].args.event.events;
  assert.equal(terminalEvents.some(e => e.type === 'timeline'), false);
  assert.ok(terminalEvents.some(e => e.type === 'terminal' && e.witness?.verified));
});

test('a bridge-reported delivery time is used as the input_delivered time', async () => {
  const delivered_at = new Date(Date.now() + 1).toISOString();
  const h = harness({ receipt: { ok: true, delivered_at, uncertainty_ms: 4 } });
  const scenario = { name: 'Press', initial: 'act', states: { act: { questions: {}, rules: [{ action: { type: 'key', key: 'e' }, next: 'end' }] }, end: { questions: {}, rules: [{ outcome: 'OBSERVED' }] } } };
  await runPlaytest({ project_id: 'p', mode: 'control', scenario, limits: { max_steps: 2, max_seconds: 20, settle_ms: 0 }, report: false }, h.deps);
  const result = await done(h.id);
  const input = result.timeline.find(e => e.source_kind === 'input_delivered');
  assert.equal(input.clock_id, 'bridge_utc'); assert.equal(input.original_time, delivered_at); assert.equal(input.normalized_utc, delivered_at);
  assert.equal(input.uncertainty_ms, 4); assert.equal(Object.hasOwn(input, 'bracket_ms'), false);
});

test('a refused input emits no input_delivered event', async () => {
  const h = harness({ receipt: { ok: false, error: 'window_focus_changed' } });
  const scenario = { name: 'Press', initial: 'act', states: { act: { questions: {}, rules: [{ action: { type: 'key', key: 'e' }, next: 'act' }] } } };
  await runPlaytest({ project_id: 'p', mode: 'control', scenario, limits: { max_steps: 2, max_seconds: 20, settle_ms: 0 }, report: false }, h.deps);
  const result = await done(h.id);
  assert.match(result.reason, /window_focus_changed/);
  assert.deepEqual(result.timeline.map(e => e.source_kind), ['frame_capture', 'model_decision']);
});

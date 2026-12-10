// VISL-564 runner timeline: compact typed events (frame_capture, model_decision, input_delivered,
// game_log) under stable event_ids, staged in the hosted run timeline before the terminal update.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, appendFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { runPlaytest, playtestStatus, TIMELINE_SOURCE_KINDS } from '../src/playtest-runner.js';
import { hostClockIdentity, sameClock, hostIdFile } from '../src/host-clock.js';
import { withProjectScope } from './fixtures/hosted-scope.js';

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
  return { id, calls, deps: { env: { UEFN_RECORDER_DIR: join(directory, 'recorder') }, hosted: withProjectScope(hosted), evidence: { resolve: () => null }, capture: async () => frame(), bridge } };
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
    assert.deepEqual(Object.keys(e).filter(k => !['event_id', 'source_kind', 'source_sequence', 'clock_id', 'original_time', 'host_monotonic_ns', 'normalized_utc', 'step', 'evidence_ids', 'tag', 'uncertainty_ms', 'bracket_ms', 'bracket_ns'].includes(k)), []);
  }
  assert.deepEqual(tl.filter(e => e.source_kind === 'frame_capture').map(e => e.source_sequence), [1, 2]);
  // Host monotonic events share one clock_id and are ordered on it.
  const clock = result.timeline_summary.clock;
  const host = tl.filter(e => e.clock_id === clock.clock_id);
  assert.equal(host.length, 5);
  for (const e of host) assert.equal(Number(BigInt(e.host_monotonic_ns) / 1000n) / 1000, e.original_time, 'ns alongside ms, same reading');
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
  // The shared local clock: the recorder's host_id file, hrtime_ns, monotonic_zero_utc; no host name.
  assert.match(clock.clock_id, /^hrtime_ns:[0-9a-f]{32}$/); assert.equal(clock.monotonic, 'hrtime_ns');
  assert.equal(clock.host_id, (await readFile(hostIdFile({ UEFN_RECORDER_DIR: join(directory, 'recorder') }), 'utf8')).trim());
  assert.equal(input.bracket_ns.length, 2);
  const [startSample, endSample] = result.timeline_summary.clock_samples;
  assert.equal(startSample.at, 'run_start'); assert.equal(endSample.at, 'run_end');
  assert.ok(BigInt(startSample.host_monotonic_ns) < BigInt(endSample.host_monotonic_ns));
  assert.ok(BigInt(startSample.host_monotonic_ns) <= BigInt(host[0].host_monotonic_ns));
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

test('uploaded selected frames attach their evidence ids to the frame_capture events (hosted copy too)', async () => {
  const log = join(directory, `game-${randomUUID()}.log`); await writeFile(log, 'boot\n');
  const h = harness({ log });
  const uploads = [];
  const upload = h.deps.hosted.upload;
  h.deps.hosted.upload = async (scope, value) => { const receipt = await upload(scope, value); uploads.push({ filename: value.filename, id: receipt.evidence.id }); return receipt; };
  await runPlaytest({ project_id: 'p', mode: 'control', scenario: scenarioWith(log), limits: { max_steps: 3, max_seconds: 20, settle_ms: 0 }, report: false }, h.deps);
  const result = await done(h.id);
  const frames = result.timeline.filter(e => e.source_kind === 'frame_capture');
  // Step 1's frame is saved as the transition screenshot (it also counts as the start frame).
  const start = uploads.find(u => /^0001-(start|transition)\.png$/.test(u.filename)), final = uploads.find(u => u.filename.endsWith('-final.png'));
  assert.ok(start && final, JSON.stringify(uploads));
  assert.deepEqual(frames[0].evidence_ids, [start.id], 'the step-1 frame is its uploaded screenshot');
  assert.deepEqual(frames[1].evidence_ids, [final.id], 'the last frame is the final screenshot');
  const hosted = h.calls.filter(c => c.name === 'playtest_run_update').flatMap(c => c.args.event?.events || []).filter(e => e.type === 'timeline' && e.source_kind === 'frame_capture');
  assert.deepEqual(hosted.map(e => e.evidence_ids), [[start.id], [final.id]]);
  // Local-only ids (local:...) are never linked.
  assert.ok(frames.every(e => (e.evidence_ids || []).every(id => !String(id).startsWith('local:'))));
});

test('timeline has its own hosted budget: step-event overflow does not drop timeline events; the summary says complete', async () => {
  const h = harness();
  // Large observations fill the shared step-event budget quickly.
  const call = h.deps.hosted.call;
  h.deps.hosted.call = async (name, args) => name === 'visual_review' ? { status: 'reviewed', model: 'jev-1.14.0', observations: [{ note: 'x'.repeat(3500) }], answers: {} } : call(name, args);
  const scenario = { name: 'Wait loop', initial: 'w', states: { w: { questions: {}, rules: [{ action: { type: 'wait', ms: 0 }, next: 'w2' }] }, w2: { questions: {}, rules: [{ action: { type: 'wait', ms: 0 }, next: 'w' }] } } };
  await runPlaytest({ project_id: 'p', mode: 'control', scenario, limits: { max_steps: 30, max_seconds: 20, settle_ms: 0, no_progress_steps: 100 }, report: false }, h.deps);
  const result = await done(h.id);
  assert.ok(result.omitted_hosted_events > 0, 'step events overflowed the shared budget');
  const hosted = h.calls.filter(c => c.name === 'playtest_run_update').flatMap(c => c.args.event?.events || []);
  const hostedTimeline = hosted.filter(e => e.type === 'timeline');
  assert.equal(hostedTimeline.length, result.timeline.length);
  assert.equal(result.timeline.length, 60, '30 frames + 30 decisions');
  const summary = hosted.find(e => e.type === 'timeline_summary');
  assert.equal(summary.complete, true); assert.equal(summary.dropped, 0);
  assert.equal(summary.local_events, 60); assert.equal(summary.hosted_events, 60);
  assert.deepEqual(summary.hosted_ranges, { frame_capture: [1, 30], model_decision: [1, 30] });
  assert.deepEqual(result.timeline_summary, summary);
});

test('a failed timeline batch is reported: local vs hosted ranges and a dropped count, complete=false', async () => {
  const h = harness();
  const call = h.deps.hosted.call;
  let failed = false;
  h.deps.hosted.call = async (name, args) => {
    if (name === 'playtest_run_update' && !failed && args.event?.events?.some(e => e.type === 'timeline')) { failed = true; throw new Error('hosted_update_http_503'); }
    return call(name, args);
  };
  const scenario = { name: 'Press', initial: 'act', states: { act: { questions: {}, rules: [{ action: { type: 'key', key: 'e' }, next: 'end' }] }, end: { questions: {}, rules: [{ outcome: 'OBSERVED' }] } } };
  await runPlaytest({ project_id: 'p', mode: 'control', scenario, limits: { max_steps: 2, max_seconds: 20, settle_ms: 0 }, report: false }, h.deps);
  const result = await done(h.id);
  const summary = result.timeline_summary;
  assert.equal(summary.complete, false);
  assert.equal(summary.local_events, result.timeline.length);
  assert.equal(summary.dropped, summary.local_events - summary.hosted_events);
  assert.ok(summary.dropped > 0);
  assert.deepEqual(summary.local_ranges.frame_capture, [1, 2]);
  const hostedSummary = h.calls.filter(c => c.name === 'playtest_run_update').flatMap(c => c.args.event?.events || []).find(e => e.type === 'timeline_summary');
  assert.deepEqual(hostedSummary, summary);
  const local = JSON.parse(await readFile(join(directory, h.id, 'timeline.json'), 'utf8'));
  assert.deepEqual(local.summary, summary);
});

test('one shared clock with the recorder: the run adopts the recorder folder host_id; identities compare as the same clock', async () => {
  const recorderDir = join(directory, `rec-${randomUUID()}`);
  // As the recorder (#249 clockIdentity) leaves it: a random 32-hex id in <recorder>/host-id.
  const recorderHostId = randomUUID().replaceAll('-', '');
  await (await import('node:fs/promises')).mkdir(recorderDir, { recursive: true });
  await writeFile(join(recorderDir, 'host-id'), `${recorderHostId}\n`);
  const recorderClock = { host_id: recorderHostId, monotonic: 'hrtime_ns', monotonic_zero_utc: new Date(Date.now() - Number(process.hrtime.bigint() / 1_000_000n)).toISOString() };
  const h = harness(); h.deps.env = { UEFN_RECORDER_DIR: recorderDir };
  const scenario = { name: 'Press', initial: 'act', states: { act: { questions: {}, rules: [{ action: { type: 'key', key: 'e' }, next: 'end' }] }, end: { questions: {}, rules: [{ outcome: 'OBSERVED' }] } } };
  await runPlaytest({ project_id: 'p', mode: 'control', scenario, limits: { max_steps: 2, max_seconds: 20, settle_ms: 0 }, report: false }, h.deps);
  const result = await done(h.id);
  const clock = result.timeline_summary.clock;
  assert.equal(clock.host_id, recorderHostId);
  assert.equal(clock.clock_id, `hrtime_ns:${recorderHostId}`);
  assert.ok(sameClock(recorderClock, clock), JSON.stringify({ recorderClock, clock }));
  assert.equal(sameClock({ ...recorderClock, host_id: 'f'.repeat(32) }, clock), false, 'another host');
  assert.equal(sameClock({ ...recorderClock, monotonic_zero_utc: new Date(Date.parse(recorderClock.monotonic_zero_utc) - 60_000).toISOString() }, clock), false, 'another boot');
  assert.ok(result.timeline.filter(e => e.source_kind !== 'game_log' && e.clock_id !== 'bridge_utc').every(e => e.clock_id === clock.clock_id));
  // hostClockIdentity is stable across calls with the same folder.
  assert.equal((await hostClockIdentity({ env: { UEFN_RECORDER_DIR: recorderDir } })).host_id, recorderHostId);
});

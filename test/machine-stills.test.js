import test from 'node:test';
import assert from 'node:assert/strict';
import { stillsDue, createStillUploader, captureEditorStill, STILL_MAX_BYTES, STILL_RETRY_MS } from '../src/machine-stills.js';
import { presenceTick } from '../src/machine-presence.js';

const checkin = (studios) => ({ checked_in: studios.length, studios });
const studio = (org_id, extra = {}) => ({ org_id, ok: true, stills_enabled: true, stills_interval_min: 15, stills_apps: ['uefn', 'fortnite'], ...extra });
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 0xff, 0xd9]);

test('a Studio wants a picture at its own interval, never at 0, never when it turned UEFN pictures off', () => {
  const now = 10 * 60 * 60_000;
  const answer = checkin([studio('a'), studio('b', { stills_interval_min: 0 }), studio('c', { stills_enabled: false }),
    studio('d', { stills_apps: ['blender'] }), { org_id: 'e', ok: false }, studio('f', { stills_interval_min: 60 })]);
  assert.deepEqual(stillsDue(answer, {}, now), ['a', 'f']);
  // 14 min 40 s after the last one is close enough to a 15-minute interval for a once-a-minute tick.
  assert.deepEqual(stillsDue(answer, { a: now - 14 * 60_000 - 40_000, f: now - 20 * 60_000 }, now), ['a']);
  assert.deepEqual(stillsDue(answer, { a: now - 5 * 60_000, f: now - 20 * 60_000 }, now), []);
  assert.deepEqual(stillsDue({ error: 'x' }), []);
});

test('the uploader sends one editor picture to each Studio that is due, then waits for the interval', async () => {
  let t = 1_000_000_000;
  const calls = [];
  let shots = 0;
  const upload = createStillUploader({ env: {}, now: () => t,
    hosted: { call: async (name, args) => { calls.push([name, args]); return { still_id: 'x' }; } },
    capture: async () => { shots++; return { image: JPEG, captured_at: '2026-12-11T15:00:00.000Z' }; } });
  const answer = checkin([studio('org_a'), studio('org_b', { stills_interval_min: 5 })]);
  const first = await upload({ checkin: answer, running: true, machine_id: 'EROS' });
  assert.equal(first.state, 'uploaded');
  assert.equal(first.studios, 2);
  assert.equal(shots, 1);
  assert.deepEqual(calls.map(([n, a]) => [n, a.org_id, a.machine_id, a.content_type, a.app]),
    [['studio_machine_still_upload', 'org_a', 'EROS', 'image/jpeg', 'uefn'], ['studio_machine_still_upload', 'org_b', 'EROS', 'image/jpeg', 'uefn']]);
  assert.equal(calls[0][1].data_base64, JPEG.toString('base64'));
  assert.match(calls[0][1].request_id, /^still:[0-9a-f]{32}$/);
  assert.equal(calls[0][1].captured_at, '2026-12-11T15:00:00.000Z');
  t += 60_000;
  assert.equal((await upload({ checkin: answer, running: true, machine_id: 'EROS' })).state, 'not_due');
  t += 4 * 60_000;
  await upload({ checkin: answer, running: true, machine_id: 'EROS' });
  assert.deepEqual(calls.slice(2).map(([, a]) => a.org_id), ['org_b']);
  // UEFN closed, no check-in, or this PC opted out: no picture is taken.
  t += 60 * 60_000;
  assert.equal((await upload({ checkin: answer, running: false, machine_id: 'EROS' })).state, 'uefn_closed');
  assert.equal((await upload({ checkin: { error: 'x' }, running: true, machine_id: 'EROS' })).state, 'no_checkin');
  const off = createStillUploader({ env: { UEFN_MACHINE_STILLS: '0' }, hosted: { call: async () => assert.fail('no upload') }, capture: async () => assert.fail('no capture') });
  assert.equal((await off({ checkin: answer, running: true, machine_id: 'EROS' })).state, 'disabled');
  assert.equal(shots, 2);
});

test('when the bridge cannot take the picture, the reason is kept and it is tried again in five minutes', async () => {
  let t = 5_000_000;
  let tries = 0;
  const upload = createStillUploader({ env: {}, now: () => t, hosted: { call: async () => ({}) },
    capture: async () => { tries++; throw new Error('CU bridge timed out after 15000ms — is uefn_cu_bridge.py running on 127.0.0.1:8766?'); } });
  const answer = checkin([studio('org_a')]);
  const first = await upload({ checkin: answer, running: true, machine_id: 'EROS' });
  assert.equal(first.state, 'capture_failed');
  assert.match(first.error, /^CU bridge timed out/);
  assert.doesNotMatch(first.error, /[—?]/);
  t += 60_000;
  assert.equal((await upload({ checkin: answer, running: true, machine_id: 'EROS' })).state, 'waiting_retry');
  t += STILL_RETRY_MS;
  await upload({ checkin: answer, running: true, machine_id: 'EROS' });
  assert.equal(tries, 2);
});

test('a refused upload waits for that Studio\'s next interval', async () => {
  let t = 9_000_000;
  let calls = 0;
  const upload = createStillUploader({ env: {}, now: () => t, hosted: { call: async () => { calls++; throw new Error('payload_too_large'); } },
    capture: async () => ({ image: JPEG, captured_at: 'x' }) });
  const answer = checkin([studio('org_a')]);
  const out = await upload({ checkin: answer, running: true, machine_id: 'EROS' });
  assert.deepEqual([out.state, out.error], ['upload_failed', 'payload_too_large']);
  t += 60_000;
  assert.equal((await upload({ checkin: answer, running: true, machine_id: 'EROS' })).state, 'not_due');
  assert.equal(calls, 1);
});

test('the editor picture is JPEG of the UEFN window only, made smaller until it fits 1 MiB', async () => {
  const asks = [];
  const big = Buffer.alloc(STILL_MAX_BYTES + 1);
  const capture = async (opts) => { asks.push(opts); return { image: asks.length < 3 ? big : JPEG, out: { captured_at: 'when' } }; };
  const out = await captureEditorStill(capture);
  assert.equal(out.image, JPEG);
  assert.equal(out.captured_at, 'when');
  assert.deepEqual(asks.map((a) => [a.target, a.format, a.maxEdge]), [['uefn', 'jpeg', 1280], ['uefn', 'jpeg', 960], ['uefn', 'jpeg', 720]]);
  await assert.rejects(captureEditorStill(async () => ({ image: big })), /still_too_large/);
});

test('a presence tick uploads after the check-in and the connector, and a failing picture never fails the tick', async () => {
  const order = [];
  const hosted = { call: async (name) => { order.push(name); return checkin([studio('org_a')]); } };
  const result = await presenceTick({ env: {}, signedIn: async () => true, hosted, machineId: 'EROS', checkUefn: async () => true,
    superviseRelay: async () => { order.push('supervise'); return { state: 'running', project_id: 'city' }; },
    uploadStill: async ({ checkin: c, running, machine_id }) => { order.push(`still:${running}:${machine_id}:${c.studios.length}`); return { state: 'uploaded' }; } });
  assert.deepEqual(order, ['studio_machine_checkin_all', 'supervise', 'still:true:EROS:1']);
  assert.equal(result.still.state, 'uploaded');
  const broken = await presenceTick({ env: {}, signedIn: async () => true, hosted, machineId: 'EROS', checkUefn: async () => true,
    superviseRelay: async () => ({ state: 'running' }), uploadStill: async () => { throw new Error('boom'); } });
  assert.deepEqual([broken.state, broken.still.state], ['ok', 'error']);
});

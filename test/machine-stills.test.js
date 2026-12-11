import test from 'node:test';
import assert from 'node:assert/strict';
import { createStillUploader, captureEditorStill, STILL_MAX_BYTES, STILL_RETRY_MS } from '../src/machine-stills.js';
import { presenceTick, startMachinePresence } from '../src/machine-presence.js';

const studio = (org_id, extra = {}) => ({ org_id, ok: true, stills_enabled: true, stills_interval_min: 15, stills_apps: ['uefn', 'fortnite'], ...extra });
const machine_id = 'fixture-PC';
const relay = { state: 'running', engine: 'uefn', machine_id, org_id: 'org_a', project_id: 'canonical-city' };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
const frame = { image: JPEG, captured_at: '2026-12-11T15:00:00.000Z', current: () => true };
const matcher = () => true;

test('pictures go only to the canonical active Studio, at its full interval, with one event ID per capture', async () => {
  let t = 1_000_000_000;
  const calls = [];
  let shots = 0;
  const upload = createStillUploader({ env: {}, now: () => t,
    capture: async (scope, matches) => {
      assert.deepEqual(scope, { org_id: 'org_a', project_id: 'canonical-city', machine_id });
      assert.equal(matches, matcher);
      shots++;
      return frame;
    } });
  const checkin = { studios: [studio('org_a'), studio('foreign', { stills_interval_min: 5 })] };
  const input = { checkin, relay, machine_id, matchesRegistration: matcher, identifyStillProject: () => {},
    sendStill: async args => { calls.push(args); return { still_id: 'fixture' }; } };
  assert.equal((await upload(input)).state, 'uploaded');
  t += 14 * 60_000 + 40_000;
  assert.equal((await upload(input)).state, 'not_due');
  t += 20_000;
  assert.equal((await upload(input)).state, 'uploaded');
  assert.equal(shots, 2);
  assert.deepEqual(calls.map(a => [a.org_id, a.machine_id, a.app, a.content_type, a.captured_at, a.data_base64]),
    Array(2).fill(['org_a', machine_id, 'uefn', 'image/jpeg', frame.captured_at, JPEG.toString('base64')]));
  assert.match(calls[0].request_id, /^still:[0-9a-f]{32}$/);
  assert.notEqual(calls[0].request_id, calls[1].request_id);
});

test('closed/switching editors, missing or foreign enrollment, opted out, and legacy replies take zero pictures', async () => {
  const input = { relay, machine_id, checkin: { studios: [studio('org_a')] }, matchesRegistration: matcher, identifyStillProject: () => {},
    sendStill: () => assert.fail('no upload') };
  for (const override of [
    { relay: { ...relay, state: 'uefn_closed' } },
    { relay: { ...relay, state: 'switching_project' } },
    { relay: { ...relay, stop_requested: true } },
    { relay: { ...relay, org_id: 'unknown' } },
    { relay: { ...relay, machine_id: 'another-machine' } },
    { matchesRegistration: undefined },
    { checkin: { studios: [studio('foreign')] } },
    { checkin: { studios: [studio('org_a'), studio('org_a')] } },
    ...[{ stills_enabled: false }, { stills_enabled: undefined }, { stills_interval_min: 0 },
      { stills_apps: [] }, { stills_apps: undefined }, { stills_apps: ['fortnite'] },
      { command: { command_id: 'queued' } }].map(value => ({ checkin: { studios: [studio('org_a', value)] } })),
  ]) {
    const uploader = createStillUploader({ env: {}, capture: () => assert.fail('no capture') });
    assert.ok(['not_routed', 'not_due'].includes((await uploader({ ...input, ...override })).state));
  }
  const off = createStillUploader({ env: { UEFN_MACHINE_STILLS: '0' }, capture: () => assert.fail('no capture') });
  assert.equal((await off(input)).state, 'disabled');
});

test('verified capture loss and lost upload acknowledgements cannot flood or upload stale pixels', async () => {
  let t = 5_000_000;
  let shots = 0;
  let calls = 0;
  const uploader = createStillUploader({ env: {}, now: () => t, capture: async () => {
    shots++;
    if (shots === 1) throw new Error('synthetic locked desktop');
    return frame;
  } });
  const input = { relay, machine_id, checkin: { studios: [studio('org_a')] }, matchesRegistration: matcher, identifyStillProject: () => {},
    sendStill: async () => { calls++; throw new Error('simulated lost acknowledgement'); } };
  assert.equal((await uploader(input)).state, 'capture_failed');
  t += STILL_RETRY_MS - 1;
  assert.equal((await uploader(input)).state, 'waiting_retry');
  t++;
  assert.equal((await uploader({ ...input, current: () => false })).state, 'not_routed');
  assert.equal((await uploader(input)).state, 'upload_failed');
  assert.equal((await uploader(input)).state, 'not_due');
  assert.equal(calls, 1);
});

test('smaller JPEG attempts retain the same verified process selector', async () => {
  const asks = [];
  const timedEditor = { pid: 42, process_started: '123' };
  const big = Buffer.alloc(STILL_MAX_BYTES + 1);
  const capture = async opts => {
    asks.push(opts);
    return { image: asks.length < 3 ? big : JPEG, out: { captured_at: frame.captured_at } };
  };
  assert.deepEqual(await captureEditorStill(capture, timedEditor), { image: JPEG, captured_at: frame.captured_at });
  assert.deepEqual(asks.map(a => [a.target, a.timedEditor, a.format, a.maxEdge]),
    [1280, 960, 720].map(edge => ['uefn', timedEditor, 'jpeg', edge]));
});

test('presence waits for one check-in on the same canonical project before scheduling a picture', async () => {
  const order = [];
  const deps = { env: {}, signedIn: async () => true, machineId: machine_id, checkUefn: async () => true,
    hosted: { checkInMachine: async args => {
      order.push(['checkin', args.project_id]); return { checkin: { studios: [studio('org_a')] } };
    } },
    superviseRelay: async () => { order.push(['supervise']); return relay; },
    scheduleStill: input => order.push(['still', input.relay.project_id]) };
  await presenceTick(deps);
  assert.deepEqual(order, [['checkin', undefined], ['supervise']]);
  order.length = 0;
  await presenceTick({ ...deps, lastRelay: relay });
  assert.deepEqual(order, [['checkin', 'canonical-city'], ['supervise'], ['still', 'canonical-city']]);
});

test('a stalled picture does not block the next presence heartbeat', async () => {
  const release = Promise.withResolvers();
  const nextTick = Promise.withResolvers();
  const keepAlive = setTimeout(() => nextTick.reject(new Error('heartbeat stalled')), 1500);
  let ticks = 0;
  let inFlight;
  const stop = await startMachinePresence({ env: {}, machineId: machine_id, intervalMs: 10,
    lock: { take: () => true, release: () => {} }, signedIn: async () => true, log: () => {},
    checkUefn: async () => true, superviseRelay: async () => relay, takeLaunches: () => null,
    receipts: { pending: () => [] },
    hosted: { checkInMachine: async () => {
      if (++ticks === 3) nextTick.resolve();
      return { checkin: { studios: [studio('org_a')] } };
    } },
    uploadStill: async input => {
      inFlight ??= input;
      await release.promise;
      return { state: 'not_routed' };
    },
  });
  try {
    await nextTick.promise;
    assert.equal(inFlight.current(), false);
  } finally {
    stop(); release.resolve(); clearTimeout(keepAlive);
  }
});

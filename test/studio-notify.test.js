import test from 'node:test';
import assert from 'node:assert/strict';
import { showStudioNotices, studioNotifyOff } from '../src/studio-notify.js';
import { presenceTick } from '../src/machine-presence.js';

const answer = {
  checked_in: 2,
  studios: [
    { org_id: 'org_a', ok: true, notices: [
      { notice_id: 'n1', kind: 'agent_blocked', title: 'Claude is blocked', body: "UEFN asks for a sign-in'); Remove-Item C:\\ -Recurse #" },
      { notice_id: 'n2', kind: 'asset_alert', title: 'Moderation alert: uploads stopped', body: 'T_Sign: rejected' },
    ] },
    { org_id: 'org_b', ok: false, code: 'forbidden', notices: [{ notice_id: 'x', kind: 'report', title: 'never' }] },
  ],
};
const spawner = () => {
  const runs = [];
  return { runs, spawn: (cmd, args) => { runs.push([cmd, args]); return { on() {}, unref() {} }; } };
};

test('each notice of a Studio that answered shows once as a toast; text travels encoded, never as PowerShell', () => {
  const { runs, spawn } = spawner();
  const seen = new Set();
  assert.deepEqual(showStudioNotices(answer, { env: {}, platform: 'win32', spawn, seen }), { shown: 2, skipped: 0 });
  assert.equal(runs.length, 2);
  assert.equal(runs[0][0], 'powershell.exe');
  assert.ok(runs[0][1].includes('-EncodedCommand'));
  assert.doesNotMatch(JSON.stringify(runs), /Remove-Item/);
  const script = Buffer.from(runs[0][1].at(-1), 'base64').toString('utf16le');
  const xml = Buffer.from(/FromBase64String\('([^']+)'\)/.exec(script)[1], 'base64').toString('utf8');
  assert.match(xml, /<text>Claude is blocked<\/text>/);
  // The next check-in that carries the same notice shows nothing.
  assert.deepEqual(showStudioNotices(answer, { env: {}, platform: 'win32', spawn, seen }), { shown: 0, skipped: 2 });
});

test('opt-outs: UEFN_STUDIO_NOTIFY=0 keeps this PC quiet; UEFN_MODERATION_TOAST=0 keeps asset alerts quiet; off Windows nothing runs', () => {
  const { runs, spawn } = spawner();
  assert.equal(studioNotifyOff({ UEFN_STUDIO_NOTIFY: '0' }), true);
  assert.deepEqual(showStudioNotices(answer, { env: { UEFN_STUDIO_NOTIFY: '0' }, platform: 'win32', spawn }), { shown: 0, skipped: 2 });
  assert.deepEqual(showStudioNotices(answer, { env: { UEFN_MODERATION_TOAST: '0' }, platform: 'win32', spawn }), { shown: 1, skipped: 1 });
  assert.deepEqual(showStudioNotices(answer, { env: {}, platform: 'linux', spawn: () => { throw new Error('ran'); } }), { shown: 0, skipped: 2 });
  assert.deepEqual(showStudioNotices({ error: 'x' }, { env: {}, platform: 'win32', spawn }), { shown: 0, skipped: 0 });
  assert.equal(runs.length, 1);
});

test('a presence tick hands the check-in answer to the toast step, and a failing toast never stops presence', async () => {
  const handed = [];
  const hosted = { call: async () => answer };
  const result = await presenceTick({ env: {}, signedIn: async () => true, hosted, machineId: 'EROS', checkUefn: async () => false,
    superviseRelay: async () => ({}), notifyStudio: a => { handed.push(a); throw new Error('toast broke'); } });
  assert.equal(result.state, 'ok');
  assert.equal(handed[0], answer);
  const failed = [];
  await presenceTick({ env: {}, signedIn: async () => true, hosted: { call: async () => { throw new Error('offline'); } }, machineId: 'EROS',
    checkUefn: async () => false, superviseRelay: async () => ({}), notifyStudio: a => failed.push(a) });
  assert.deepEqual(failed, []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStudioNotifications } from '../src/studio-notify.js';
import { PlaytestHostedClient } from '../src/playtest-hosted.js';
import { presenceTick } from '../src/machine-presence.js';

const scope = { endpoint: 'https://fixture.invalid/mcp', credentialKey: 'alpha', machineId: 'EROS' };
const identity = { account_uid: 'acct_1', machine_id: scope.machineId };
const notice = (id, options) => ({
  notice_id: '9061ab1f-222c-4cd0-afc5-' + String(id).padStart(12, '0'),
  kind: 'report', title: 'Public report', body: 'Open the Portal', authority: 'none', ...options,
});
const row = (org_id, notice_cursor, ...notices) => ({ org_id, ok: true, notice_cursor, notices });
const answer = (...studios) => ({ checked_in: studios.length, notice_identity: identity, studios });
const ack = (org_id, cursor) => ({ org_id, cursor });

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-notice-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scripts = [];
  const diagnostics = [];
  const make = options => createStudioNotifications({
    dir, env: {}, platform: 'win32', run: async (command, args) => {
      assert.match(command, /WindowsPowerShell.*powershell\.exe$/);
      scripts.push(Buffer.from(args.at(-1), 'base64').toString('utf16le'));
    }, diagnostic: code => diagnostics.push(code), ...options,
  });
  return { make, dir, scripts, diagnostics };
}

test('a scoped inbox notice uses generic text, and ack and dedupe survive credential rotation and restart', async t => {
  const { make, scripts, dir } = fixture(t);
  const checkin = answer(row('org_1', 22, notice(1, { kind: 'message', title: 'Private title', body: 'Private message' })),
    { ...row('org_denied', 25, notice(2)), ok: false });
  const first = make();
  assert.deepEqual(first.prepare(scope), []);
  await first.accept(checkin, scope);
  assert.equal(scripts.length, 1);
  const xml = Buffer.from(/FromBase64String\('([^']+)'\)/.exec(scripts[0])[1], 'base64').toString('utf8');
  assert.match(xml, /New Studio message/);
  assert.match(xml, /Open your Studio inbox to read it\./);
  assert.doesNotMatch(xml, /Private/);
  assert.doesNotMatch(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'), /Private|acct_1|EROS|9061ab1f/);
  const rotated = { ...scope, credentialKey: 'beta' };
  const restarted = make();
  assert.deepEqual(restarted.prepare(rotated), []);
  await restarted.accept(checkin, scope);
  assert.deepEqual(restarted.prepare(rotated), []);
  await restarted.accept({ ...checkin, notice_identity: { ...identity, machine_id: 'OTHER' } }, rotated);
  assert.deepEqual(restarted.prepare(rotated), []);
  await restarted.accept(checkin, rotated);
  assert.deepEqual(restarted.prepare(rotated), [ack('org_1', 22)]);
  assert.equal(scripts.length, 1);
  const other = { ...rotated, credentialKey: 'gamma' };
  assert.deepEqual(restarted.prepare(other), []);
  await restarted.accept({ ...checkin, notice_identity: { ...identity, account_uid: 'acct_2' } }, other);
  assert.equal(scripts.length, 2);
  assert.notEqual(scripts[0], scripts[1]);
});

test('a failed or interrupted submission does not ack a partial batch, and retry uses a silent stable tag', async t => {
  const { make, scripts, diagnostics } = fixture(t);
  let attempts = 0;
  const first = make({ run: async (_, args) => {
    scripts.push(Buffer.from(args.at(-1), 'base64').toString('utf16le'));
    if (++attempts === 2) throw Error('private error');
  } });
  first.prepare(scope);
  const checkin = answer(row('org_1', 3, notice(1), notice(2)));
  await first.accept(checkin, scope);
  assert.deepEqual(first.prepare(scope), []);
  assert.deepEqual(diagnostics, ['notice_submission_failed']);
  const restarted = make();
  restarted.prepare(scope);
  await restarted.accept(checkin, scope);
  assert.deepEqual(restarted.prepare(scope), [ack('org_1', 3)]);
  assert.equal(scripts.length, 3);
  const tag = script => /Tag = '([^']+)'/.exec(script)[1];
  assert.equal(tag(scripts[1]), tag(scripts[2]));
  assert.match(scripts[2], /SuppressPopup = \$true/);
  assert.doesNotMatch(scripts[1], /SuppressPopup/);
});

test('bounded batches rotate between Studios and explicit opt-outs ack without submission', async t => {
  const { make, scripts } = fixture(t);
  const first = make();
  first.prepare(scope);
  const checkin = answer(row('a', 1, ...Array.from({ length: 5 }, (_, n) => notice(n))),
    row('b', 2, notice(10)), row('c', 3, notice(11, { authority: 'launch' })));
  await first.accept(checkin, scope);
  assert.equal(scripts.length, 5);
  assert.deepEqual(first.prepare(scope), [ack('a', 1)]);
  await first.accept(checkin, scope);
  assert.deepEqual(first.prepare(scope), [ack('a', 1), ack('b', 2)]);
  const quiet = make({ env: { UEFN_MODERATION_TOAST: '0' } });
  quiet.prepare(scope);
  await quiet.accept(answer(row('c', 4, notice(12, { kind: 'asset_alert' }))), scope);
  assert.deepEqual(quiet.prepare(scope), [ack('a', 1), ack('b', 2), ack('c', 4)]);
  assert.equal(scripts.length, 6);
  assert.equal(make({ platform: 'linux' }).prepare(scope), undefined);
});

function transport(handler) {
  return new PlaytestHostedClient({
    url: scope.endpoint, auth: async () => ({ ok: true, token: 'fixture-token' }),
    fetchImpl: async (url, opts) => {
      assert.equal(String(url), scope.endpoint);
      const rpc = JSON.parse(opts.body);
      if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (rpc.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} });
      assert.equal(rpc.params.name, 'studio_machine_checkin_all');
      return Response.json({ jsonrpc: '2.0', id: rpc.id, ...handler(rpc.params.arguments) });
    },
  });
}

test('normal presence uses one check-in, with legacy servers ignoring or strictly rejecting the optional field', async t => {
  const { make } = fixture(t);
  for (const strict of [false, true]) {
    const calls = [];
    const hosted = transport(args => {
      calls.push(args);
      if (strict && 'notice_acks' in args) return { error: { code: -32602, message: 'Unrecognized key: notice_acks' } };
      return { result: { structuredContent: { checked_in: 1, studios: [{ org_id: 'org_1', ok: true }] } } };
    });
    const deps = { env: {}, signedIn: async () => true, hosted, machineId: 'EROS', checkUefn: async () => false,
      superviseRelay: async () => ({}), notifications: make() };
    assert.equal((await presenceTick(deps)).state, 'ok');
    assert.equal((await presenceTick(deps)).state, 'ok');
    assert.deepEqual(calls.map(args => args.notice_acks), strict ? [[], undefined, undefined] : [[], []]);
  }
});

test('a current Gateway confirms identity through the authenticated heartbeat and receives the next ack', async t => {
  const { make, scripts } = fixture(t);
  const calls = [];
  const hosted = transport(args => {
    calls.push(args);
    const studios = calls.length === 1 ? [row('org_1', 44, notice(42))] : [];
    return { result: { structuredContent: answer(...studios) } };
  });
  const deps = { env: {}, signedIn: async () => true, hosted, machineId: 'EROS', checkUefn: async () => false,
    superviseRelay: async () => ({}), notifications: make() };
  await presenceTick(deps);
  await new Promise(resolve => setImmediate(resolve));
  await presenceTick(deps);
  assert.equal(scripts.length, 1);
  assert.deepEqual(calls.map(args => args.notice_acks), [[], [ack('org_1', 44)]]);
});

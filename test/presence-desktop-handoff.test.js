import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import {
  migrateDesktopPresenceAutostart, requestDesktopPresenceHandoff, serveDesktopPresenceHandoff,
} from '../src/presence-desktop-handoff.js';

function fixture(t) {
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'desktop-presence-')), UEFN_DESKTOP_APP_EXE: 'C:\\Desktop\\uefnmcp-desktop.exe' };
  const dir = join(env.LOCALAPPDATA, 'uefn-mcp');
  mkdirSync(dir);
  const lock = join(dir, 'presence.lock');
  writeFileSync(lock, '77');
  t.after(() => rmSync(env.LOCALAPPDATA, { recursive: true, force: true }));
  return {
    env, dir, lock,
    options: { env, platform: 'win32', pid: 77, node: 'C:\\Node\\node.exe', launcher: 'C:\\Legacy\\scripts\\presence.mjs' },
    client: { env, platform: 'win32', childPid: 88, appPid: 99, delay: () => wait(8) },
  };
}

test('the old resident proves the exact new peer, stays parked, and releases its own lock only after a fresh idle check', async t => {
  const f = fixture(t);
  const events = [];
  const dispose = serveDesktopPresenceHandoff(Object.assign(() => {
    events.push('release');
    rmSync(f.lock);
  }, {
    parkForUpdate: async () => { events.push('park'); return true; },
    recheckUpdateIdle: async () => { events.push('idle'); return true; },
    resumeAfterUpdate: () => events.push('resume'),
  }), { ...f.options, verify: async request => {
    events.push('verify');
    return request.oldPid === 77 && request.childPid === 88 && request.appPid === 99;
  }, exit: () => events.push('exit') });
  t.after(dispose);
  const prior = await requestDesktopPresenceHandoff(f.client);
  assert.equal(prior.launcher, f.options.launcher);
  assert.deepEqual(events, ['verify', 'park', 'idle', 'verify', 'idle', 'release', 'exit']);
});

test('incompatible, unauthenticated or newly busy residents keep their lock and registration', async t => {
  const f = fixture(t);
  const stopped = () => assert.fail('resident was stopped');
  assert.equal(await requestDesktopPresenceHandoff(f.client), null);
  assert.equal(await requestDesktopPresenceHandoff({ ...f.client, env: { ...f.env, UEFN_MACHINE_PRESENCE: '0' } }), null);
  let valid = false;
  let resumes = 0;
  const dispose = serveDesktopPresenceHandoff(Object.assign(stopped, {
    parkForUpdate: async () => true, recheckUpdateIdle: async () => false, resumeAfterUpdate: () => resumes++,
  }), { ...f.options, verify: async () => valid, exit: stopped });
  t.after(dispose);
  assert.equal(await requestDesktopPresenceHandoff(f.client), null);
  assert.equal(resumes, 0);
  valid = true;
  assert.equal(await requestDesktopPresenceHandoff(f.client), null);
  assert.equal(resumes, 1);
  assert.equal(readFileSync(f.lock, 'utf8'), '77');
});

test('registration migration is an exact existing-value compare-and-swap and honors explicit opt-out', async t => {
  const f = fixture(t);
  let program;
  const invoke = async (_file, args) => {
    program = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    return { stdout: 'migrated\r\n' };
  };
  const descriptor = { node: f.options.node, launcher: f.options.launcher, app: f.env.UEFN_DESKTOP_APP_EXE,
    id: '00000000-0000-4000-8000-000000000001', token: '00000000-0000-4000-8000-000000000002', pid: 77, childPid: 88 };
  const options = { ...f.client, invoke, pid: 88 };
  assert.equal(await migrateDesktopPresenceAutostart(descriptor, options), false);
  writeFileSync(f.lock, '88');
  const receiptPath = join(f.dir, 'desktop-presence-released.json');
  assert.equal(await migrateDesktopPresenceAutostart(descriptor, options), false);
  writeFileSync(receiptPath, JSON.stringify({ id: descriptor.id, token: descriptor.token, oldPid: 77, childPid: 88 }));
  assert.equal(await migrateDesktopPresenceAutostart(descriptor, options), true);
  assert.match(program, /AutostartOff[^;]*-ne 1/);
  assert.match(program, /GetValue\(\$name, \$null, \[Microsoft\.Win32\.RegistryValueOptions\]::DoNotExpandEnvironmentNames\) -ceq \$before/);
  assert.match(program, /Get-Content -Raw -LiteralPath \$lock/);
  assert.doesNotMatch(program, /CreateSubKey|DeleteValue/);
  assert.equal(await migrateDesktopPresenceAutostart(null, { ...f.client, invoke }), false);
});

test('a replaced request during the final asynchronous peer proof cannot release the resident', async t => {
  const f = fixture(t);
  let verifies = 0;
  let resumed = false;
  const stop = Object.assign(() => assert.fail('stale peer released resident'), {
    parkForUpdate: async () => true, recheckUpdateIdle: async () => true,
    resumeAfterUpdate: () => { resumed = true; },
  });
  const dispose = serveDesktopPresenceHandoff(stop, { ...f.options, verify: async () => {
    if (++verifies === 2) {
      await wait(20);
      rmSync(join(f.dir, 'desktop-presence-request.json'), { force: true });
    }
    return true;
  }, exit: stop });
  t.after(dispose);
  assert.equal(await requestDesktopPresenceHandoff(f.client), null);
  assert.equal(resumed, true);
  assert.equal(readFileSync(f.lock, 'utf8'), '77');
});

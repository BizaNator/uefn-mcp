import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clientFiles, verifyNode, NODE_EXE_SHA256 } from '../desktop/scripts/stage-client.mjs';

test('the desktop app ships the client without tests, CI or the app project itself', () => {
  assert.deepEqual(
    clientFiles(['index.js', 'src/a.js', 'scripts/presence.mjs', 'test/a.test.js', '.github/workflows/ci.yml',
      'desktop/ui/app.js', 'client/relay-v2/x.py', 'client/setup.ps1', '']),
    ['index.js', 'src/a.js', 'scripts/presence.mjs', 'client/setup.ps1']);
});

test('the bundled Node runtime is refused unless it matches the pinned hash', () => {
  assert.throws(() => verifyNode(Buffer.from('not node'), 'x64'), /mismatch/);
  assert.throws(() => verifyNode(Buffer.from('x'), 'mips'), /No pinned/);
  for (const hash of Object.values(NODE_EXE_SHA256)) assert.match(hash, /^[0-9a-f]{64}$/);
});

test('app, installer and Rust package versions agree, and the app never asks a page for an address', () => {
  const read = path => readFileSync(new URL('../desktop/' + path, import.meta.url), 'utf8');
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(config.version, JSON.parse(read('package.json')).version);
  assert.match(read('src-tauri/Cargo.toml'), new RegExp(`^version = "${config.version}"$`, 'm'));
  assert.deepEqual(config.plugins.updater.endpoints, ['https://uefnmcp.com/download/desktop/latest.json']);
  const capability = JSON.parse(read('src-tauri/capabilities/default.json'));
  assert.deepEqual(capability.windows, ['settings']); // the chat window loads the Portal and gets no commands
});

test('the updater feed points at uefnmcp.com and refuses an unsigned installer', async () => {
  const { latestJson } = await import('../desktop/scripts/make-latest.mjs');
  const feed = latestJson({ version: '0.1.0', installer: 'UEFNMCP_0.1.0_x64-setup.exe', signature: 'sig\n', now: new Date(0) });
  assert.deepEqual(feed, { version: '0.1.0', pub_date: '1970-01-01T00:00:00.000Z',
    platforms: { 'windows-x86_64': { signature: 'sig', url: 'https://uefnmcp.com/download/desktop/UEFNMCP_0.1.0_x64-setup.exe' } } });
  assert.throws(() => latestJson({ version: '0.1.0', installer: 'UEFNMCP_0.1.0_x64-setup.exe', signature: ' ' }), /not signed/);
  assert.throws(() => latestJson({ version: '0.1', installer: 'a-setup.exe', signature: 's' }), /x\.y\.z/);
  assert.throws(() => latestJson({ version: '0.1.0', installer: '../evil.exe', signature: 's' }), /installer name/);
});

test('the desktop control pipe refuses incompatible or busy presence before any stop', async () => {
  const { handleControl } = await import('../desktop/scripts/presence-child.mjs');
  let stops = 0;
  let idle = false;
  let parked = false;
  const stop = Object.assign(() => { stops++; }, {
    parkForUpdate: async () => { parked = idle; return parked; },
    recheckUpdateIdle: async () => parked && idle,
    resumeAfterUpdate: () => { parked = false; },
  });
  assert.equal(await handleControl(() => assert.fail('legacy child must stay running'), 'stop'), false);
  assert.equal(await handleControl(stop, 'park'), false);
  assert.equal(await handleControl(stop, 'stop'), false);
  idle = true;
  assert.equal(await handleControl(stop, 'park'), true);
  idle = false;
  assert.equal(await handleControl(stop, 'stop'), false);
  assert.equal(await handleControl(stop, 'resume'), true);
  assert.equal(parked, false);
  idle = true;
  assert.equal(await handleControl(stop, 'park'), true);
  assert.equal(await handleControl(stop, 'stop'), true);
  assert.equal(stops, 1);
});

test('the hands-off update saves and closes UEFN, never drops unsaved work, and reopens once', async () => {
  const { mkdtempSync, readFileSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const child = await import('../desktop/scripts/presence-child.mjs');
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'desk-update-')) };
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  const calls = [];
  const pressed = [];
  const { uefnRunning } = await import('../src/machine-presence.js');
  assert.equal(typeof uefnRunning, 'function');
  const deps = { env, promptPollMs: 5, getEditorDialogs: async () => ({ dialogs: [] }), pressEnter: async hwnd => { pressed.push(hwnd); return true; }, uefnRunning: async () => true, openProjectFile: async () => 'C:\\Islands\\Demo\\Demo.uefnproject',
    runEditorPython: async () => { calls.push('save'); return { result: { remaining: 0 } }; },
    launchEditor: async opts => { calls.push(opts.action); return { ok: true }; } };

  assert.equal(await child.handleUpdateControl('notice', '60', deps), true);
  const { pendingRestartNotice } = await import('../src/client-status.js');
  const notice = pendingRestartNotice({ env });
  assert.equal(notice.pendingRestart.kind, 'desktop_update');
  assert.ok(notice.pendingRestart.seconds_left > 50);
  assert.deepEqual(pendingRestartNotice({ env, now: Date.now() + 10 * 60_000 }), {});

  await child.saveAndClose(deps);
  assert.deepEqual(calls, ['save', 'close']);
  assert.equal(read(child.closeFile(env)).state, 'closed');
  assert.equal(await child.reopenAfterUpdate(deps), true);
  assert.equal(calls.at(-1), 'launch');
  assert.equal(existsSync(child.reopenFile(env)), false);
  assert.equal(await child.reopenAfterUpdate(deps), false);

  // A frozen UEFN: the save cannot run and the normal close fails, so it is closed by force and reopened later.
  const forcedCalls = [];
  await child.saveAndClose({ ...deps, runEditorPython: async () => { throw new Error('no relay'); },
    launchEditor: async opts => { forcedCalls.push(opts.force === true ? 'force' : opts.action); return { ok: opts.force === true }; } });
  assert.deepEqual(forcedCalls, ['close', 'force']);
  assert.equal(read(child.closeFile(env)).state, 'closed');
  assert.equal(existsSync(child.reopenFile(env)), true);
  await child.saveAndClose({ ...deps, launchEditor: async () => ({ ok: false }) });
  assert.equal(read(child.closeFile(env)).state, 'failed');

  // UEFN shows its unsaved-work prompt during the close: it is answered with Save.
  await child.saveAndClose({ ...deps, getEditorDialogs: async () => ({ dialogs: [{ id: 'save-content', title: 'Save Content', hwnd: 4242 }] }),
    launchEditor: async () => { await new Promise(done => setTimeout(done, 40)); return { ok: true }; } });
  assert.ok(pressed.length >= 1 && pressed.every(hwnd => hwnd === 4242));
  assert.equal(read(child.closeFile(env)).state, 'closed');

  // The app gave up on an attempt while UEFN was still closing: it is opened again, and the report names the attempt.
  calls.length = 0;
  await child.handleUpdateControl('abandon', '77', deps);
  await child.saveAndClose(deps, 77);
  assert.deepEqual(calls, ['save', 'close', 'launch']);
  assert.equal(read(child.closeFile(env)).attempt, 77);
  assert.equal(existsSync(child.reopenFile(env)), false);

  await child.handleUpdateControl('clear', '0', deps);
  assert.deepEqual(pendingRestartNotice({ env }), {});
});

test('a build is published installer first, then to its channel and every earlier one', async () => {
  const { publish, channelOf, feedsFor, feedUrl } = await import('../desktop/scripts/publish.mjs');
  const { latestJson } = await import('../desktop/scripts/make-latest.mjs');
  assert.equal(channelOf('0.2.0'), 'release');
  assert.equal(channelOf('0.2.0-beta.3'), 'beta');
  assert.equal(channelOf('0.2.0-alpha.41'), 'alpha');
  assert.throws(() => channelOf('0.2.0-rc.1'));
  assert.deepEqual(feedsFor('release'), ['release', 'beta', 'alpha']);
  assert.deepEqual(feedsFor('alpha'), ['alpha']);
  assert.equal(feedUrl('release'), 'https://uefnmcp.com/download/desktop/latest.json');
  assert.equal(feedUrl('alpha'), 'https://uefnmcp.com/download/desktop/alpha/latest.json');

  const installer = 'UEFNMCP_0.2.0-beta.3_x64-setup.exe';
  const feed = JSON.stringify(latestJson({ version: '0.2.0-beta.3', installer, signature: 'sig' }));
  const sent = [];
  const io = { read: path => (path.endsWith('latest.json') ? feed : Buffer.from('exe')), size: () => 3,
    send: async (url, init) => { sent.push([init.method, url, init.headers.Authorization]); return new Response('{}'); } };
  const done = await publish({ dir: 'out', channel: 'beta', key: 'k', ...io });
  assert.deepEqual(done.feeds, ['beta', 'alpha']);
  assert.deepEqual(sent.map(([, url]) => url), ['https://uefnmcp.com/download/desktop/' + encodeURIComponent(installer),
    'https://uefnmcp.com/download/desktop/beta/latest.json', 'https://uefnmcp.com/download/desktop/alpha/latest.json']);
  assert.ok(sent.every(([method, , auth]) => method === 'PUT' && auth === 'Bearer k'));
  await assert.rejects(publish({ dir: 'out', channel: 'release', key: 'k', ...io }), /not a release build/);
  await assert.rejects(publish({ dir: 'out', channel: 'beta', key: '', ...io }), /PUBLISH_KEY/);
  await assert.rejects(publish({ dir: 'out', channel: 'beta', key: 'k', ...io, send: async () => new Response('no', { status: 401 }) }), /installer: 401/);
});

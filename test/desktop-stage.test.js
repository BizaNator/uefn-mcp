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
  assert.equal(config.plugins.updater.requireSignedVersion, true);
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
  assert.throws(() => latestJson({ version: '0.1', installer: 'a-setup.exe', signature: 's' }), /invalid desktop release/);
  assert.throws(() => latestJson({ version: '0.1.0', installer: '../evil.exe', signature: 's' }), /installer name/);
  const preview = latestJson({ version: '0.1.1-beta.1', installer: 'UEFNMCP_0.1.1-beta.1_x64-setup.exe', signature: 's' });
  assert.equal(preview.platforms['windows-x86_64'].url, 'https://uefnmcp.com/download/desktop/beta/UEFNMCP_0.1.1-beta.1_x64-setup.exe');
  assert.throws(() => latestJson({ version: '0.1.1-rc.1', installer: 'a-setup.exe', signature: 's' }), /invalid desktop release/);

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

test('desktop update binds notice, verified close and reopening to one attempt and version', async t => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const child = await import('../desktop/scripts/presence-child.mjs');
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'desk-update-')) };
  t.after(() => rmSync(env.LOCALAPPDATA, { recursive: true, force: true }));
  const calls = [];
  let now = Date.now();
  let elapsed = 0;
  let park = false;
  let verified = false;
  let hold = false;
  const fileTime = "134168400000000000";
  const projectPath = 'C:/Islands/Demo/Demo.uefnproject';
  const a = '00000000-0000-4000-8000-000000000001';
  const b = '00000000-0000-4000-8000-000000000002';
  const control = child.createUpdateControl({ parkForDesktopMaintenance: () => park }, {
    env, now: () => now, monotonic: () => elapsed, uefnRunning: async () => true,
    openProjectFile: async () => projectPath,
    readRuntime: async () => ({ id: 'exact-editor', pid: 77, fileTime }),
    holdRuntime: async (id, operation) => {
      assert.equal(id, 'exact-editor');
      hold = true;
      try { return await operation(); } finally { hold = false; }
    },
    launchEditor: async options => {
      if (options.action === 'close') assert.equal(hold, true);
      calls.push(options);
      return { ok: verified, closed: verified };
    },
  });
  const report = () => JSON.parse(readFileSync(child.closeFile(env), 'utf8'));
  const { pendingRestartNotice } = await import('../src/client-status.js');
  assert.equal(await control('notice', a, '60'), true);
  assert.equal(pendingRestartNotice({ env, now }).pendingRestart.seconds_left, 60);
  now += 60_000;
  assert.equal(await control('close', a), false, 'wall-clock movement cannot skip the minute');
  assert.equal(await control('clear', a), true);
  now += 60_000;
  assert.equal(await control('close', a), false);

  assert.equal(await control('notice', b, '60'), true);
  now += 60_000;
  elapsed += 60_000;
  assert.equal(await control('close', b), false);
  assert.deepEqual(calls, []);
  park = true;
  assert.equal(await control('close', b), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(report().state, 'failed');
  assert.equal(await control('commit', b, '1.2.3'), false);

  assert.equal(await control('notice', a, '60'), true);
  now += 60_000;
  elapsed += 60_000;
  verified = true;
  assert.equal(await control('close', a), true);
  assert.equal(await control('close', a), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(report().id, a);
  assert.equal(report().state, 'closed');
  assert.deepEqual(calls.at(-1), { projectPath, action: 'close', saveBeforeClose: true, allowSavedHungClose: true, expectedEditorPid: 77, expectedStartFileTime: fileTime, useScheduledTask: false });
  assert.equal(await control('commit', b, '1.2.3'), false);
  assert.equal(await control('reopen', 'read', '1.2.3'), false);
  assert.equal(await control('commit', a, '1.2.3'), true);
  assert.equal(await control('reopen', 'read', '1.2.2'), false);
  assert.equal(await control('reopen', 'read', '1.2.3'), true);
  assert.equal(await control('reopen', 'read', '1.2.3'), false);
  assert.deepEqual(calls.at(-1), { projectPath, action: 'launch', useScheduledTask: false });
});

test('desktop signing runs only on protected release tags and preserves the Node latest release', async () => {
  const { readFile } = await import('node:fs/promises');
  const workflow = await readFile(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8');
  const [unsigned, signed] = workflow.split('  signed-release:');
  assert.doesNotMatch(unsigned, /TAURI_SIGNING_PRIVATE_KEY/);
  assert.match(signed, /github.ref_protected/);
  assert.match(signed, /merge-base --is-ancestor/);
  assert.match(signed, /gh release create .*--latest=false/);
});

test('a build publishes its exact installer first and then only its own channel feed', async () => {
  const { publish, channelOf, feedUrl } = await import('../desktop/scripts/publish.mjs');
  const { latestJson } = await import('../desktop/scripts/make-latest.mjs');
  assert.equal(channelOf('0.2.0'), 'release');
  assert.equal(channelOf('0.2.0-beta.3'), 'beta');
  assert.equal(channelOf('0.2.0-alpha.41'), 'alpha');
  assert.throws(() => channelOf('0.2.0-rc.1'));
  assert.equal(feedUrl('release'), 'https://uefnmcp.com/download/desktop/latest.json');
  assert.equal(feedUrl('alpha'), 'https://uefnmcp.com/download/desktop/alpha/latest.json');

  const installer = 'UEFNMCP_0.2.0-beta.3_x64-setup.exe';
  const feed = JSON.stringify(latestJson({ version: '0.2.0-beta.3', installer, signature: 'sig' }));
  const sent = [];
  const io = { read: path => (path.endsWith('latest.json') ? feed : Buffer.from('exe')), size: () => 3,
    send: async (url, init) => { sent.push([init.method, url, init.headers.Authorization]); return new Response('{}'); } };
  const done = await publish({ dir: 'out', channel: 'beta', key: 'k', ...io });
  assert.equal(done.channel, 'beta');
  assert.deepEqual(sent.map(([, url]) => url), ['https://uefnmcp.com/download/desktop/beta/' + installer,
    'https://uefnmcp.com/download/desktop/beta/latest.json']);
  assert.ok(sent.every(([method, , auth]) => method === 'PUT' && auth === 'Bearer k'));
  await assert.rejects(publish({ dir: 'out', channel: 'release', key: 'k', ...io }), /not a release build/);
  await assert.rejects(publish({ dir: 'out', channel: 'beta', key: '', ...io }), /PUBLISH_KEY/);
  let traversed = false;
  await assert.rejects(publish({ dir: 'out', channel: 'beta', key: 'k', ...io, read: () => feed.replace(installer, '../private-file'),
    send: async () => { traversed = true; return new Response('{}'); } }), /exact signed installer/);
  assert.equal(traversed, false);
  await assert.rejects(publish({ dir: 'out', channel: 'beta', key: 'k', ...io, send: async () => new Response('no', { status: 401 }) }), /installer: 401/);
});

test('an update never waits on a frozen editor: after the failed save and close, the same process is closed by force', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const child = await import('../desktop/scripts/presence-child.mjs');
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'desk-frozen-')) };
  const calls = [];
  const runtime = { id: 'r1', pid: 77, fileTime: '134000000000000000' };
  const deps = { env, id: 'attempt', uefnRunning: async () => true, openProjectFile: async () => 'C:\\Islands\\Demo\\Demo.uefnproject',
    readRuntime: async () => runtime, holdRuntime: async (_id, work) => work(), editorResponding: async () => false,
    launchEditor: async opts => { calls.push(opts.force ? 'force' : 'save-close'); assert.equal(opts.expectedEditorPid, 77); return { ok: opts.force === true, closed: opts.force === true }; } };
  assert.equal(await child.saveAndClose(deps), true);
  assert.deepEqual(calls, ['save-close', 'force']);
  assert.equal(JSON.parse(readFileSync(child.closeFile(env), 'utf8')).state, 'closed');

  // Another editor took its place meanwhile: nothing is forced.
  calls.length = 0;
  let reads = 0;
  await child.saveAndClose({ ...deps, readRuntime: async () => (++reads > 2 ? { ...runtime, id: 'r2' } : runtime),
    launchEditor: async opts => { calls.push(opts.force ? 'force' : 'save-close'); return { ok: false }; } });
  assert.deepEqual(calls, ['save-close']);
  assert.equal(JSON.parse(readFileSync(child.closeFile(env), 'utf8')).state, 'failed');
});

test('a responsive editor whose save failed gets one retry, then the same process is closed by force', async () => {
  const { mkdtempSync, readFileSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const child = await import('../desktop/scripts/presence-child.mjs');
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'desk-retry-')) };
  const calls = [];
  const runtime = { id: 'r1', pid: 77, fileTime: '134000000000000000' };
  const deps = { env, id: 'a1', uefnRunning: async () => true, openProjectFile: async () => 'C:\\Islands\\Demo\\Demo.uefnproject',
    readRuntime: async () => runtime, holdRuntime: async (_id, work) => work(), editorResponding: async () => true,
    launchEditor: async opts => { calls.push(opts.force ? 'force' : 'save-close'); return { ok: opts.force === true, closed: opts.force === true }; } };
  await child.saveAndClose(deps);
  assert.deepEqual(calls, ['save-close']);
  assert.equal(JSON.parse(readFileSync(child.closeFile(env), 'utf8')).state, 'failed');
  await child.saveAndClose({ ...deps, id: 'a2' });
  assert.deepEqual(calls, ['save-close', 'save-close', 'force']);
  assert.equal(JSON.parse(readFileSync(child.closeFile(env), 'utf8')).state, 'closed');
  assert.equal(existsSync(child.retryFile(env)), false);
});

test('the app takes over from the PowerShell install: only that older client is stopped, and the sign-in entry follows', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const child = await import('../desktop/scripts/presence-child.mjs');
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'desk-take-')), UEFN_DESKTOP_APP_EXE: 'C:\\Apps\\UEFNMCP\\uefnmcp-desktop.exe' };
  mkdirSync(join(env.LOCALAPPDATA, 'uefn-mcp'));
  writeFileSync(join(env.LOCALAPPDATA, 'uefn-mcp', 'presence.lock'), '4242');
  const make = commandLine => {
    const calls = []; let alive = true;
    const run = (file, args, _options, done) => {
      calls.push([file, args.join(' ')]);
      if (file === 'taskkill.exe') alive = false;
      done(null, /Win32_Process/.test(args.join(' ')) ? commandLine : '');
    };
    return { calls, deps: { env, run, platform: 'win32', isAlive: () => alive } };
  };
  const older = make('"C:\\Program Files\\nodejs\\node.exe"  "C:\\Users\\A\\AppData\\Local\\uefn-mcp\\scripts\\presence.mjs"');
  assert.equal(await child.takeOverInstalledClient(older.deps), 'taken');
  assert.match(older.calls[0][1], /UEFN-MCP-Presence.*--hidden/);
  assert.deepEqual(older.calls.at(-1), ['taskkill.exe', '/PID 4242 /T /F']);

  const stranger = make('"C:\\Program Files\\nodejs\\node.exe" C:\\other\\server.js');
  assert.equal(await child.takeOverInstalledClient(stranger.deps), 'other');
  assert.equal(stranger.calls.some(call => call[0] === 'taskkill.exe'), false);
  assert.equal(await child.takeOverInstalledClient({ ...older.deps, platform: 'linux' }), 'none');
});

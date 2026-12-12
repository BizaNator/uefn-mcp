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
  assert.deepEqual(capability.windows, ['settings', 'live']); // both are the app's own bundled pages; the chat and ship windows load the Portal and get no commands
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
  const lifetime = [];
  let idle = false;
  let parked = false;
  const stop = Object.assign(() => { stops++; lifetime.push('release'); }, {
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
  assert.equal(await handleControl(stop, 'stop', () => lifetime.push('cancel')), true);
  assert.equal(stops, 1);
  assert.deepEqual(lifetime, ['cancel', 'release']);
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
  let invalidate = false;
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
      try {
        if (invalidate) assert.equal(await control('invalidate', 'read'), true);
        return await operation();
      } finally { hold = false; }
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
  assert.equal(await control('close', a, '1.2.3'), false, 'wall-clock movement cannot skip the minute');
  assert.equal(await control('clear', a), true);
  now += 60_000;
  assert.equal(await control('close', a, '1.2.3'), false);

  assert.equal(await control('notice', b, '60'), true);
  now += 60_000;
  elapsed += 60_000;
  assert.equal(await control('close', b, '1.2.3'), false);
  assert.deepEqual(calls, []);
  park = true;
  assert.equal(await control('close', b, '1.2.3'), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(report().state, 'failed');
  assert.equal(await control('commit', b, '1.2.3'), false);

  invalidate = true;
  assert.equal(await control('notice', b, '60'), true);
  elapsed += 60_000;
  assert.equal(await control('close', b, '1.2.3'), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(report().reason, 'admission_invalidated');
  assert.equal(report().note, 'The exact UEFN project could not be saved and closed safely.');
  assert.equal(calls.length, 1);

  invalidate = false;
  assert.equal(await control('notice', a, '60'), true);
  now += 60_000;
  elapsed += 60_000;
  verified = true;
  assert.equal(await control('close', a, '1.2.3'), true);
  assert.equal(await control('close', a, '1.2.3'), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(report().id, a);
  assert.equal(report().state, 'closed');
  assert.equal(report().note, '');
  assert.equal(report().reason, undefined);
  assert.deepEqual(calls.at(-1), { projectPath, action: 'close', saveBeforeClose: true, allowSavedHungClose: true, expectedEditorPid: 77, expectedStartFileTime: fileTime, useScheduledTask: false,
    desktopUpdateRecovery: true, secondDesktopSaveFailure: false, desktopUpdateAttempt: a, desktopUpdateVersion: '1.2.3' });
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
  assert.match(signed, /github-release\.mjs attach/);
  const release = await readFile(new URL('../desktop/scripts/github-release.mjs', import.meta.url), 'utf8');
  assert.match(release, /git\/ref\/tags/);
  assert.match(release, /make_latest=false/);
  assert.match(release, /'--latest=false'/);
});

test('protected release rebuilds only fresh bytes and archives verified GitHub recovery', async () => {
  const { readFile } = await import('node:fs/promises');
  const workflow = await readFile(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8');
  const steps = workflow.split('  signed-release:')[1].split(/^ {6}- /m);
  const step = prefix => {
    const found = steps.find(text => text.startsWith(prefix));
    assert.ok(found, prefix);
    return found;
  };
  const condition = prefix => step(prefix).match(/^ {8}if: (.+)$/m)?.[1];
  const rebuilds = [
    'run: node desktop/scripts/stage-client.mjs', 'name: Bundled client smoke', 'run: npm ci',
    'run: cargo test --locked', 'name: Build and sign the Tauri update artifact',
    'name: Seal provenance and checksums',
  ];
  const gate = "steps.retry.outputs.bundle == '0' && steps.recovery.outputs.restored == '0'";
  for (const prefix of rebuilds) assert.equal(condition(prefix), gate, prefix);
  for (const prefix of ['name: Verify the actual installer', 'name: Check immutable release provenance',
    'name: Attach or verify the immutable GitHub release']) {
    assert.equal(condition(prefix), undefined, prefix);
  }

  const download = condition('uses: actions/download-artifact@v4');
  const recover = condition('name: Recover the exact bundle');
  const upload = condition('uses: actions/upload-artifact@v4');
  assert.equal(download, "steps.retry.outputs.bundle == '1'");
  assert.equal(recover, "steps.retry.outputs.bundle == '0'");
  assert.equal(upload, "steps.retry.outputs.bundle == '0'");

  for (const [scenario, bundle, restored, expected] of [
    ['fresh build', '0', '0', [false, true, true, true]],
    ['same-run artifact', '1', undefined, [true, false, false, false]],
    ['GitHub release recovery', '0', '1', [false, true, false, true]],
  ]) {
    const values = { 'steps.retry.outputs.bundle': bundle, 'steps.recovery.outputs.restored': restored };
    const runs = expression => expression.split(' && ').every(clause => {
      const [, key, value] = /^([\w.]+) == '([01])'$/.exec(clause);
      // Exercise the observed coercion when a skipped step has no output.
      return Number(values[key] ?? '') === Number(value);
    });
    assert.deepEqual([download, recover, condition(rebuilds[0]), upload].map(runs), expected, scenario);
  }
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
  const io = { read: path => (path.endsWith('latest.json') ? feed : Buffer.from('exe')),
    send: async (url, init) => {
      sent.push([init.method, url, init.headers || {}]);
      if (sent.length === 1) return new Response(null, { status: 404 });
      if (init.method === 'GET') return new Response(url.endsWith('latest.json') ? feed : 'exe');
      return new Response('{}');
    } };
  const done = await publish({ dir: 'out', channel: 'beta', key: 'k', ...io });
  assert.equal(done.channel, 'beta');
  assert.deepEqual(sent.map(([method, url]) => [method, url]), [
    ['GET', 'https://uefnmcp.com/download/desktop/beta/' + installer],
    ['PUT', 'https://uefnmcp.com/download/desktop/beta/' + installer],
    ['GET', 'https://uefnmcp.com/download/desktop/beta/' + installer],
    ['PUT', 'https://uefnmcp.com/download/desktop/beta/latest.json'],
    ['GET', 'https://uefnmcp.com/download/desktop/beta/latest.json'],
  ]);
  assert.equal(sent[1][2]['Content-Length'], '3');
  assert.equal(sent[1][2]['X-Desktop-Signature'], 'sig');
  assert.match(sent[1][2]['X-Desktop-SHA256'], /^[0-9a-f]{64}$/);
  assert.equal(sent[2][2].Authorization, undefined);
  assert.equal(sent[3][2]['X-Desktop-Readback-SHA256'], done.sha256);
  assert.equal(sent[1][2].Authorization, 'Bearer k');
  assert.equal(sent[3][2].Authorization, 'Bearer k');
  const invalidReadback = [];
  await assert.rejects(publish({ dir: 'out', channel: 'beta', key: 'k', ...io,
    send: async (_url, init) => { invalidReadback.push(init.method); return new Response(init.method === 'GET' ? 'bad' : '{}'); },
  }), /installer readback digest differs/);
  assert.deepEqual(invalidReadback, ['GET']);
  await assert.rejects(publish({ dir: 'out', channel: 'release', key: 'k', ...io }), /not a release build/);
  await assert.rejects(publish({ dir: 'out', channel: 'beta', key: '', ...io }), /PUBLISH_KEY/);
  let traversed = false;
  await assert.rejects(publish({ dir: 'out', channel: 'beta', key: 'k', ...io, read: () => feed.replace(installer, '../private-file'),
    send: async () => { traversed = true; return new Response('{}'); } }), /exact signed installer/);
  assert.equal(traversed, false);
  await assert.rejects(publish({ dir: 'out', channel: 'beta', key: 'k', ...io, send: async () => new Response('no', { status: 401 }) }), /installer readback: 401/);
});

test('an unverified save or replacement editor never triggers a force-close retry', async t => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const child = await import('../desktop/scripts/presence-child.mjs');
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'desk-frozen-')) };
  t.after(() => rmSync(env.LOCALAPPDATA, { recursive: true, force: true }));
  const calls = [];
  let status = 'outcome_unknown_do_not_retry';
  const runtime = { id: 'r1', pid: 77, fileTime: '134000000000000000' };
  const deps = { env, id: 'attempt', uefnRunning: async () => true, openProjectFile: async () => 'C:/Islands/Demo/Demo.uefnproject',
    readRuntime: async () => runtime, holdRuntime: async (_id, work) => work(),
    launchEditor: async opts => {
      calls.push(opts.force ? 'force' : 'save-close');
      assert.equal(opts.expectedEditorPid, 77);
      return { ok: false, closed: false, status, uncertain: false };
    } };
  const report = () => JSON.parse(readFileSync(child.closeFile(env), 'utf8'));
  const ownerNote = 'The exact UEFN project could not be saved and closed safely.';
  await child.saveAndClose(deps);
  assert.deepEqual(calls, ['save-close']);
  assert.equal(report().state, 'failed');
  assert.equal(report().note, ownerNote);
  assert.equal(report().reason, 'outcome_unknown_do_not_retry');

  status = 'private_account_marker';
  await child.saveAndClose(deps);
  assert.equal(report().note, ownerNote);
  assert.equal(report().reason, 'refused');

  calls.length = 0;
  let reads = 0;
  await child.saveAndClose({ ...deps, readRuntime: async () => (++reads > 1 ? { ...runtime, id: 'r2' } : runtime) });
  assert.deepEqual(calls, []);
  assert.equal(report().state, 'failed');
  assert.equal(report().note, ownerNote);
  assert.equal(report().reason, 'runtime_changed');

  reads = 0;
  await child.saveAndClose({ ...deps, readRuntime: async () => (++reads > 1 ? null : runtime) });
  assert.deepEqual(calls, []);
  assert.equal(report().note, ownerNote);
  assert.equal(report().reason, 'runtime_unverified');
});

test('only a confirmed responsive save rejection at least 15 minutes earlier arms another attempt', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const child = await import('../desktop/scripts/presence-child.mjs');
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'desktop-save-retry-')) };
  t.after(() => rmSync(env.LOCALAPPDATA, { recursive: true, force: true }));
  let elapsed = 0;
  let seen;
  let status = 'save_failed_responsive';
  const calls = [];
  const control = child.createUpdateControl({ parkForDesktopMaintenance: () => true }, {
    env, monotonic: () => elapsed, uefnRunning: async () => true,
    openProjectFile: async () => 'C:/Islands/Demo/Demo.uefnproject',
    readRuntime: async () => ({ id: 'same-editor', pid: 77, fileTime: '134000000000000000' }),
    holdRuntime: async (_id, operation) => operation(),
    launchEditor: async opts => {
      calls.push(opts.secondDesktopSaveFailure);
      seen = opts;
      return { ok: false, uncertain: false, status };
    },
  });
  const attempt = async (suffix, version = '1.2.3') => {
    const id = '00000000-0000-4000-8000-' + String(suffix).padStart(12, '0');
    assert.equal(await control('notice', id, '60'), true);
    elapsed += 60_000;
    assert.equal(await control('close', id, version), true);
    await new Promise(resolve => setImmediate(resolve));
  };
  await attempt(1);
  assert.equal(seen.desktopUpdateVersion, '1.2.3');
  const confirmed = JSON.parse(readFileSync(child.closeFile(env), 'utf8'));
  assert.equal(confirmed.state, 'failed');
  assert.equal(confirmed.reason, 'save_failed_responsive');
  assert.equal(confirmed.note, 'UEFN rejected the save. A second confirmed failure may close it and lose unsaved changes.');
  await attempt(2); // only one minute elapsed, even when "Install now" initiated it.
  assert.deepEqual(calls, [false]);
  assert.equal(JSON.parse(readFileSync(child.closeFile(env), 'utf8')).reason, 'save_retry_wait');
  elapsed += 13 * 60_000;
  status = 'refused';
  await attempt(3);
  assert.deepEqual(calls, [false, true]);
  await attempt(4); // a generic lifecycle failure does not arm the next attempt.
  assert.deepEqual(calls, [false, true, false]);
  status = 'save_failed_responsive';
  await attempt(5);
  elapsed += 14 * 60_000;
  await attempt(6, '1.2.4');
  assert.equal(calls.at(-1), false);
  assert.equal(await control('invalidate', 'read'), true);
  elapsed += 14 * 60_000;
  await attempt(7, '1.2.4');
  assert.equal(calls.at(-1), false);
});

test('Desktop startup requests cooperative handoff before it can migrate a legacy registration', () => {
  const startup = readFileSync(new URL('../desktop/scripts/presence-child.mjs', import.meta.url), 'utf8').split('async function run()')[1];
  assert.match(startup, /await requestDesktopPresenceHandoff\(\)[\s\S]*await startMachinePresence[\s\S]*if \(!stop\) return;[\s\S]*retrySignInEntry\(\{ adopt: options => previous\s*\? migrateDesktopPresenceAutostart\(previous, options\)\s*: adoptSignInEntry\(options\)/);
  assert.doesNotMatch(startup, /taskkill|Stop-Process/);
  assert.ok(clientFiles(['client/desktop-presence-peer.ps1']).includes('client/desktop-presence-peer.ps1'));
});

test('legacy fallback delegates a bounded holder PID only and defers a cooperative resident', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { takeOverInstalledClient } = await import('../desktop/scripts/presence-child.mjs');
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'desk-legacy-')) };
  t.after(() => rmSync(env.LOCALAPPDATA, { recursive: true, force: true }));
  const dir = join(env.LOCALAPPDATA, 'uefn-mcp');
  mkdirSync(dir);
  const path = join(dir, 'presence.lock');
  writeFileSync(path, '4242');
  let calls = 0;
  const run = (file, args, options, done) => {
    calls++;
    assert.equal(file, 'powershell.exe');
    assert.equal(args.at(-2), '-Holder');
    assert.equal(args.at(-1), '4242');
    assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-File']);
    assert.match(args[3], /desktop-legacy-presence[.]ps1$/);
    assert.equal(options.timeout, 20_000);
    done(null, JSON.stringify({ pid: 4242, node: 'node.exe', launcher: 'presence.mjs' }));
  };
  assert.equal((await takeOverInstalledClient({ env, run, platform: 'win32' }))?.pid, 4242);
  writeFileSync(join(dir, 'desktop-presence-capability.json'), '{"pid":4242}');
  assert.equal(await takeOverInstalledClient({ env, run, platform: 'win32' }), null);
  assert.equal(await takeOverInstalledClient({ env, run, platform: 'linux' }), null);
  assert.equal(await takeOverInstalledClient({ env: { ...env, UEFN_MACHINE_PRESENCE: '0' }, run, platform: 'win32' }), null);
  assert.equal(calls, 1);
});

test('the app adopts the stock PowerShell sign-in entry once it holds presence', async () => {
  const { adoptSignInEntry } = await import('../desktop/scripts/presence-child.mjs');
  const env = { LOCALAPPDATA: 'C:\\Local', UEFN_DESKTOP_APP_EXE: 'C:\\Local\\UEFNMCP\\uefnmcp-desktop.exe' };
  const calls = [];
  const run = answer => (command, args, options, done) => {
    calls.push({ command, args, options });
    done(null, answer);
  };
  assert.equal(await adoptSignInEntry({ env, run: run('adopted\r\n'), platform: 'win32' }), true);
  const { command, args, options } = calls[0];
  assert.match(command, /System32.*WindowsPowerShell.*powershell\.exe$/);
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-File']);
  assert.match(args[3], /desktop-adopt-startup\.ps1$/);
  assert.deepEqual(args.slice(4), ['-Application', env.UEFN_DESKTOP_APP_EXE, '-ChildId', String(process.pid)]);
  assert.equal(options.windowsHide, true);
  assert.equal(options.timeout, 60_000);
  assert.ok(clientFiles(['client/desktop-adopt-startup.ps1']).includes('client/desktop-adopt-startup.ps1'));
  assert.equal(await adoptSignInEntry({ env, run: run(''), platform: 'win32' }), false);
  assert.equal(await adoptSignInEntry({ env, run: run('adopted'), platform: 'linux' }), false);
  assert.equal(await adoptSignInEntry({ env: { LOCALAPPDATA: 'C:\\Local' }, run: run('adopted'), platform: 'win32' }), false);
});

test('sign-in adoption retries at 2, 10 and 30 minutes independent of attempt duration', async () => {
  const { retrySignInEntry } = await import('../desktop/scripts/presence-child.mjs');
  const run = async success => {
    const starts = [];
    let current = 0;
    let pending;
    const schedule = (work, delay) => (pending = { work, at: current + delay });
    retrySignInEntry({
      now: () => current, schedule,
      adopt: async ({ timeout }) => {
        starts.push(current);
        assert.equal(timeout, 60_000);
        current += 55_000;
        return starts.length === success;
      },
    });
    await Promise.resolve();
    while (pending) {
      const { work, at } = pending;
      pending = undefined;
      current = at;
      await work();
    }
    return starts;
  };
  assert.deepEqual(await run(2), [0, 2 * 60_000]);
  assert.deepEqual(await run(Infinity), [0, 2 * 60_000, 10 * 60_000, 30 * 60_000]);
});

test('sign-in adoption cancels queued work and a running helper and expires during an interrupted schedule', async () => {
  const { retrySignInEntry } = await import('../desktop/scripts/presence-child.mjs');
  let time = 0;
  let pending;
  let starts = 0;
  const timers = {
    now: () => time,
    schedule: (work, delay) => (pending = { work, delay }),
    cancelTimer: timer => { assert.equal(timer, pending); pending = undefined; },
  };
  const stopWaiting = retrySignInEntry({ ...timers, adopt: async () => { starts++; return false; } });
  await Promise.resolve();
  assert.equal(pending.delay, 120_000);
  stopWaiting();
  assert.equal(pending, undefined);
  assert.equal(starts, 1);

  let signal;
  const stopRunning = retrySignInEntry({ ...timers, adopt: async options => {
    signal = options.signal;
    return new Promise(done => signal.addEventListener('abort', () => done(false), { once: true }));
  } });
  stopRunning();
  await Promise.resolve();
  assert.equal(signal.aborted, true);
  assert.equal(pending, undefined);

  retrySignInEntry({ ...timers, adopt: async () => { starts++; return false; } });
  await Promise.resolve();
  time = 31 * 60_000;
  const { work } = pending;
  pending = undefined;
  await work();
  assert.equal(starts, 2, 'a delayed timer cannot start a helper after the deadline');
  assert.equal(pending, undefined);
});

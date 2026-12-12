import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { presenceTick, takePresenceLock, releasePresenceLock, probeUefnRunning, uefnRunning, startMachinePresence } from '../src/machine-presence.js';
import { createMachineCommandReceipts, machineCommandKey, machineCommandPayload } from '../src/machine-command-receipts.js';
import { PlaytestHostedClient } from '../src/playtest-hosted.js';
import { superviseEditorRelay, stopEditorRelay, editorRelayStatus } from '../src/editor-hosted-relay.js';

const hostedSpy = () => {
  const calls = [];
  return { calls, call: async (name, args) => { calls.push([name, args]); return { checked_in: 2, studios: [] }; } };
};

test('a tick checks this PC in to every Studio, UEFN open or not, and sends no path or user name', async () => {
  const hosted = hostedSpy();
  const result = await presenceTick({ env: {}, signedIn: async () => true, hosted, machineId: 'EROS', version: '1.0.0',
    checkUefn: async () => false, superviseRelay: async () => ({ state: 'no_project_open' }) });
  assert.equal(result.state, 'ok');
  assert.deepEqual(hosted.calls, [['studio_machine_checkin_all', { machine_id: 'EROS', label: 'EROS', client_version: '1.0.0', uefn_running: false }]]);
  // UEFN closed: no connector attempt, the check-in still goes out.
  assert.equal(result.relay.state, 'uefn_closed');
  // With the process and connector still running, include the relay project.
  const second = hostedSpy();
  await presenceTick({ env: {}, signedIn: async () => true, hosted: second, machineId: 'EROS', checkUefn: async () => true,
    lastRelay: { state: 'running', project_id: 'city' }, superviseRelay: async () => ({ state: 'running', project_id: 'city' }) });
  assert.equal(second.calls[0][1].uefn_running, true);
  assert.equal(second.calls[0][1].project_id, 'city');
  assert.doesNotMatch(JSON.stringify([hosted.calls, second.calls]), /[\\/]Users[\\/]|C:\\\\|LOCALAPPDATA/);
});

test('confirmed closure clears the cached running relay and indeterminate probes preserve safe admission', async () => {
  const hosted = hostedSpy();
  const lastRelay = { state: 'running', engine: 'uefn', org_id: 'fixture-studio', machine_id: 'fixture-pc', project_id: 'city' };
  let probes = 0, retired = 0, supervised = 0, stills = 0, suspended = 0;
  const tick = (checkUefn, lastUefnRunning) => presenceTick({
    env: {}, signedIn: async () => true, hosted, lastRelay, lastUefnRunning, machineId: lastRelay.machine_id,
    checkUefn: async () => { probes++; return checkUefn(); },
    retireClosedRelay: () => { retired++; },
    superviseRelay: async () => { supervised++; return lastRelay; },
    scheduleStill: () => { stills++; },
    editorLog: { suspend: () => { suspended++; } },
  });
  const unknown = await tick(() => { throw new Error('process census unavailable'); }, true);
  assert.equal(unknown.uefn_running, true);
  assert.equal(hosted.calls[0][1].project_id, 'city');
  const closed = await tick(() => false, true);
  assert.equal(closed.relay.state, 'uefn_closed');
  assert.equal(closed.uefn_running, false);
  assert.equal(hosted.calls[1][1].uefn_running, false);
  assert.equal(hosted.calls[1][1].project_id, undefined);
  assert.deepEqual([supervised, retired, stills, suspended], [1, 1, 1, 1]);
  const stillClosed = await tick(() => null, closed.uefn_running);
  assert.equal(stillClosed.relay.state, 'uefn_unknown');
  assert.equal(stillClosed.uefn_running, true, 'a failed census cannot refresh a closed report');
  assert.equal(hosted.calls[2][1].project_id, undefined);
  const coldUnknown = await presenceTick({ env: {}, hosted, signedIn: async () => true, checkUefn: async () => null,
    superviseRelay: () => assert.fail('no automatic attach after a cold unknown probe') });
  assert.equal(coldUnknown.relay.state, 'uefn_unknown');
  assert.equal(hosted.calls[3][1].uefn_running, true);
  assert.equal(retired, 1);
  assert.equal(probes, 3);
});

test('a delivered Open takes fresh process evidence before launch', async () => {
  const { runMachineCommand } = await import('../src/machine-launch.js');
  const command = { command: 'open', projectFile: 'fixture.uefnproject' };
  const open = (observed, launch) => runMachineCommand(command, {
    probeUefnRunning: async () => observed, uefnRunning: () => assert.fail('Open must use the strict census'), launch,
  });
  const noLaunch = () => assert.fail('Open requires a confirmed closed editor');
  assert.match((await open(null, noLaunch)).note, /Could not verify/);
  assert.match((await open(true, noLaunch)).note, /already open/);
  assert.equal((await open(false, async ({ action }) => { assert.equal(action, 'launch'); return { ok: true }; })).ok, true);
});

test('a tick never signs in by itself, and the opt-out stops everything', async () => {
  const hosted = hostedSpy();
  let supervised = 0;
  const deps = { signedIn: async () => false, hosted, checkUefn: async () => true, superviseRelay: async () => { supervised++; return {}; } };
  assert.equal((await presenceTick({ ...deps, env: {} })).state, 'not_signed_in');
  assert.equal((await presenceTick({ ...deps, env: { UEFN_MACHINE_PRESENCE: '0' }, signedIn: async () => true })).state, 'disabled');
  assert.equal(hosted.calls.length + supervised, 0);
});

test('a failed check-in or connector does not stop the tick', async () => {
  const result = await presenceTick({ env: {}, signedIn: async () => true, machineId: 'EROS', checkUefn: async () => true,
    hosted: { call: async () => { throw new Error('hosted_http_503'); } }, superviseRelay: async () => { throw new Error('no editor'); } });
  assert.equal(result.state, 'ok');
  assert.equal(result.relay.state, 'error');
  assert.match(result.checkin.error, /503/);
});

test('the check-in goes out before the connector, and a hung connector start does not hold it', async () => {
  const order = [];
  let release;
  const hosted = { call: async name => { order.push(name); return { checked_in: 1 }; } };
  const pending = presenceTick({ env: {}, signedIn: async () => true, machineId: 'EROS', checkUefn: async () => true, hosted,
    superviseRelay: () => { order.push('supervise'); return new Promise(r => { release = r; }); } });
  await new Promise(r => setImmediate(r));
  assert.deepEqual(order, ['studio_machine_checkin_all', 'supervise']);
  release({ state: 'running' });
  assert.equal((await pending).relay.state, 'running');
});

test('one presence process per user: a live holder keeps the lock, a dead one is taken over', () => {
  const dir = mkdtempSync(join(tmpdir(), 'presence-'));
  const path = join(dir, 'presence.lock');
  assert.equal(takePresenceLock({ path, pid: 111, isAlive: () => true }), true);
  assert.equal(takePresenceLock({ path, pid: 222, isAlive: () => true }), false);
  assert.equal(takePresenceLock({ path, pid: 222, isAlive: () => false }), true);
  assert.equal(readFileSync(path, 'utf8'), '222');
  releasePresenceLock({ path, pid: 111 });
  assert.equal(existsSync(path), true);
  releasePresenceLock({ path, pid: 222 });
  assert.equal(existsSync(path), false);
});

test('a stdio client leaves presence to a background process that holds the lock', async () => {
  const stop = await startMachinePresence({ env: {}, lock: { take: () => false, release: () => {} } });
  assert.equal(stop, null);
  assert.equal(await startMachinePresence({ env: { UEFN_MACHINE_PRESENCE: '0' } }), null);
});

test('UEFN detection reads the editor process on Windows only', async () => {
  assert.equal(await uefnRunning({ platform: 'linux' }), false);
  const run = (_cmd, _args, _opts, cb) => cb(null, '"UnrealEditorFortnite-Win64-Shipping.exe","4242"');
  assert.equal(await uefnRunning({ platform: 'win32', run }), true);
  assert.equal(await uefnRunning({ platform: 'win32', run: (_c, _a, _o, cb) => cb(null, 'INFO: No tasks are running') }), false);
});

test('a complete Windows process census distinguishes closed from indeterminate', async () => {
  const census = (error, output) => (_cmd, args, options, callback) => {
    assert.deepEqual(args, ['/NH', '/FO', 'CSV']);
    assert.equal(options.timeout, 10_000);
    callback(error, output);
  };
  const other = '"explorer.exe","42","Console","1","5,000 K"';
  assert.equal(await probeUefnRunning({ platform: 'win32', run: census(null, other) }), false);
  assert.equal(await probeUefnRunning({ platform: 'win32', run: census(null, other + '\r\n"UnrealEditorFortnite-Win64-Shipping.exe","77","Console","1","6,000 K"') }), true);
  assert.equal(await probeUefnRunning({ platform: 'win32', run: census(null, '') }), null);
  assert.equal(await probeUefnRunning({ platform: 'win32', run: census(null, 'malformed output') }), null);
  const failed = census(new Error('timed out'), other);
  assert.equal(await probeUefnRunning({ platform: 'win32', run: failed }), null);
  assert.equal(await uefnRunning({ platform: 'win32', run: failed, failClosed: true }), true);
});

test('the connector supervisor waits for a project, leaves an operator stop alone, and honours the opt-out', async () => {
  assert.deepEqual(await superviseEditorRelay({ env: {}, identity: () => null, island: async () => null }), { state: 'no_project_open' });
  stopEditorRelay();
  assert.deepEqual(await superviseEditorRelay({ identity: () => ({ uefn_project_id: 'abc' }) }), { state: 'stopped_by_operator' });
  const prev = process.env.UEFN_HOSTED_EDITOR_RELAY;
  process.env.UEFN_HOSTED_EDITOR_RELAY = '0';
  try { assert.deepEqual(await superviseEditorRelay({ identity: () => ({ uefn_project_id: 'abc' }) }), { state: 'disabled' }); }
  finally { if (prev === undefined) delete process.env.UEFN_HOSTED_EDITOR_RELAY; else process.env.UEFN_HOSTED_EDITOR_RELAY = prev; }
  assert.equal(editorRelayStatus().state, 'stopped');
});

test('the supervisor connects once a project is open, keeps one connector, and reconnects for a different project', async () => {
  const discovery = { ok: true, endpoint: 'http://127.0.0.1:8010/mcp', identity: { instance: { processId: 42, projectName: 'City' }, serverInfo: { name: 'Epic' } }, catalog: { toolsets: [{ name: 'Test.Tools', described: true, tools: [{ name: 'Test.Tools.Act', inputSchema: { type: 'object', properties: {} } }] }] } };
  const client = { url: discovery.endpoint, instance: discovery.identity.instance, serverInfo: discovery.identity.serverInfo, connect: async () => {}, request: async () => ({ tools: [] }) };
  const registered = [];
  const hosted = { call: async (name, args) => {
    if (name === 'project_identify') return { found: true, org_id: 'personal_owner', project: { canonical_id: 'city', display_name: 'City' } };
    if (name === 'editor_relay_register') { registered.push(args.project_id); return { catalog_sha256: 'x' }; }
    return {};
  } };
  const deps = { client, hosted, discover: async () => discovery, pause: () => new Promise(r => setTimeout(r, 5)) };
  // An explicit start clears an earlier operator stop; then stop it so the supervisor owns the next start.
  stopEditorRelay();
  const { startEditorRelay } = await import('../src/editor-hosted-relay.js');
  await startEditorRelay({ project_id: 'city' }, deps).catch(() => {});
  stopEditorRelay();
  for (let n = 0; n < 50 && editorRelayStatus().state === 'running'; n++) await new Promise(r => setTimeout(r, 5));
  registered.length = 0;
  // Operator stop wins until someone starts it by hand again.
  assert.equal((await superviseEditorRelay({ ...deps, identity: () => ({ name: 'City', uefn_project_id: 'city' }) })).state, 'stopped_by_operator');
  await startEditorRelay({ project_id: 'city' }, deps);
  assert.equal(editorRelayStatus().state, 'running');
  // Same project: nothing new is registered.
  assert.equal((await superviseEditorRelay({ ...deps, identity: () => ({ uefn_project_id: 'city' }) })).state, 'running');
  assert.equal(registered.length, 1);
  // A different project is open: this connector ends so the next minute registers the new one.
  assert.equal((await superviseEditorRelay({ ...deps, identity: () => ({ uefn_project_id: 'other' }) })).state, 'switching_project');
  for (let n = 0; n < 50 && editorRelayStatus().state === 'running'; n++) await new Promise(r => setTimeout(r, 5));
  assert.notEqual(editorRelayStatus().state, 'running');
  // The connector stopped by itself (not by an operator): the supervisor starts it again for the open project.
  const again = await superviseEditorRelay({ ...deps, identity: () => ({ uefn_project_id: 'city' }) });
  assert.equal(again.state, 'running');
  assert.equal(registered.length, 2);
  stopEditorRelay();
});

test('a machine command opens the matching local project once and reports back without a path', async () => {
  const { takeCommands, findLocalProject } = await import('../src/machine-launch.js');
  const reports = [];
  const hosted = { call: async (name, args) => { reports.push([name, args]); return {}; } };
  const id = '11111111-1111-4111-8111-111111111111';
  const answer = { studios: [{ org_id: 'org_b', ok: true }, { org_id: 'org_a', ok: true, command: { command_id: id, command: 'open', project_id: 'City' } }] };
  const opened = [];
  const first = takeCommands(answer, { hosted, accountUid: 'account-1', uefnRunning: async () => false, find: async pid => (pid === 'City' ? 'C:\\Users\\me\\City\\City.uefnproject' : null),
    launch: async opts => { opened.push(opts); return { ok: true }; } });
  assert.equal(first.state, 'running');
  // Replaying the same answer while it is active leaves its report undisturbed.
  const repeated = takeCommands(answer, { hosted, accountUid: 'account-1' });
  assert.equal(repeated.state, 'duplicate');
  assert.equal(repeated.done, first.done);
  assert.equal(reports.length, 0);
  await first.done;
  assert.deepEqual(opened, [{ projectPath: 'C:\\Users\\me\\City\\City.uefnproject', action: 'launch' }]);
  assert.deepEqual(reports.filter(r => r[1].command_id === id && r[1].org_id === 'org_a').map(r => [r[1].outcome, r[1].step]).slice(-2), [['working', 'opening'], ['done', undefined]]);
  assert.equal(reports.every(r => r[0] === 'studio_machine_command_report'), true);
  // A failure says why in a few words, with no path.
  reports.length = 0;
  const other = n => ({ studios: [{ ...answer.studios[1], command: { ...answer.studios[1].command, command_id: id.replace(/^./, String(n)) } }] });
  const failed = takeCommands(other(2), { hosted, accountUid: 'account-1', uefnRunning: async () => false, find: async () => 'x', launch: async () => ({ ok: false, error: 'Refused: a person used C:\\Users\\me\\Desktop in the last 2 minutes' }) });
  await failed.done;
  assert.equal(reports.at(-1)[1].outcome, 'failed');
  assert.doesNotMatch(reports.at(-1)[1].note, /Users|C:\\/);
  // Not on this PC, or UEFN already open.
  reports.length = 0;
  await takeCommands(other(3), { hosted, accountUid: 'account-1', uefnRunning: async () => false, find: async () => null, launch: async () => ({ ok: true }) }).done;
  await takeCommands(other(4), { hosted, accountUid: 'account-1', uefnRunning: async () => true, launch: async () => ({ ok: true }) }).done;
  assert.deepEqual(reports.map(r => r[1].note), ['That project is not on this PC.', 'UEFN is already open on this PC.']);
  assert.equal(takeCommands({ studios: [{ org_id: 'a', ok: true }] }, { hosted }).state, 'none');
  // Matching on disk: GUID, island code or name, case and braces ignored.
  const files = { A: '/p/A/A.uefnproject', B: '/p/B/B.uefnproject' };
  const bodies = { [files.A]: JSON.stringify({ title: 'Overruled' }), [files.B]: JSON.stringify({ ProjectId: '{0B0E6A46-1111-4222-8333-944455556666}' }) };
  const opts = { folders: ['/p/A', '/p/B', '/p/none'], find: f => files[f.split('/').pop()] || null, read: f => bodies[f] };
  assert.equal(await findLocalProject('0b0e6a46-1111-4222-8333-944455556666', opts), files.B);
  assert.equal(await findLocalProject('p-0b0e6a46111142228333944455556666', opts), files.B);
  assert.equal(await findLocalProject('nothing-here', opts), null);
});

test('sync and reopen closes the editor normally, syncs only the mapped island folder once UEFN is closed, reopens, and reports each step', async () => {
  const { takeCommands, runMachineCommand } = await import('../src/machine-launch.js');
  const reports = [];
  const hosted = { call: async (name, args) => { reports.push(args); return {}; } };
  const calls = [];
  const file = '/islands/City/City.uefnproject';
  let open = true;
  const deps = {
    hosted, uefnRunning: async () => open, find: async () => file,
    launch: async opts => { calls.push(['editor', opts.action, opts.force === true]); if (opts.action === 'close') open = false; return { ok: true }; },
    p4: async (cmd, opts) => { calls.push(['p4', cmd, opts.cwd, ...(opts.paths || [])]); return { ok: true, stdout: cmd === 'where' ? '//depot/City/... //ws/City/... /islands/City/...' : '' }; },
  };
  const answer = { studios: [{ org_id: 'org_a', ok: true, command: { command_id: '22222222-2222-4222-8222-222222222222', command: 'sync_reopen', project_id: 'City' } }] };
  await takeCommands(answer, { ...deps, accountUid: 'account-1' }).done;
  assert.deepEqual(calls, [['editor', 'close', false], ['p4', 'where', '/islands/City', '/islands/City/...'], ['p4', 'sync', '/islands/City', '/islands/City/...'], ['editor', 'launch', false]]);
  assert.deepEqual(reports.map(r => [r.outcome, r.step]), [['working', 'closing'], ['working', 'syncing'], ['working', 'opening'], ['done', undefined]]);
  // A save prompt keeps the editor open: the close fails, nothing is synced, and the prompt is never answered.
  calls.length = 0; open = true;
  const blocked = await runMachineCommand({ command: 'sync', projectFile: file }, { ...deps, launch: async opts => { calls.push(['editor', opts.action, opts.force === true]); return { ok: false, error: 'UEFN is asking to save C:\\Users\\me\\x' }; } });
  assert.equal(blocked.ok, false);
  assert.deepEqual(calls, [['editor', 'close', false]]);
  assert.doesNotMatch(blocked.note, /Users/);
  // The close says ok but UEFN is still running: nothing is synced.
  calls.length = 0; open = true;
  const lingering = await runMachineCommand({ command: 'sync', projectFile: file }, { ...deps, launch: async opts => { calls.push(['editor', opts.action]); return { ok: true }; } });
  assert.deepEqual([lingering.ok, lingering.note, calls.some(c => c[1] === 'sync')], [false, 'UEFN is still open, so nothing was synced.', false]);
  // The island folder is not in the Perforce workspace: nothing is synced.
  calls.length = 0; open = false;
  const unmapped = await runMachineCommand({ command: 'sync', projectFile: file }, { ...deps, p4: async (cmd, opts) => { calls.push(['p4', cmd]); return cmd === 'where' ? { ok: false, stderr: '/islands/City/... - file(s) not in client view.' } : { ok: true }; } });
  assert.deepEqual([unmapped.ok, calls], [false, [['p4', 'where']]]);
  // sync with the editor already closed: only the scoped p4 sync, and it stays closed.
  calls.length = 0; open = false;
  const closed = await runMachineCommand({ command: 'sync', projectFile: file }, deps);
  assert.deepEqual([closed.ok, calls.map(c => c[1])], [true, ['where', 'sync']]);
  // p4 failing stops before reopening.
  calls.length = 0; open = false;
  const p4fail = await runMachineCommand({ command: 'sync_reopen', projectFile: file }, { ...deps, p4: async cmd => (cmd === 'where' ? { ok: true, stdout: 'mapped' } : { ok: false, stderr: 'Perforce password (P4PASSWD) invalid or unset.' }) });
  assert.deepEqual([p4fail.ok, p4fail.note, calls.length], [false, 'Perforce password (P4PASSWD) invalid or unset.', 0]);
  // A Lore island (.urc) that Perforce does not map syncs with lore.exe, never with --reset or --force.
  const loreCalls = [];
  const loreDeps = { ...deps, uefnRunning: async () => false, isLoreIsland: () => true,
    p4: async cmd => ({ ok: false, stderr: 'file(s) not in client view.' }),
    lore: async (args, opts) => { loreCalls.push([args, Boolean(opts.cwd)]); return { ok: true }; } };
  const viaLore = await runMachineCommand({ command: 'sync', projectFile: file, projectId: 'registered-project' }, loreDeps);
  assert.deepEqual([viaLore.ok, viaLore.steps, loreCalls], [true, ['synced'], [[['sync'], true]]]);
  const loreFail = await runMachineCommand({ command: 'sync', projectFile: file, projectId: 'registered-project' }, { ...loreDeps, lore: async () => ({ ok: false, stderr: '' }) });
  assert.deepEqual([loreFail.ok, loreFail.note], [false, 'Lore sync did not finish.']);
  const unavailableMapping = await runMachineCommand({ command: 'sync', projectFile: file, projectId: 'registered-project' }, {
    ...loreDeps,
    p4: async () => ({ ok: false, stderr: 'Perforce password invalid' }),
    lore: async () => assert.fail('An ambiguous Perforce response must not switch revision systems.'),
  });
  assert.equal(unavailableMapping.note, 'Could not check the Perforce mapping, so nothing was synced.');
  const neither = await runMachineCommand({ command: 'sync', projectFile: file, projectId: 'registered-project' }, { ...loreDeps, isLoreIsland: () => false });
  assert.equal(neither.note, 'This island folder is not in Perforce or Lore, so nothing was synced.');
  const namedNeeded = await runMachineCommand({ command: 'sync', projectFile: file }, {
    ...loreDeps, lore: async () => assert.fail('An unnamed island cannot run Lore sync.'),
  });
  assert.equal(namedNeeded.note, 'Select a registered project to sync with Lore.');
  const p4Only = await runMachineCommand({ command: 'sync', projectFile: file, projectId: 'registered-project' }, {
    ...loreDeps, perforceOnly: true, lore: async () => assert.fail('The local Perforce tool cannot run Lore sync.'),
  });
  assert.equal(p4Only.note, 'This island folder is not in the Perforce workspace, so nothing was synced.');

  // close on a closed editor is refused.
  assert.equal((await runMachineCommand({ command: 'close', projectFile: file }, { ...deps, uefnRunning: async () => false })).note, 'UEFN is not open on this PC.');
  // restart closes an open editor and opens it again, with no Perforce step; on a closed editor it only opens.
  const restartCalls = [];
  const restartDeps = { ...deps, launch: async opts => { restartCalls.push(opts.action); return { ok: true }; },
    p4: async cmd => { restartCalls.push(`p4 ${cmd}`); return { ok: true }; } };
  const restarted = await runMachineCommand({ command: 'restart', projectFile: file }, { ...restartDeps, uefnRunning: async () => true });
  assert.deepEqual([restarted.ok, restarted.steps, restartCalls], [true, ['closed', 'opened'], ['close', 'launch']]);
  restartCalls.length = 0;
  const refused = await runMachineCommand({ command: 'restart', projectFile: file }, {
    ...restartDeps,
    uefnRunning: async () => true,
    launch: async options => {
      restartCalls.push(options);
      return { ok: false, error: 'Save prompt is still open.' };
    },
  });
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.steps, []);
  assert.deepEqual(restartCalls, [{ projectPath: file, action: 'close' }]);
  restartCalls.length = 0;
  const started = await runMachineCommand({ command: 'restart', projectFile: file }, { ...restartDeps, uefnRunning: async () => false });
  assert.deepEqual([started.ok, started.steps, restartCalls], [true, ['opened'], ['launch']]);
});

test('the hosted project id p-<guid without dashes> finds the native project, and a second Studio command in one check-in is answered, not dropped', async () => {
  const { takeCommands, findLocalProject, nativeGuid } = await import('../src/machine-launch.js');
  assert.equal(nativeGuid('p-0b0e6a4611114222833394445555666b'), '0b0e6a4611114222833394445555666b');
  assert.equal(nativeGuid('{0B0E6A46-1111-4222-8333-94445555666B}'), '0b0e6a4611114222833394445555666b');
  assert.equal(nativeGuid('overruled'), null);
  const file = '/p/B/B.uefnproject';
  const opts = { folders: ['/p/B'], find: () => file, read: () => JSON.stringify({ ProjectId: '{0B0E6A46-1111-4222-8333-94445555666B}' }) };
  assert.equal(await findLocalProject('p-0b0e6a4611114222833394445555666b', opts), file);
  const reports = [];
  const hosted = { call: async (name, args) => { reports.push(args); return {}; } };
  const answer = { studios: [
    { org_id: 'org_a', ok: true, command: { command_id: '33333333-3333-4333-8333-333333333333', command: 'open', project_id: 'City' } },
    { org_id: 'org_b', ok: true, command: { command_id: '44444444-4444-4444-8444-444444444444', command: 'close', project_id: null } },
  ] };
  await takeCommands(answer, { hosted, accountUid: 'mapping-test', uefnRunning: async () => false, find: async () => '/p/City/City.uefnproject', launch: async () => ({ ok: true }) }).done;
  const other = reports.find(r => r.org_id === 'org_b');
  assert.deepEqual([other.command_id, other.outcome], ['44444444-4444-4444-8444-444444444444', 'failed']);
  assert.equal(reports.filter(r => r.org_id === 'org_a').at(-1).outcome, 'done');
});

test('a command in the check-in runs unless this PC opts out with UEFN_MACHINE_COMMANDS=0', async () => {
  const hosted = { call: async () => ({ checked_in: 1, studios: [{ org_id: 'org_a', ok: true, command: { command_id: 'c', command: 'open', project_id: 'p' } }] }) };
  let taken = 0;
  const deps = { signedIn: async () => true, hosted, machineId: 'EROS', checkUefn: async () => false, superviseRelay: async () => ({ state: 'idle' }),
    takeLaunches: () => { taken += 1; return { state: 'started' }; } };
  const off = await presenceTick({ ...deps, env: { UEFN_MACHINE_COMMANDS: '0' } });
  assert.equal(taken, 0);
  assert.equal(off.launch, undefined);
  const on = await presenceTick({ ...deps, env: {} });
  assert.equal(taken, 1);
  assert.equal(on.launch, 'started');
});

test('machine receipts survive restart and replay a prior result even when its report was lost', async t => {
  const { takeCommands } = await import('../src/machine-launch.js');
  const folder = mkdtempSync(join(tmpdir(), 'machine-command-receipts-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'receipts.json');
  const org_id = 'org_a';
  const command_id = '33333333-3333-4333-8333-333333333333';
  const endpoint = 'https://fixture.example/mcp';
  const accountUid = 'private-account';
  const project_id = 'private-project';
  const answer = { studios: [{ org_id, ok: true, command: { command_id, command: 'open', project_id } }] };
  const reports = [];
  let launches = 0;
  const deps = {
    endpoint, accountUid, receipts: createMachineCommandReceipts({ path }),
    uefnRunning: async () => false, find: async () => '/home/private/project.uefnproject',
    launch: async () => { launches++; return { ok: true }; },
    report: async fields => { reports.push(fields); if (fields.outcome === 'done') throw new Error('reply lost'); },
  };
  await takeCommands(answer, deps).done;
  const resumed = takeCommands(answer, { ...deps, receipts: createMachineCommandReceipts({ path }) });
  assert.equal(resumed.state, 'replayed');
  await resumed.done;
  assert.equal(launches, 1);
  assert.deepEqual(reports.slice(-2), [
    { org_id, command_id, outcome: 'done' },
    { org_id, command_id, outcome: 'done' },
  ]);
  const disk = readFileSync(path, 'utf8');
  assert.doesNotMatch(disk, /private-account|private-project|\/home\/private/);
  assert.equal(takeCommands({
    studios: [{ ...answer.studios[0], command: { ...answer.studios[0].command, command: 'close' } }],
  }, deps).state, 'conflict');

  // A genuine different account may receive an independent command with the same ID.
  await takeCommands(answer, { ...deps, accountUid: 'another-account' }).done;
  assert.equal(launches, 2);
  const interrupted = '44444444-4444-4444-8444-444444444444';
  const recovered = createMachineCommandReceipts({ path });
  recovered.save(machineCommandKey(endpoint, accountUid, org_id, interrupted), machineCommandPayload('open', project_id));
  const uncertain = takeCommands({
    studios: [{ ...answer.studios[0], command: { ...answer.studios[0].command, command_id: interrupted } }],
  }, { ...deps, receipts: createMachineCommandReceipts({ path }) });
  assert.equal(uncertain.state, 'replayed');
  await uncertain.done;
  assert.deepEqual(reports.at(-1), { org_id, command_id: interrupted, outcome: 'failed', note: 'The command did not finish.' });
  assert.equal(launches, 2);
});

test('machine check-in identifies and reports a command with the same authenticated bearer', async () => {
  const endpoint = 'https://fixture.example/mcp';
  let token = 'original-bearer';
  let command = false;
  const requests = [];
  const client = new PlaytestHostedClient({
    url: endpoint,
    auth: async () => ({ ok: true, token }),
    fetchImpl: async (url, init) => {
      requests.push([String(url), init.headers.Authorization || init.headers.authorization]);
      if (init.method === 'GET') return Response.json({ uid: 'authenticated-account' });
      const message = JSON.parse(init.body);
      if (message.id === undefined) return new Response(null);
      const value = message.method === 'initialize' ? {} : message.params.name === 'studio_machine_checkin_all'
        ? { studios: command ? [{ ok: true, org_id: 'org_a', command: { command_id: '1', command: 'open' } }] : [] }
        : { ok: true };
      return Response.json({ jsonrpc: '2.0', id: message.id, result: value });
    },
  });
  const registered = await client.registerEditorRelay({ machine_id: 'fixture' });
  const idle = await client.checkInMachine({ machine_id: 'fixture' });
  assert.deepEqual(idle.checkin, { studios: [] });
  assert.equal(await idle.matchesRegistration(registered.matchesRegistration), true);
  assert.ok(!requests.some(([url]) => url.endsWith('/whoami')));
  command = true;
  const checked = await client.checkInMachine({ machine_id: 'fixture' });
  assert.equal(checked.accountUid, 'authenticated-account');
  token = 'switched-bearer';
  client.url = 'https://another.example/mcp';
  await checked.report({ org_id: 'org_a', command_id: '1', outcome: 'done' });
  assert.deepEqual(requests.slice(-3), [
    [endpoint, 'Bearer original-bearer'],
    [endpoint + '/whoami', 'Bearer original-bearer'],
    [endpoint, 'Bearer original-bearer'],
  ]);
});

test('a two-Studio check-in reports the other sent command busy without failing the chosen duplicate', async () => {
  const { takeCommands } = await import('../src/machine-launch.js');
  const command = { command_id: '55555555-5555-4555-8555-555555555555', command: 'open', project_id: 'City' };
  const first = { org_id: 'org_a', ok: true, command };
  const second = { org_id: 'org_b', ok: true, command };
  const stopped = Promise.withResolvers();
  const started = Promise.withResolvers();
  const reports = [];
  let opens = 0;
  const deps = {
    accountUid: 'account-2', receipts: createMachineCommandReceipts(),
    uefnRunning: async () => false, find: async () => '/synthetic/project.uefnproject',
    launch: async () => { opens++; started.resolve(); await stopped.promise; return { ok: true }; },
    report: async fields => { reports.push(fields); },
  };
  const run = takeCommands({ studios: [first, second] }, deps);
  assert.equal(run.state, 'running');
  await started.promise;
  assert.deepEqual(reports.filter(row => row.outcome === 'failed'), [{
    org_id: 'org_b', command_id: command.command_id, outcome: 'failed', note: 'This PC is already running a command.',
  }]);
  assert.equal(takeCommands({ studios: [first] }, deps).state, 'duplicate');
  stopped.resolve();
  await run.done;
  assert.equal(takeCommands({ studios: [second] }, deps).state, 'replayed');
  assert.equal(opens, 1);
  assert.deepEqual(reports.filter(row => row.org_id === 'org_a').map(row => row.outcome), ['working', 'done']);
});

test('a terminal disk failure does not change the known receipt or repeat the local action', async t => {
  const { takeCommands } = await import('../src/machine-launch.js');
  const folder = mkdtempSync(join(tmpdir(), 'machine-command-write-fault-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const directory = join(folder, 'journal');
  mkdirSync(directory);
  const path = join(directory, 'receipts.json');
  const command_id = '66666666-6666-4666-8666-666666666666';
  const answer = { studios: [{ org_id: 'org_a', ok: true, command: { command_id, command: 'open' } }] };
  let actions = 0;
  const reports = [];
  const deps = {
    accountUid: 'account-1', receipts: createMachineCommandReceipts({ path }),
    uefnRunning: async () => false, folders: ['/synthetic'], findFile: () => '/synthetic/project.uefnproject',
    launch: async () => {
      actions++;
      renameSync(directory, join(folder, 'backup'));
      writeFileSync(directory, 'the journal directory is temporarily unavailable');
      return { ok: true };
    },
    report: async fields => { reports.push(fields); },
  };
  await takeCommands(answer, deps).done;
  const repeated = takeCommands(answer, deps);
  assert.equal(repeated.state, 'replayed');
  await repeated.done;
  assert.equal(actions, 1);
  assert.deepEqual(reports.map(row => row.outcome), ['working', 'done', 'done']);
});

test('the next idle authenticated check-in replays a terminal restart report that never reached the Studio', async () => {
  const { takeCommands } = await import('../src/machine-launch.js');
  const org_id = 'org_a';
  const command_id = '77777777-7777-4777-8777-777777777777';
  const endpoint = 'https://fixture.example/mcp';
  const command = { org_id, ok: true, command: { command_id, command: 'restart' } };
  let deliver = true;
  let reportDropped = true;
  let time = 1_000;
  const actions = [];
  let lookups = 0;
  const accepted = [];
  const auth = { uid: 'same-account', token: 'inert-fixture-bearer' };
  const receipts = createMachineCommandReceipts({ now: () => time });
  const hosted = new PlaytestHostedClient({
    url: endpoint,
    auth: async () => ({ ok: true, token: auth.token }),
    fetchImpl: async (_url, init) => {
      if (init.method === 'GET') {
        lookups++;
        return Response.json({ uid: auth.uid });
      }
      const message = JSON.parse(init.body);
      if (message.id === undefined) return new Response(null);
      let data = {};
      if (message.params?.name === 'studio_machine_checkin_all') {
        data = { studios: deliver ? [command] : [] };
        deliver = false; // This Studio has already marked the command sent.
      } else if (message.params?.name === 'studio_machine_command_report') {
        const report = message.params.arguments;
        if (report.outcome === 'done' && reportDropped) throw new Error('network failed before applying report');
        accepted.push(report);
      }
      return Response.json({ jsonrpc: '2.0', id: message.id, result: data });
    },
  });
  let taken;
  const tick = () => presenceTick({
    env: {}, machineId: 'fixture', signedIn: async () => true, checkUefn: async () => false, hosted, receipts,
    takeLaunches(checkin, context) {
      return taken = takeCommands(checkin, {
        ...context, hosted, receipts, uefnRunning: async () => true,
        p4: () => assert.fail('Restart must never run Perforce.'),
        folders: ['/synthetic'], findFile: () => '/synthetic/project.uefnproject',
        launch: async ({ action }) => { actions.push(action); return { ok: true }; },
      });
    },
  });
  assert.equal((await tick()).launch, 'running');
  await taken.done;
  assert.deepEqual(accepted.map(report => report.step), ['closing', 'opening']);
  time += 60_000;
  reportDropped = false;
  auth.uid = 'other-account';
  assert.equal((await tick()).launch, undefined, 'a different authenticated account cannot send the pending receipt');
  assert.deepEqual(accepted.map(report => report.step), ['closing', 'opening']);
  auth.uid = 'same-account';
  assert.equal((await tick()).launch, 'report_retry');
  await taken.done;
  assert.deepEqual(accepted.at(-1), { org_id, command_id, outcome: 'done' });
  assert.deepEqual(actions, ['close', 'launch']);
  const beforeIdle = lookups;
  time += 60_000;
  assert.equal((await tick()).launch, undefined);
  assert.equal(lookups, beforeIdle, 'idle check-in with no receipt needs no whoami request');
});

test('an unusable receipt journal refuses before touching the editor and reports that refusal', async t => {
  const { takeCommands } = await import('../src/machine-launch.js');
  const folder = mkdtempSync(join(tmpdir(), 'machine-command-corrupt-receipts-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'receipts.json');
  writeFileSync(path, '<invalid>');
  const reports = [];
  const run = takeCommands({ studios: [{ org_id: 'org_a', ok: true, command: { command_id: '1', command: 'open' } }] }, {
    accountUid: 'account-1', receipts: createMachineCommandReceipts({ path }),
    uefnRunning: async () => assert.fail('a corrupt receipt file must not start an editor action'),
    report: async fields => { reports.push(fields); },
  });
  assert.equal(run.state, 'receipt_unavailable');
  await run.done;
  assert.equal(reports[0].outcome, 'failed');
  assert.match(reports[0].note, /PC skipped this delivery/);
});

test('installer uses one per-user startup entry and starts the same resident immediately', () => {
  const installer = readFileSync(new URL('../install.ps1', import.meta.url), 'utf8');
  const definition = installer.match(/function Set-BackgroundPresence \{[\s\S]*?\n\}/)?.[0];
  assert.ok(definition);
  assert.match(definition, /HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run/);
  assert.match(definition, /\$name = 'UEFN-MCP-Presence'/);
  assert.match(definition, /Remove-ItemProperty -Path \$runKey -Name \$name/);
  assert.match(definition, /Join-Path \$Dir 'scripts\\presence\.mjs'/);
  assert.match(definition, /Set-ItemProperty -Path \$runKey -Name \$name -Value \$cmd/);
  assert.match(definition, /Start-Process -FilePath \$node[\s\S]*?-WindowStyle Hidden/);
  assert.match(installer, /if \(\$NoBackgroundPresence\) \{ Set-BackgroundPresence -Dir \$RepoRoot -Remove \}\s*else \{ Set-BackgroundPresence -Dir \$RepoRoot -PreserveAbsent:\$existingBeforeUpdate \}/);
});

test('a hosted Lore sync reports the actual backend without changing the legacy receipt schema', async () => {
  const { takeCommands } = await import('../src/machine-launch.js');
  const reports = [];
  const fixture = { studios: [{ ok: true, org_id: 'org_fixture', command: {
    command_id: 'ebb3addd-ef50-490f-bff4-1f1ee25b2fd1', command: 'sync_reopen', project_id: 'registered-project',
  } }] };
  await takeCommands(fixture, {
    endpoint: 'https://fixture.invalid/mcp', accountUid: 'account-fixture',
    find: async id => {
      assert.equal(id, 'registered-project');
      return '/synthetic/Island.uefnproject';
    },
    uefnRunning: async () => false,
    p4: async () => ({ ok: false, stderr: 'file(s) not in client view.' }),
    isLoreIsland: () => true,
    lore: async args => { assert.deepEqual(args, ['sync']); return { ok: true }; },
    launch: async ({ action }) => { assert.equal(action, 'launch'); return { ok: true }; },
    report: async fields => reports.push([fields.outcome, fields.step, fields.note]),
  }).done;
  assert.deepEqual(reports, [
    ['working', 'syncing', 'Syncing with Lore.'],
    ['working', 'opening', 'Syncing with Lore.'],
    ['done', undefined, 'Synced with Lore.'],
  ]);
});

test('only a verified start is reported as started, with no editor census or launch replay', async () => {
  const { takeCommands, STARTED_WITHOUT_READINESS } = await import('../src/machine-launch.js');
  const reports = [];
  const hosted = { call: async (name, args) => { reports.push(args); return {}; } };
  const ask = n => ({ studios: [{ org_id: 'org_a', ok: true, command: { command_id: `${n}2222222-2222-4222-8222-222222222222`, command: 'open', project_id: 'City' } }] });
  const uncertain = { ok: false, status: 'outcome_unknown_do_not_retry', launched: true, pid: 51160, uncertain: true, error: 'Timed out ' };
  let launches = 0;
  let probes = 0;
  const deps = launch => ({
    hosted, accountUid: 'account-2', find: async () => 'C:\\Users\\me\\City\\City.uefnproject',
    launch: async () => { launches++; return launch; },
    uefnRunning: async () => { probes++; return false; },
  });
  const started = deps({ ...uncertain, launchStartedVerified: true });
  await takeCommands(ask(1), started).done;
  assert.deepEqual([reports.at(-1).outcome, reports.at(-1).note], ['done', STARTED_WITHOUT_READINESS]);
  const replay = takeCommands(ask(1), started);
  assert.equal(replay.state, 'replayed');
  await replay.done;
  assert.deepEqual([reports.at(-1).outcome, reports.at(-1).note], ['done', STARTED_WITHOUT_READINESS]);
  assert.equal(launches, 1);
  assert.equal(probes, 1);
  // An unverified PID is ambiguous even when an unrelated editor is now running.
  await takeCommands(ask(2), deps(uncertain)).done;
  assert.equal(reports.at(-1).outcome, 'failed');
  await takeCommands(ask(3), deps({ ...uncertain, launched: null, pid: null })).done;
  assert.equal(reports.at(-1).outcome, 'failed');
  await takeCommands(ask(4), deps({ ...uncertain, launched: false })).done;
  assert.equal(reports.at(-1).outcome, 'failed');
  assert.equal(probes, 4);
});

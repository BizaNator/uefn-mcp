import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { presenceTick, takePresenceLock, releasePresenceLock, uefnRunning, startMachinePresence } from '../src/machine-presence.js';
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
  // With the connector running last minute, the open project goes along and UEFN reads as open.
  const second = hostedSpy();
  await presenceTick({ env: {}, signedIn: async () => true, hosted: second, machineId: 'EROS', checkUefn: async () => false,
    lastRelay: { state: 'running', project_id: 'city' }, superviseRelay: async () => ({ state: 'running', project_id: 'city' }) });
  assert.equal(second.calls[0][1].uefn_running, true);
  assert.equal(second.calls[0][1].project_id, 'city');
  assert.doesNotMatch(JSON.stringify([hosted.calls, second.calls]), /[\\/]Users[\\/]|C:\\\\|LOCALAPPDATA/);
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

test('the connector supervisor waits for a project, leaves an operator stop alone, and honours the opt-out', async () => {
  assert.deepEqual(await superviseEditorRelay({ identity: () => null }), { state: 'no_project_open' });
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
  const first = takeCommands(answer, { hosted, uefnRunning: async () => false, find: async pid => (pid === 'City' ? 'C:\\Users\\me\\City\\City.uefnproject' : null),
    launch: async opts => { opened.push(opts); return { ok: true }; } });
  assert.equal(first.state, 'running');
  // A second answer while the first command runs is refused, not stacked.
  assert.equal(takeCommands(answer, { hosted, uefnRunning: async () => false, launch: async () => ({ ok: true }) }).state, 'busy');
  await first.done;
  assert.deepEqual(opened, [{ projectPath: 'C:\\Users\\me\\City\\City.uefnproject', action: 'launch' }]);
  assert.deepEqual(reports.filter(r => r[1].command_id === id && r[1].org_id === 'org_a').map(r => [r[1].outcome, r[1].step]).slice(-2), [['working', 'opening'], ['done', undefined]]);
  assert.equal(reports.every(r => r[0] === 'studio_machine_command_report'), true);
  // A failure says why in a few words, with no path.
  reports.length = 0;
  const failed = takeCommands(answer, { hosted, uefnRunning: async () => false, find: async () => 'x', launch: async () => ({ ok: false, error: 'Refused: a person used C:\\Users\\me\\Desktop in the last 2 minutes' }) });
  await failed.done;
  assert.equal(reports.at(-1)[1].outcome, 'failed');
  assert.doesNotMatch(reports.at(-1)[1].note, /Users|C:\\/);
  // Not on this PC, or UEFN already open.
  reports.length = 0;
  await takeCommands(answer, { hosted, uefnRunning: async () => false, find: async () => null, launch: async () => ({ ok: true }) }).done;
  await takeCommands(answer, { hosted, uefnRunning: async () => true, launch: async () => ({ ok: true }) }).done;
  assert.deepEqual(reports.map(r => r[1].note), ['That project is not on this PC.', 'UEFN is already open on this PC.']);
  assert.equal(takeCommands({ studios: [{ org_id: 'a', ok: true }] }, { hosted }).state, 'none');
  // Matching on disk: GUID, island code or name, case and braces ignored.
  const files = { A: '/p/A/A.uefnproject', B: '/p/B/B.uefnproject' };
  const bodies = { [files.A]: JSON.stringify({ title: 'Overruled' }), [files.B]: JSON.stringify({ ProjectId: '{0B0E6A46-1111-4222-8333-944455556666}' }) };
  const opts = { folders: ['/p/A', '/p/B', '/p/none'], find: f => files[f.split('/').pop()] || null, read: f => bodies[f] };
  assert.equal(await findLocalProject('0b0e6a46-1111-4222-8333-944455556666', opts), files.B);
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
  await takeCommands(answer, deps).done;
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
  // close on a closed editor is refused.
  assert.equal((await runMachineCommand({ command: 'close', projectFile: file }, { ...deps, uefnRunning: async () => false })).note, 'UEFN is not open on this PC.');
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
  await takeCommands(answer, { hosted, uefnRunning: async () => false, find: async () => '/p/City/City.uefnproject', launch: async () => ({ ok: true }) }).done;
  const other = reports.find(r => r.org_id === 'org_b');
  assert.deepEqual([other.command_id, other.outcome], ['44444444-4444-4444-8444-444444444444', 'failed']);
  assert.equal(reports.filter(r => r.org_id === 'org_a').at(-1).outcome, 'done');
});

test('a command in the check-in runs only when this PC opts in with UEFN_MACHINE_COMMANDS=1', async () => {
  const hosted = { call: async () => ({ checked_in: 1, studios: [{ org_id: 'org_a', ok: true, command: { command_id: 'c', command: 'open', project_id: 'p' } }] }) };
  let taken = 0;
  const deps = { signedIn: async () => true, hosted, machineId: 'EROS', checkUefn: async () => false, superviseRelay: async () => ({ state: 'idle' }),
    takeLaunches: () => { taken += 1; return { state: 'started' }; } };
  const off = await presenceTick({ ...deps, env: {} });
  assert.equal(taken, 0);
  assert.equal(off.launch, undefined);
  const on = await presenceTick({ ...deps, env: { UEFN_MACHINE_COMMANDS: '1' } });
  assert.equal(taken, 1);
  assert.equal(on.launch, 'started');
});

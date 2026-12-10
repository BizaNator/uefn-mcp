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

import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEditorRuntimeProof, readEditorRuntime } from '../src/editor-execution-guard.js';
import { diagnoseEditorRelay } from '../scripts/editor-relay-doctor.mjs';

const client = { url: 'http://127.0.0.1:8010/mcp', instance: { processId: 42 } };
const privateFixture = {
  pid: 42,
  start_ticks: '639326664000000000',
  host_key: '7a9e8d13-72f6-42ac-8d51-af78ff280ffe',
};

test('the opt-in proof reads the same local guard without requesting identity material', async () => {
  const options = { platform: 'win32', run: async (_executable, args, probe) => {
    assert.equal(probe.timeout, 10_000);
    assert.equal(probe.env.UEFN_RELAY_PID, '42');
    assert.equal(probe.env.UEFN_RELAY_PORT, '8010');
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    assert.match(script, /result:verified'\s+exit 0\s+}\s+@\{pid/);
    return { stdout: probe.env.UEFN_RELAY_DIAG === '1'
      ? 'stage:local_host_identity\r\nresult:verified\r\n'
      : JSON.stringify(privateFixture) };
  } };
  assert.deepEqual(await checkEditorRuntimeProof(client, options), { status: 'verified' });
  assert.equal((await readEditorRuntime(client, 'uefn', options)).id,
    'cd708880ff6d93d9fa0d3637ddc18e50e999950767f918fba296ee3a02a3d7db');
  assert.deepEqual(await checkEditorRuntimeProof(client, { ...options, run: async () => ({ stdout: JSON.stringify(privateFixture) }) }),
    { status: 'probe_output_unverified' });
});

test('coarse probe stage and refusal survive an exception without echoing private inputs', async () => {
  const failed = (stdout, extra) => ({
    platform: 'win32',
    run: async () => { throw Object.assign(new Error('sensitive raw input'), { stdout, stderr: 'sensitive raw response', ...extra }); },
  });
  assert.deepEqual(await checkEditorRuntimeProof(client, failed('stage:listener_lookup\r\n', { killed: true, signal: 'SIGTERM' })),
    { status: 'probe_timed_out', stage: 'listener_lookup' });
  assert.deepEqual(await checkEditorRuntimeProof(client, failed('stage:local_host_identity\r\nrefused:host_identity_unverified\r\n')),
    { status: 'host_identity_unverified' });
  assert.deepEqual(await checkEditorRuntimeProof(client, failed('stage:sensitive raw input\r\nrefused:sensitive raw input')),
    { status: 'probe_read_failed', stage: 'windows_probe' });
  assert.equal(await readEditorRuntime(client, 'uefn', failed('result:verified', {})), null);
  assert.deepEqual(await checkEditorRuntimeProof({ ...client, url: 'https://example.invalid/secret' }), { status: 'invalid_loopback_endpoint' });
  assert.deepEqual(await checkEditorRuntimeProof({ ...client, instance: null }), { status: 'editor_pid_unavailable' });
});

test('the command only initializes the selected local client and redacts startup errors', async () => {
  let initializations = 0;
  const connected = {
    ...client,
    async connect() { initializations++; },
    async request() { assert.fail('The doctor should not invoke an editor tool'); },
  };
  assert.deepEqual(await diagnoseEditorRelay({
    platform: 'win32',
    makeClient: () => connected,
    checkProof: (instance) => {
      assert.equal(instance, connected);
      assert.equal(initializations, 1);
      return { status: 'verified' };
    },
  }), { status: 'verified' });
  assert.deepEqual(await diagnoseEditorRelay({
    platform: 'win32',
    makeClient: () => ({ async connect() { throw new Error('secret raw response'); } }),
  }), { status: 'editor_initialize_failed' });
});

test('Windows can report a missing process before reading any listener or host identity',
  { skip: process.platform !== 'win32' }, async () => {
    const missing = { ...client, instance: { processId: 2147483647 } };
    assert.deepEqual(await checkEditorRuntimeProof(missing), { status: 'probe_read_failed', stage: 'process_lookup' });
    assert.equal(await readEditorRuntime(missing, 'uefn'), null);
  });

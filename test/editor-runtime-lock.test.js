import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { readEditorPortRuntime, readEditorRuntime, withVerifiedEditorRuntime } from '../src/editor-execution-guard.js';
import { acquireEditorRuntimeMutex, activeEditorRuntime, withEditorRequestCancellation, withEditorRuntimeLock } from '../src/editor-runtime-lock.js';

const first = '1'.repeat(64);
const second = '2'.repeat(64);

test('verified loopback Epic and auxiliary transport aliases share a process generation', async () => {
  let start = '639280800000000000';
  let pid = 42;
  const options = {
    platform: 'win32',
    async run(_exe, _args, { env }) {
      assert.ok(['8010', '8765', '1962'].includes(env.UEFN_RELAY_PORT));
      return { stdout: JSON.stringify({ pid, start_ticks: start, host_key: '85cdfa47-718c-4947-99c7-d4012374ff30' }) };
    },
  };
  const client = { url: 'http://localhost:8010/mcp', instance: { processId: 42 } };
  const original = await readEditorRuntime(client, 'uefn', options);
  assert.ok(original?.id);
  assert.deepEqual(await readEditorPortRuntime('127.0.0.1', 8765, options), original);
  assert.deepEqual(await readEditorPortRuntime('::1', 1962, options), original);
  assert.equal(await readEditorPortRuntime('remote.example', 1962, options), null);
  assert.equal(await readEditorRuntime(client, 'unreal', options), null);
  start = '639280800000000001';
  assert.notEqual((await readEditorPortRuntime('localhost', 8765, options)).id, original.id);
  pid = 43;
  assert.equal(await readEditorRuntime(client, 'uefn', options), null);
});

test('waiters recheck runtime and nested context cannot outlive the held mutex', async () => {
  let current = first;
  let acquired = 0, released = 0;
  const acquire = async () => { acquired++; return async () => { released++; }; };
  const lock = (id, run) => withEditorRuntimeLock(id, run, { acquire });
  const read = async () => ({ id: current });
  let ran = false;
  await assert.rejects(withVerifiedEditorRuntime(read, () => { ran = true; }, {
    lock: (id, run) => lock(id, () => { current = second; return run(); }),
  }), /native_editor_identity_changed/);
  assert.equal(ran, false);
  let detached;
  let continueDetached;
  const held = new Promise(resolve => { continueDetached = resolve; });
  await lock(first, async () => {
    assert.equal(activeEditorRuntime(), first);
    assert.equal(await lock(first, () => 'nested'), 'nested');
    let reads = 0;
    assert.equal(await withVerifiedEditorRuntime(async () => { reads++; return { id: first }; }, () => 'auxiliary', { lock }), 'auxiliary');
    assert.equal(reads, 1);
    await assert.rejects(withVerifiedEditorRuntime(read, () => assert.fail('wrong transport'), { lock }), /native_editor_identity_changed/);
    await assert.rejects(lock(second, () => assert.fail('cross-runtime nesting')), /native_editor_identity_changed/);
    detached = held.then(() => lock(first, () => activeEditorRuntime()));
  });
  continueDetached();
  assert.equal(await detached, first);
  assert.equal(acquired, 3);
  assert.equal(released, 3);
});

const powershell = process.env.UEFN_POWERSHELL_TEST_EXECUTABLE || (process.platform === 'win32' ? 'powershell.exe' : '');
test('independent clients contend for one runtime mutex and another editor stays concurrent', {
  skip: !powershell && 'Set UEFN_POWERSHELL_TEST_EXECUTABLE to qualify the mutex helper off Windows.',
  timeout: 25_000,
}, async t => {
  const module = new URL('../src/editor-runtime-lock.js', import.meta.url).href;
  const code = `
    const { acquireEditorRuntimeMutex } = await import(process.argv[1]);
    console.log('waiting');
    const release = await acquireEditorRuntimeMutex(process.argv[2], {executable: process.argv[3], waitMs: 12000});
    console.log('effect-start');
    await new Promise(resolve => { process.stdin.resume(); process.stdin.once('end', resolve); });
    console.log('effect-end');
    await release();
  `;
  const start = id => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code, module, id, powershell], {
      stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    });
    const exit = once(child, 'exit');
    t.after(() => child.stdin.end());
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    return { child, line: async () => (await lines.next()).value, exit };
  };
  const runtime = randomBytes(32).toString('hex');
  const one = start(runtime);
  assert.equal(await one.line(), 'waiting');
  assert.equal(await one.line(), 'effect-start');
  const two = start(runtime);
  assert.equal(await two.line(), 'waiting');
  const waiting = two.line();
  const other = start(randomBytes(32).toString('hex'));
  assert.equal(await other.line(), 'waiting');
  assert.equal(await other.line(), 'effect-start');
  const controller = new AbortController();
  const canceled = withEditorRequestCancellation(controller.signal, () => withEditorRuntimeLock(runtime,
    () => assert.fail('canceled waiter reached an effect'),
    { acquire: (id, options) => acquireEditorRuntimeMutex(id, { ...options, executable: powershell }) }));
  controller.abort(new Error('fixture canceled while waiting'));
  await assert.rejects(canceled, /fixture canceled/);
  assert.equal(await Promise.race([waiting, Promise.resolve('still-waiting')]), 'still-waiting');
  other.child.stdin.end();
  assert.equal(await other.line(), 'effect-end');
  one.child.stdin.end();
  assert.equal(await one.line(), 'effect-end');
  assert.equal(await waiting, 'effect-start');
  two.child.stdin.end();
  assert.equal(await two.line(), 'effect-end');
  for (const holder of [one, two, other]) assert.deepEqual(await holder.exit, [0, null]);
});

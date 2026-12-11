import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { handoffPresence } from '../src/presence-handoff.js';
import { createPresenceSelfUpdate, preparePresenceUpdate } from '../src/presence-self-update.js';
import { startMachinePresence, takePresenceLock, transferPresenceLock, uefnRunning } from '../src/machine-presence.js';

test('presence parks before updating, and rollback resumes the old resident after startup failure', async () => {
  const history = [];
  let idle = false;
  const now = 1_000;
  const tick = createPresenceSelfUpdate({
    env: {}, clock: () => now, debounceMs: 30,
    park: async () => { history.push('park'); return idle; },
    resume: () => history.push('resume'),
    check: async () => {
      history.push('prepare');
      return {
        async apply() { history.push('apply'); },
        async abort() { history.push('rollback'); },
      };
    },
    restart: async () => { history.push('restart'); throw new Error('standby failed'); },
  });
  assert.equal((await tick()).state, 'waiting_idle');
  assert.deepEqual(history, ['park']);
  idle = true;
  assert.equal((await tick()).state, 'failed');
  assert.deepEqual(history, ['park', 'park', 'prepare', 'apply', 'restart', 'rollback', 'resume']);
  assert.equal((await tick()).state, 'debounced');
});

test('editor activity appearing during prepare prevents all publication', async () => {
  const history = [];
  const tick = createPresenceSelfUpdate({
    env: {}, park: async () => true, recheck: async () => false,
    resume: () => history.push('resumed'),
    check: async () => ({
      apply: () => assert.fail('cannot publish while busy'),
      abort: async () => history.push('discarded'),
    }),
    restart: () => assert.fail('cannot restart while busy'),
  });
  assert.equal((await tick()).state, 'waiting_idle');
  assert.deepEqual(history, ['discarded', 'resumed']);
});

test('all explicit opt-outs avoid even entering the update check', async () => {
  for (const env of [
    { UEFN_MCP_AUTO_UPDATE: '0' }, { UEFN_MCP_AUTO_UPDATE: ' FALSE ' }, { UEFN_MCP_AUTO_UPDATE: 'off' },
    { UEFN_MCP_AUTO_UPDATE: 'no' }, { UEFN_MACHINE_PRESENCE: '0' }, { UEFN_MACHINE_TRAY: 'app' },
  ]) {
    const fail = () => assert.fail('opt-out must prevent all update work');
    const tick = createPresenceSelfUpdate({ env, park: fail, check: fail, restart: fail, resume: fail });
    assert.equal((await tick()).state, 'disabled');
    assert.equal(preparePresenceUpdate('unread', { platform: 'win32', env, run: fail, nodeSpawn: fail }), null);
  }
});

test('an unknown or occupied editor census fails closed without depending on UI language', async () => {
  const probe = (error, text) => uefnRunning({ platform: 'win32', failClosed: true, run: (_, args, options, done) => {
    assert.deepEqual(args, ['/NH', '/FO', 'CSV']);
    done(error, text);
  } });
  assert.equal(await probe(new Error('access denied'), ''), true);
  assert.equal(await probe(null, 'unknown output'), true);
  assert.equal(await probe(null, '"explorer.exe","12","Console","1","1,000 K"\r\n'), false);
  assert.equal(await probe(null, '"UnrealEditorFortnite-Win64-Shipping.exe","72","Console","2","1,000 K"\r\n'), true);
});

test('presence lock moves directly between owners and rejects a racing third resident', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'presence-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'presence.lock');
  const options = { path, isAlive: () => true };
  assert.equal(takePresenceLock({ ...options, pid: 100 }), true);
  assert.equal(transferPresenceLock(999, 101, options), false);
  assert.equal(transferPresenceLock(100, 101, options), true);
  assert.equal(takePresenceLock({ ...options, pid: 102 }), false);
  assert.equal(takePresenceLock({ ...options, pid: 101 }), true);
  assert.equal(transferPresenceLock(101, 100, options), true);
  assert.equal(await readFile(path, 'utf8'), '100');
});

test('a clean canonical Git update uses the checked revision and can roll back after a failed restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'presence-git-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = join(dir, 'upstream');
  const client = join(dir, 'client');
  const run = promisify(execFile);
  const git = (...args) => run('git', args);
  await git('init', '-q', '-b', 'main', origin);
  await git('-C', origin, 'config', 'user.name', 'Fixture');
  await git('-C', origin, 'config', 'user.email', 'fixture@example.test');
  await writeFile(join(origin, 'package-lock.json'), '{"version":"1.0.0","packages":{"":{"version":"1.0.0"}}}');
  await writeFile(join(origin, 'index.js'), 'old');
  await git('-C', origin, 'add', '.');
  await git('-C', origin, 'commit', '-qm', 'old');
  await git('clone', '-q', origin, client);
  await mkdir(join(client, 'node_modules'));
  await writeFile(join(client, 'hosted-mcp-oauth.json'), 'local-session');
  await git('-C', client, 'remote', 'set-url', 'origin', 'https://github.com/BizaNator/uefn-mcp.git');
  await writeFile(join(origin, 'package-lock.json'), '{"version":"1.0.1","packages":{"":{"version":"1.0.1"}}}');
  await writeFile(join(origin, 'index.js'), 'new');
  await git('-C', origin, 'commit', '-qam', 'new');
  let fetches = 0;
  const offline = (bin, args, opts) => {
    if (args[0] !== 'fetch') return run(bin, args, opts);
    fetches++;
    return run(bin, ['fetch', origin, ...args.slice(2)], opts);
  };
  const prepare = () => preparePresenceUpdate(client, { platform: 'win32', env: {}, run: offline });
  const tx = await prepare();
  assert.ok(tx);
  assert.equal(await readFile(join(client, 'index.js'), 'utf8'), 'old');
  await tx.apply();
  assert.equal(await readFile(join(client, 'index.js'), 'utf8'), 'new');
  await tx.abort();
  assert.equal(await readFile(join(client, 'index.js'), 'utf8'), 'old');
  assert.equal(await readFile(join(client, 'hosted-mcp-oauth.json'), 'utf8'), 'local-session');
  await git('-C', client, 'remote', 'set-url', 'origin', 'https://example.test/custom.git');
  assert.equal(await prepare(), null);
  assert.equal(fetches, 1);
});


test('a real standby subprocess acknowledges its lock, and a failed standby returns it to the old process', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'presence-handoff-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'presence.lock');
  const script = join(dir, 'standby.mjs');
  await writeFile(script, `
    import { existsSync, readFileSync } from 'node:fs';
    import { join } from 'node:path';
    process.once('message', message => {
      if (message !== 'take' || readFileSync(process.argv[2],'utf8') !== String(process.pid)) process.exit(2);
      if (process.argv[4] === 'fail') process.exit(3);
      process.send('owned');
      const timer = setInterval(() => {
        if (!existsSync(join(process.argv[3],'activate'))) return;
        clearInterval(timer);
        process.send('activated');
        process.disconnect();
      }, 25);
    });
    process.send('ready');
  `);
  const old = process.pid;
  assert.equal(takePresenceLock({ path, pid: old }), true);
  for (const mode of ['fail','okay']) {
    const exchange = join(dir, mode);
    await mkdir(exchange);
    const child = fork(script, [path, exchange, mode], { execArgv: [], stdio: ['ignore','ignore','ignore','ipc'] });
    let stopped = false;
    let committed = false;
    const handoff = handoffPresence({
      child, pid: old, idle: async () => true, transfer: (from,to) => transferPresenceLock(from,to,{path}),
      log: () => {}, stop: () => { stopped = true; },
      transaction: {
        exchange,
        async commit() { committed = true; await writeFile(join(exchange,'activate'),''); },
        async finish() {},
      },
    });
    if (mode === 'fail') {
      await assert.rejects(handoff, /disconnected/);
      assert.equal(await readFile(path,'utf8'), String(old));
      assert.equal(committed, false);
      assert.equal(stopped, false);
    } else {
      await handoff;
      assert.equal(await readFile(path,'utf8'), String(child.pid));
      assert.equal(committed, true);
      assert.equal(stopped, true);
    }
  }
});

test('the running presence gate waits for detached receipt reporting and prevents new heartbeats while parked', async t => {
  let report;
  const done = new Promise(resolve => { report = resolve; });
  let ticks = 0;
  const stop = await startMachinePresence({
    env: {}, tray: false, intervalMs: 20, checkUefn: async () => false, confirmEditorClosed: async () => true,
    lock: { take: () => true, release() {} }, signedIn: async () => true,
    receipts: { pending: () => [] }, log() {},
    hosted: { async call() { ticks++; return { studios: [] }; } },
    takeLaunches: () => ticks === 1 ? { state: 'replayed', done } : null,
  });
  t.after(stop);
  assert.equal(await stop.parkForUpdate(), false);
  report();
  // Let the already settled receipt release the update guard without starting another check-in.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await stop.parkForUpdate(), true);
  const parked = ticks;
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(ticks, parked);
  stop.resumeAfterUpdate();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.ok(ticks > parked);
});

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { win32 } from 'node:path';
import { loreExe, runLore } from '../src/lore-cli.js';

const island = 'C:\\Projects\\Island';
const cli = 'C:\\Tools\\Lore\\lore.exe';
const fileLookup = {
  read: () => '{}',
  resolve(path) {
    if ([cli, win32.join(island, 'lore.exe')].includes(path)) return path;
    throw new Error('Missing');
  },
};

test('resolves an installed Lore executable outside the working copy', () => {
  assert.equal(loreExe(island, { PATH: '.;;' + island }, fileLookup), null);
  assert.equal(loreExe(island, { PATH: island + ';C:\\Tools\\Lore' }, fileLookup), cli);
  assert.equal(loreExe(island, { UEFN_LORE: 'lore.exe' }, fileLookup), null);
  assert.equal(loreExe(island, { UEFN_LORE: cli }, fileLookup), cli);
  assert.equal(loreExe(island, { UEFN_LORE: cli }, { ...fileLookup, resolve: () => win32.join(island, 'lore.exe') }), null);
});

const clean = { repo_id: 'fixture-repo', branch: 'main', revision: 'fixture-head', changes: [], ahead: 0, behind: 1 };

function fakeLore({ tree = clean, statusCode = 0, syncCode = 0, oversize = false, holdSync = false } = {}) {
  const calls = [];
  let syncChild;
  let signalled;
  const signal = new Promise(resolve => { signalled = resolve; });
  const deps = {
    resolveIsland: () => island,
    findExe: () => cli,
    spawn(exe, args, options) {
      assert.equal(exe, cli);
      assert.equal(options.cwd, island);
      calls.push(args);
      const child = new EventEmitter();
      child.kill = () => { signalled(); return true; };
      if (args[0] === 'status') {
        assert.deepEqual(options.stdio, ['ignore', 'pipe', 'ignore']);
        child.stdout = new EventEmitter();
        queueMicrotask(() => {
          child.stdout.emit('data', oversize ? Buffer.alloc(256 * 1024 + 1) : Buffer.from(JSON.stringify(tree)));
          child.emit('close', statusCode);
        });
      } else {
        assert.equal(options.stdio, 'ignore');
        syncChild = child;
        if (!holdSync) queueMicrotask(() => child.emit('close', syncCode));
      }
      return child;
    },
  };
  return { calls, deps, signal, finishSync: code => syncChild.emit('close', code) };
}

test('runs only the published status and ordinary sync verbs for a clean repository', async () => {
  for (const tree of [clean, { ...clean, ahead: 2, behind: 0 }]) {
    const fake = fakeLore({ tree });
    assert.deepEqual(await runLore(['sync'], { cwd: island }, fake.deps), { ok: true });
    assert.deepEqual(fake.calls, [['status', '--json'], ['sync']]);
  }
  const fake = fakeLore();
  assert.equal((await runLore(['revision', 'restore'], { cwd: island }, fake.deps)).ok, false);
  assert.deepEqual(fake.calls, []);
});

test('blocked, incompatible, or oversized status never runs sync or reports file paths', async () => {
  const privatePath = 'C:\\private\\file';
  for (const fields of [
    { tree: { ...clean, changes: [{ path: privatePath, kind: 'modified', staged: true }] } },
    { tree: { ...clean, changes: [{ path: privatePath, kind: 'untracked', staged: false }] } },
    { tree: { ...clean, ahead: 1, behind: 1 } },
    { tree: { changes: [] } },
    { statusCode: 1 },
    { oversize: true },
  ]) {
    const fake = fakeLore(fields);
    const result = await runLore(['sync'], { cwd: island }, fake.deps);
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.error, /private/);
    assert.deepEqual(fake.calls, [['status', '--json']]);
  }
});

test('an editor that opens during status verification stops before sync', async () => {
  const fake = fakeLore();
  const result = await runLore(['sync'], { cwd: island, beforeSync: async () => false }, fake.deps);
  assert.deepEqual(result, { ok: false, error: 'UEFN is still open, so nothing was synced.' });
  assert.deepEqual(fake.calls, [['status', '--json']]);
});

test('a timeout retains the machine command until the child exits', async () => {
  const fake = fakeLore({ holdSync: true });
  let settled = false;
  const result = runLore(['sync'], { cwd: island, timeoutMs: 5 }, fake.deps).then(value => { settled = true; return value; });
  await fake.signal;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  fake.finishSync(0);
  assert.deepEqual(await result, { ok: false, error: 'Lore sync timed out.' });
  assert.deepEqual(fake.calls, [['status', '--json'], ['sync']]);
});

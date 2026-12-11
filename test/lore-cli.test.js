import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { join, win32 } from 'node:path';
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

const statusArgs = ['--json', '--dry-run', 'status', '--scan'];
const zero = '0'.repeat(64);
const revision = { repository: 'fixture-repo', branchName: 'main', revisionMerged: zero, isLocalAhead: 0, isRemoteAhead: 1 };
const summary = { adds: 0, deletes: 0, modifies: 0, moves: 0, copies: 0 };
const event = (tagName, data) => JSON.stringify({ tagName, data });
const successful = event('complete', { status: 0 });
const scan = ({ refs = revision, counts = summary, files = [], complete = successful } = {}) => [
  event('repositoryStatusRevision', refs), ...files.map(file => event('repositoryStatusFile', file)),
  event('repositoryStatusSummary', counts), complete,
].join('\n');
const clean = scan();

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
      if (args.includes('status')) {
        assert.deepEqual(options.stdio, ['ignore', 'pipe', 'ignore']);
        child.stdout = new EventEmitter();
        queueMicrotask(() => {
          child.stdout.emit('data', oversize ? Buffer.alloc(256 * 1024 + 1) : Buffer.from(tree));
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
  for (const tree of [clean, scan({ refs: { ...revision, isLocalAhead: 1, isRemoteAhead: 0 } })]) {
    const fake = fakeLore({ tree });
    assert.deepEqual(await runLore(['sync'], { cwd: island }, fake.deps), { ok: true });
    assert.deepEqual(fake.calls, [statusArgs, ['sync']]);
  }
  const fake = fakeLore();
  assert.equal((await runLore(['revision', 'restore'], { cwd: island }, fake.deps)).ok, false);
  assert.deepEqual(fake.calls, []);
});

test('blocked, incompatible, or oversized status never runs sync or reports file paths', async () => {
  const privatePath = 'C:\\private\\file';
  for (const fields of [
    { tree: scan({ files: [{ path: privatePath, action: 'keep', flagStaged: true }] }) },
    { tree: scan({ files: [{ path: privatePath, action: 'add', flagDirty: true }], counts: { ...summary, adds: 1 } }) },
    { tree: scan({ counts: { ...summary, deletes: 1 } }) },
    { tree: scan({ refs: { ...revision, isLocalAhead: 1 } }) },
    { tree: scan({ refs: { ...revision, revisionMerged: 'f'.repeat(64) } }) },
    { tree: scan({ complete: '' }) },
    { tree: '[\"unexpected\"]' },
    { statusCode: 1 },
    { oversize: true },
  ]) {
    const fake = fakeLore(fields);
    const result = await runLore(['sync'], { cwd: island }, fake.deps);
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.error, /private/);
    assert.deepEqual(fake.calls, [statusArgs]);
  }
});

test('an editor that opens during status verification stops before sync', async () => {
  const fake = fakeLore();
  const result = await runLore(['sync'], { cwd: island, beforeSync: async () => false }, fake.deps);
  assert.deepEqual(result, { ok: false, error: 'UEFN is still open, so nothing was synced.' });
  assert.deepEqual(fake.calls, [statusArgs]);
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
  assert.deepEqual(fake.calls, [statusArgs, ['sync']]);
});


test('official Epic CLI status receipts match the production guard', {
  skip: !process.env.UEFN_MCP_LORE_FIXTURES,
}, async () => {
  const dir = process.env.UEFN_MCP_LORE_FIXTURES;
  for (const [name, ok] of [['clean', true], ['dirty', false]]) {
    const output = readFileSync(join(dir, name + '.ndjson'), 'utf8');
    const fake = fakeLore({ tree: output });
    const response = await runLore(['sync'], { cwd: island }, fake.deps);
    assert.equal(response.ok, ok);
    assert.deepEqual(fake.calls, ok ? [statusArgs, ['sync']] : [statusArgs]);
  }
});

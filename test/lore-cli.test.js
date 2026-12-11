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

test('a timeout retains the machine command until the child exits', async () => {
  const child = new EventEmitter();
  let signalDelivered;
  const signalled = new Promise(resolve => { signalDelivered = resolve; });
  child.kill = () => { signalDelivered(); return true; };
  let settled = false;
  const result = runLore(['sync'], { cwd: island, timeoutMs: 5 }, {
    resolveIsland: () => island,
    findExe: () => cli,
    spawn(exe, args, options) {
      assert.equal(exe, cli);
      assert.deepEqual(args, ['sync']);
      assert.equal(options.cwd, island);
      assert.equal(options.stdio, 'ignore');
      return child;
    },
  }).then(value => { settled = true; return value; });
  await signalled;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  child.emit('close', 0);
  assert.deepEqual(await result, { ok: false, error: 'Lore sync timed out.' });
});

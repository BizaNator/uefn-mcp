import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, utimes, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireRecorderLock, processAlive } from '../src/recorder-lock.js';

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'uefn-recorder-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const everyoneAlive = () => true;

test('a second client is refused while the first holds the recorder, and gets it after release', async (t) => {
  const root = await folder(t);
  const first = await acquireRecorderLock(root, { op: 'stop_recording', pid: 101, alive: everyoneAlive });
  assert.equal(first.ok, true);
  const second = await acquireRecorderLock(root, { op: 'start_recording', pid: 202, alive: everyoneAlive });
  assert.equal(second.ok, false);
  assert.equal(second.holder.pid, 101);
  assert.equal(second.holder.op, 'stop_recording');
  // The same process is refused too: one recorder change at a time.
  assert.equal((await acquireRecorderLock(root, { op: 'start_recording', pid: 101, alive: everyoneAlive })).ok, false);
  await first.release();
  const third = await acquireRecorderLock(root, { op: 'start_recording', pid: 202, alive: everyoneAlive });
  assert.equal(third.ok, true);
  assert.equal(third.generation, first.generation + 1);
});

test('a holder that is gone is passed over, and its file is left in place', async (t) => {
  const root = await folder(t);
  const crashed = await acquireRecorderLock(root, { op: 'stop_recording', pid: 101, alive: everyoneAlive });
  assert.equal(crashed.ok, true);
  const before = await readFile(join(root, 'locks', 'g0000000001.lock'), 'utf8');
  const next = await acquireRecorderLock(root, { op: 'start_recording', pid: 202, alive: pid => pid !== 101 });
  assert.equal(next.ok, true);
  assert.equal(next.generation, 2);
  assert.equal(await readFile(join(root, 'locks', 'g0000000001.lock'), 'utf8'), before);
});

test('a lock file still being written counts as held, and one left empty for 30 s does not', async (t) => {
  const root = await folder(t);
  await mkdir(join(root, 'locks'), { recursive: true });
  const empty = join(root, 'locks', 'g0000000001.lock');
  await writeFile(empty, '');
  const fresh = await acquireRecorderLock(root, { op: 'start_recording', pid: 202, alive: everyoneAlive });
  assert.equal(fresh.ok, false);
  assert.equal(fresh.holder.pid, null);
  const old = new Date(Date.now() - 60_000);
  await utimes(empty, old, old);
  const taken = await acquireRecorderLock(root, { op: 'start_recording', pid: 202, alive: everyoneAlive });
  assert.equal(taken.ok, true);
  assert.equal(taken.generation, 2);
});

test('callers racing for the recorder never hold it at the same time, and old numbers are pruned', async (t) => {
  const root = await folder(t);
  let holding = 0;
  let most = 0;
  let turns = 0;
  const worker = async pid => {
    for (let done = 0; done < 25;) {
      const lock = await acquireRecorderLock(root, { op: 'stop_recording', pid, alive: everyoneAlive });
      if (!lock.ok) { await new Promise(r => setImmediate(r)); continue; }
      holding++;
      most = Math.max(most, holding);
      await new Promise(r => setImmediate(r));
      holding--;
      turns++;
      done++;
      await lock.release();
    }
  };
  await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(n => worker(1000 + n)));
  assert.equal(most, 1);
  assert.equal(turns, 200);
  const left = (await readdir(join(root, 'locks'))).filter(name => name.endsWith('.lock'));
  assert.ok(left.length <= 21, `${left.length} lock files kept`);
});

test('a caller whose number is passed while it writes steps back and does not hold the lock', async (t) => {
  const root = await folder(t);
  const dir = join(root, 'locks');
  let raced = false;
  // Between this caller's listing and its create, another caller takes a higher number (as after pruning, when a late
  // caller writes a number that was freed long ago).
  const late = await acquireRecorderLock(root, {
    op: 'start_recording', pid: 202, alive: everyoneAlive,
    beforeCreate: async mine => {
      if (raced) return;
      raced = true;
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `g${String(mine + 5).padStart(10, '0')}.lock`), JSON.stringify({ pid: 101, op: 'stop_recording' }));
    },
  });
  assert.equal(late.ok, false);
  assert.equal(late.holder.pid, 101);
  // Its own number is marked finished, so it never blocks anyone.
  const names = await readdir(dir);
  assert.ok(names.includes('g0000000001.lock') && names.includes('g0000000001.done'), names.join(','));
});

test('process liveness reads this process as alive and a bad id as gone', () => {
  assert.equal(processAlive(process.pid), true);
  assert.equal(processAlive(0), false);
  assert.equal(processAlive(null), false);
});

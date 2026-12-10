// Shared local clock identity (VISL-564): single-winner host_id initialization.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { hostId, hostClockIdentity, hostIdFile } from '../src/host-clock.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let directory;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'host-clock-')); });
after(async () => { await rm(directory, { recursive: true, force: true }); });
const fresh = () => ({ UEFN_RECORDER_DIR: join(directory, `rec-${Math.random().toString(16).slice(2)}`) });

test('overlapping first-run calls in an empty recorder folder all return the one persisted id', async () => {
  for (let round = 0; round < 5; round++) {
    const env = fresh();
    const ids = await Promise.all(Array.from({ length: 16 }, () => hostId({ env })));
    const persisted = (await readFile(hostIdFile(env), 'utf8')).trim();
    assert.match(persisted, /^[a-f0-9]{32}$/);
    assert.deepEqual(new Set(ids), new Set([persisted]), `round ${round}`);
    assert.deepEqual(await readdir(env.UEFN_RECORDER_DIR), ['host-id'], 'no temp files left');
  }
});

test('overlapping hostClockIdentity calls agree too', async () => {
  const env = fresh();
  const clocks = await Promise.all(Array.from({ length: 8 }, () => hostClockIdentity({ env })));
  const persisted = (await readFile(hostIdFile(env), 'utf8')).trim();
  assert.ok(clocks.every(c => c.host_id === persisted && c.clock_id === `hrtime_ns:${persisted}`));
});

test('separate processes racing on an empty folder converge on one id', async () => {
  const env = fresh();
  const script = `import { hostId } from ${JSON.stringify(pathToFileURL(join(ROOT, 'src', 'host-clock.js')).href)}; process.stdout.write(await hostId({ env: { UEFN_RECORDER_DIR: process.env.DIR } }));`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { PATH: process.env.PATH, DIR: env.UEFN_RECORDER_DIR } });
    let out = ''; child.stdout.on('data', d => { out += d; }); child.on('error', reject);
    child.on('close', code => (code === 0 ? resolve(out.trim()) : reject(new Error(`exit ${code}`))));
  });
  const ids = await Promise.all(Array.from({ length: 6 }, run));
  const persisted = (await readFile(hostIdFile(env), 'utf8')).trim();
  assert.deepEqual(new Set(ids), new Set([persisted]));
});

test('an existing id (e.g. written by the recorder) is kept; a malformed file is replaced and read back', async () => {
  const env = fresh();
  await mkdir(env.UEFN_RECORDER_DIR, { recursive: true });
  await writeFile(hostIdFile(env), `${'a'.repeat(32)}\n`);
  assert.equal(await hostId({ env }), 'a'.repeat(32));
  await writeFile(hostIdFile(env), 'not-an-id\n');
  const id = await hostId({ env });
  assert.match(id, /^[a-f0-9]{32}$/);
  assert.equal((await readFile(hostIdFile(env), 'utf8')).trim(), id);
  assert.deepEqual(await readdir(env.UEFN_RECORDER_DIR), ['host-id']);
});

test('overlapping calls on an existing empty or partial host-id file repair it once and all return that id', async () => {
  for (const [content, rounds] of [['', 20], ['3f2a', 10], ['\n', 5]]) {
    for (let round = 0; round < rounds; round++) {
      const env = fresh();
      await mkdir(env.UEFN_RECORDER_DIR, { recursive: true });
      await writeFile(hostIdFile(env), content);
      const ids = await Promise.all(Array.from({ length: 16 }, () => hostId({ env })));
      const persisted = (await readFile(hostIdFile(env), 'utf8')).trim();
      assert.match(persisted, /^[a-f0-9]{32}$/);
      assert.deepEqual(new Set(ids), new Set([persisted]), `${JSON.stringify(content)} round ${round}`);
      assert.deepEqual(await readdir(env.UEFN_RECORDER_DIR), ['host-id'], 'no lock or temp files left');
    }
  }
});

test('separate processes racing on an existing empty host-id file converge on one id', async () => {
  const env = fresh();
  await mkdir(env.UEFN_RECORDER_DIR, { recursive: true });
  await writeFile(hostIdFile(env), '');
  const script = `import { hostId } from ${JSON.stringify(pathToFileURL(join(ROOT, 'src', 'host-clock.js')).href)}; process.stdout.write(await hostId({ env: { UEFN_RECORDER_DIR: process.env.DIR } }));`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { PATH: process.env.PATH, DIR: env.UEFN_RECORDER_DIR } });
    let out = ''; child.stdout.on('data', d => { out += d; }); child.on('error', reject);
    child.on('close', code => (code === 0 ? resolve(out.trim()) : reject(new Error(`exit ${code}`))));
  });
  const ids = await Promise.all(Array.from({ length: 6 }, run));
  const persisted = (await readFile(hostIdFile(env), 'utf8')).trim();
  assert.deepEqual(new Set(ids), new Set([persisted]));
  assert.deepEqual(await readdir(env.UEFN_RECORDER_DIR), ['host-id']);
});

test('a repair lock left behind is never taken over: a valid id is still read, a damaged one is a clear error', async () => {
  const env = fresh();
  await mkdir(env.UEFN_RECORDER_DIR, { recursive: true });
  const lock = `${hostIdFile(env)}.repair`;
  await writeFile(lock, '4242 2026-12-10T00:00:00.000Z\n');
  await writeFile(hostIdFile(env), `${'b'.repeat(32)}\n`);
  assert.equal(await hostId({ env }), 'b'.repeat(32));
  await writeFile(hostIdFile(env), '');
  await assert.rejects(hostId({ env }), error => error.code === 'host_id_repair_locked' && error.message.includes(lock));
  assert.equal(await readFile(hostIdFile(env), 'utf8'), '', 'the damaged file is left for the person to see');
  assert.deepEqual((await readdir(env.UEFN_RECORDER_DIR)).sort(), ['host-id', 'host-id.repair']);
});

test('under the test runner without an explicit folder nothing is written; the id is one per process', async () => {
  const env = { NODE_TEST_CONTEXT: 'child', LOCALAPPDATA: join(directory, 'should-not-exist') };
  const [a, b] = await Promise.all([hostId({ env }), hostId({ env })]);
  assert.equal(a, b);
  await assert.rejects(readdir(join(directory, 'should-not-exist')), /ENOENT/);
});

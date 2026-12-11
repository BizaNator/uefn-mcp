/**
 * One recorder change at a time across every client that shares a recorder folder.
 *
 * Two agents on one PC each run their own client process, and both drive the same private recorder. A flag in one
 * process cannot stop the other process, so start and stop take this lock, kept as files in <recorder>/locks.
 *
 * Each holder writes the next numbered file, g<N>.lock, with the exclusive-create flag, so exactly one caller gets a
 * number. It may only do that when the file before it is finished (g<N-1>.done) or its holder process is gone. Nothing
 * that a living holder wrote is ever deleted or replaced, so a crashed holder is passed over by numbering past it, not by
 * taking its file away. Old numbers are pruned far behind the current one, and a caller that lands on a pruned number
 * sees a higher one when it checks again and steps back.
 */
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const NAME = /^g(\d{10})\.(lock|done)$/;
const KEEP = 20;
// A lock file is written in two steps (create, then content). One still empty after this long had a holder that died.
const UNWRITTEN_MS = 30_000;

const fileName = (generation, kind) => `g${String(generation).padStart(10, '0')}.${kind}`;

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err?.code === 'EPERM'; }
}

async function generations(dir) {
  const names = await readdir(dir).catch(err => (err?.code === 'ENOENT' ? [] : Promise.reject(err)));
  const locks = new Set();
  const done = new Set();
  for (const name of names) {
    const match = NAME.exec(name);
    if (!match) continue;
    (match[2] === 'lock' ? locks : done).add(Number(match[1]));
  }
  return { locks, done, top: Math.max(0, ...locks) };
}

/** Who holds a generation, or null when it is finished or its holder is gone. */
async function holderOf(dir, generation, done, alive, now) {
  if (done.has(generation)) return null;
  const path = join(dir, fileName(generation, 'lock'));
  let holder = null;
  try { holder = JSON.parse(await readFile(path, 'utf8')); } catch { holder = null; }
  if (!holder || !Number.isInteger(holder.pid)) {
    const written = await stat(path).then(info => info.mtimeMs, () => null);
    if (written === null) return null;
    return now() - written < UNWRITTEN_MS ? { pid: null, op: 'unknown', since: new Date(written).toISOString() } : null;
  }
  return alive(holder.pid) ? holder : null;
}

/**
 * Take the lock for one recorder change. Returns { ok: true, release } or { ok: false, holder }.
 * pid is this client's process id; alive(pid) says whether a process still runs.
 */
export async function acquireRecorderLock(root, { op, pid = process.pid, alive = processAlive, now = Date.now, beforeCreate } = {}) {
  const dir = join(root, 'locks');
  await mkdir(dir, { recursive: true });
  const token = randomUUID();
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = await generations(dir);
    const holder = before.top > 0 ? await holderOf(dir, before.top, before.done, alive, now) : null;
    if (holder) return { ok: false, holder: { pid: holder.pid ?? null, op: holder.op ?? null, since: holder.at ?? holder.since ?? null } };
    const mine = before.top + 1;
    // Tests use this to let another caller move ahead between the listing and the create.
    await beforeCreate?.(mine);
    try {
      await writeFile(join(dir, fileName(mine, 'lock')), JSON.stringify({ pid, op, token, at: new Date(now()).toISOString() }), { flag: 'wx' });
    } catch (err) {
      if (err?.code === 'EEXIST') continue;
      throw err;
    }
    const release = async () => {
      await writeFile(join(dir, fileName(mine, 'done')), '', { flag: 'wx' }).catch(err => (err?.code === 'EEXIST' ? null : Promise.reject(err)));
    };
    // A number pruned behind the current one can be created again. The caller holds the lock only when its number is
    // still the highest one.
    const after = await generations(dir);
    if (after.top !== mine) {
      await release();
      continue;
    }
    for (const generation of [...after.locks, ...after.done]) {
      if (generation > mine - KEEP) continue;
      for (const kind of ['lock', 'done']) await unlink(join(dir, fileName(generation, kind))).catch(() => {});
    }
    return { ok: true, generation: mine, release };
  }
  const latest = await generations(dir);
  const holder = latest.top > 0 ? await holderOf(dir, latest.top, latest.done, alive, now) : null;
  return { ok: false, holder: holder ? { pid: holder.pid ?? null, op: holder.op ?? null, since: holder.at ?? holder.since ?? null } : null };
}

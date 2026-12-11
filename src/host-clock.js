// One shared local clock identity for every timeline writer on this host (VISL-564).
//
// Same derivation as the recorder (#249 src/portable-recorder.js clockIdentity): host_id is a random
// 32-hex id kept in the recorder folder's `host-id` file (UEFN_RECORDER_DIR, else
// %LOCALAPPDATA%\uefn-mcp\recorder), never a machine or user name; monotonic readings are
// process.hrtime.bigint() nanoseconds (system monotonic since boot); monotonic_zero_utc is
// UTC minus the monotonic reading. The runner and the recorder run in the same client process, so
// their readings are on one clock. Two readings compare when host_id matches and the
// monotonic_zero_utc values agree within CLOCK_ZERO_TOLERANCE_MS (a reboot moves it by far more).
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, link, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CLOCK_ZERO_TOLERANCE_MS = 2000;
export const hrtimeNs = () => process.hrtime.bigint();

export function hostIdFile(env = process.env, home = homedir()) {
  const root = env.UEFN_RECORDER_DIR || join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'uefn-mcp', 'recorder');
  return join(root, 'host-id');
}

const HOST_ID_RE = /^[a-f0-9]{32}$/;
const readHostId = async file => String(await readFile(file, 'utf8').catch(() => '')).trim();
let processHostId = null;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Wait briefly for another writer's id to appear: a 'wx' write is visible before its content is. */
async function settled(file, tries) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const value = await readHostId(file);
    if (HOST_ID_RE.test(value)) return value;
    await pause(10);
  }
  return null;
}

/**
 * Repair of an existing malformed file, single-winner: only the caller that creates host-id.repair
 * exclusively may replace host-id, and it does so only when host-id is still malformed under that
 * lock. A valid id is never replaced, so every caller returns the same one. A lock left by a repair
 * that did not finish is not taken over (two takers could both replace the file): the caller gets
 * host_id_repair_locked instead.
 */
async function repair(file, dir, candidate) {
  const lock = `${file}.repair`;
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await readHostId(file);
    if (HOST_ID_RE.test(value)) return value;
    let held = false;
    try {
      await writeFile(lock, `${process.pid} ${new Date().toISOString()}\n`, { encoding: 'utf8', flag: 'wx' });
      held = true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    if (held) {
      const temp = join(dir, `host-id.${randomBytes(8).toString('hex')}.tmp`);
      try {
        const again = await readHostId(file);
        if (HOST_ID_RE.test(again)) return again;
        await writeFile(temp, `${candidate}\n`, { encoding: 'utf8', flag: 'wx' });
        await rename(temp, file);
        const persisted = await readHostId(file);
        if (!HOST_ID_RE.test(persisted)) throw new Error('host_id_unreadable');
        return persisted;
      } finally {
        await rm(temp, { force: true });
        await rm(lock, { force: true });
      }
    }
    await pause(10);
  }
  throw Object.assign(new Error(`host_id_repair_locked: the recorder's host-id file is damaged and another repair did not finish. Close other UEFN MCP clients on this PC, delete ${lock}, and try again.`), { code: 'host_id_repair_locked' });
}

/**
 * Single-winner initialization: the candidate id is written to a private temp file, then linked to
 * host-id, which fails with EEXIST when another writer won; every caller then returns the persisted
 * value. A link publishes the complete file at once, so a reader never sees a partial id. An
 * existing file that stays malformed is repaired by repair(), also single-winner.
 */
export async function hostId({ env = process.env, home = homedir() } = {}) {
  const file = hostIdFile(env, home);
  const existing = await readHostId(file);
  if (HOST_ID_RE.test(existing)) return existing;
  // Under the node test runner, only an explicit UEFN_RECORDER_DIR is written (no files in the
  // developer's real profile); the id is then one per process.
  if (env.NODE_TEST_CONTEXT && !env.UEFN_RECORDER_DIR) return (processHostId ||= randomBytes(16).toString('hex'));
  const dir = join(file, '..');
  await mkdir(dir, { recursive: true });
  const candidate = randomBytes(16).toString('hex');
  const temp = join(dir, `host-id.${randomBytes(8).toString('hex')}.tmp`);
  await writeFile(temp, `${candidate}\n`, { encoding: 'utf8', flag: 'wx' });
  try {
    try {
      await link(temp, file);
    } catch (error) {
      if (error?.code === 'EEXIST') {
        return (await settled(file, 20)) ?? await repair(file, dir, candidate);
      }
      if (['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS'].includes(error?.code)) {
        // No hard links on this volume: exclusive create (writers race on 'wx'; the loser reads back).
        await writeFile(file, `${candidate}\n`, { encoding: 'utf8', flag: 'wx' }).catch(e => { if (e?.code !== 'EEXIST') throw e; });
        return (await settled(file, 50)) ?? await repair(file, dir, candidate);
      }
      throw error;
    }
    const persisted = await readHostId(file);
    if (!HOST_ID_RE.test(persisted)) throw new Error('host_id_unreadable');
    return persisted;
  } finally {
    await rm(temp, { force: true });
  }
}

/** {host_id, monotonic:'hrtime_ns', monotonic_zero_utc, clock_id}; the first three match the recorder's `clock`. */
export async function hostClockIdentity({ env = process.env, home = homedir(), monotonic = hrtimeNs, now = Date.now } = {}) {
  const host_id = await hostId({ env, home });
  const mono = monotonic(), utc = now();
  const monotonic_zero_utc = new Date(utc - Number(mono / 1_000_000n)).toISOString();
  return { host_id, monotonic: 'hrtime_ns', monotonic_zero_utc, clock_id: `hrtime_ns:${host_id}` };
}

/** A paired sample of this clock and UTC, for mapping onto another writer's clock. */
export function clockSample(at, { monotonic = hrtimeNs, now = Date.now } = {}) {
  const before = monotonic(), utc = now(), after = monotonic();
  const mid = (before + after) / 2n;
  return { at, host_monotonic_ns: mid.toString(), host_monotonic_ms: Number(mid / 1000n) / 1000, utc: new Date(utc).toISOString(), uncertainty_ns: ((after - before) / 2n).toString() };
}

/** Whether two clock identities name the same clock (same host_id, same boot). */
export function sameClock(a, b, tolerance = CLOCK_ZERO_TOLERANCE_MS) {
  if (!a?.host_id || a.host_id !== b?.host_id || a.monotonic !== 'hrtime_ns' || b.monotonic !== 'hrtime_ns') return false;
  return Math.abs(Date.parse(a.monotonic_zero_utc) - Date.parse(b.monotonic_zero_utc)) <= tolerance;
}

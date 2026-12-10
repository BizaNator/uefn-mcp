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
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CLOCK_ZERO_TOLERANCE_MS = 2000;
export const hrtimeNs = () => process.hrtime.bigint();

export function hostIdFile(env = process.env, home = homedir()) {
  const root = env.UEFN_RECORDER_DIR || join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'uefn-mcp', 'recorder');
  return join(root, 'host-id');
}

export async function hostId({ env = process.env, home = homedir() } = {}) {
  const file = hostIdFile(env, home);
  let id = String(await readFile(file, 'utf8').catch(() => '')).trim();
  if (!/^[a-f0-9]{32}$/.test(id)) {
    id = randomBytes(16).toString('hex');
    // Under the node test runner, only an explicit UEFN_RECORDER_DIR is written (no files in the
    // developer's real profile); the id is then per-process.
    if (env.NODE_TEST_CONTEXT && !env.UEFN_RECORDER_DIR) return id;
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, `${id}\n`, 'utf8');
  }
  return id;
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

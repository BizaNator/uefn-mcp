// The hosted Studio keeps a machine command for 24 hours. Keep local receipts
// through the same window so a client restart cannot repeat an editor action.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_RECEIPTS = 512;
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const machineCommandKey = (endpoint, account, studio, id) => digest([endpoint, account, studio, id]);
export const machineCommandPayload = (command, project) => digest([command, project || null]);

export function createMachineCommandReceipts({ path, now = Date.now } = {}) {
  let records;
  function load() {
    if (records) return records;
    if (!path) return records = new Map();
    try {
      const data = JSON.parse(readFileSync(path, 'utf8'));
      if (!Array.isArray(data) || data.length > MAX_RECEIPTS) throw new Error('Invalid machine command receipt file.');
      return records = new Map(data);
    } catch (error) {
      if (error.code === 'ENOENT') return records = new Map();
      throw error;
    }
  }
  function get(key) {
    const receipt = load().get(key);
    return receipt?.until > now() ? receipt : undefined;
  }
  function save(key, fingerprint, terminal) {
    const time = now();
    const prior = load();
    const next = new Map([...prior].filter(([, receipt]) => receipt.until > time));
    if (!next.has(key) && next.size >= MAX_RECEIPTS) throw new Error('Machine command receipt file is full.');
    next.set(key, { fingerprint, until: time + RETRY_WINDOW_MS, ...(terminal ? { terminal } : {}) });
    if (path) {
      const tmp = `${path}.${process.pid}.tmp`;
      try {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(tmp, JSON.stringify([...next]), { mode: 0o600, flush: true });
        renameSync(tmp, path);
      } catch (error) {
        // A previously persisted start still fences a restarted process. Keep
        // the known terminal outcome for immediate retries in this process.
        if (terminal && prior.get(key)?.fingerprint === fingerprint) records = next;
        throw error;
      } finally {
        try { rmSync(tmp, { force: true }); } catch { /* original write failure is more informative */ }
      }
    }
    records = next;
  }
  return { get, save };
}

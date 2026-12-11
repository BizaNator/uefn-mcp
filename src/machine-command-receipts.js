// The hosted Studio keeps a machine command for 24 hours. Keep local receipts
// through the same window so a client restart cannot repeat an editor action.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_REPORT_ATTEMPTS = 6;
const FIRST_REPORT_RETRY_MS = 30_000;
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const machineCommandScope = (endpoint, account) => digest([endpoint, account]);
export const machineCommandKey = (endpoint, account, studio, id) => digest([endpoint, account, studio, id]);
export const machineCommandPayload = (command, project) => digest([command, project || null]);

export function createMachineCommandReceipts({ path, now = Date.now } = {}) {
  let records;
  function load() {
    if (records) return records;
    if (!path) return records = new Map();
    try {
      const data = JSON.parse(readFileSync(path, 'utf8'));
      if (!Array.isArray(data)) throw new Error('Invalid machine command receipt file.');
      return records = new Map(data);
    } catch (error) {
      if (error.code === 'ENOENT') return records = new Map();
      throw error;
    }
  }
  const live = () => new Map([...load()].filter(([, receipt]) => receipt.until > now()));
  function persist(next) {
    if (path) {
      const tmp = `${path}.${process.pid}.tmp`;
      try {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(tmp, JSON.stringify([...next]), { mode: 0o600, flush: true });
        renameSync(tmp, path);
      } finally {
        try { rmSync(tmp, { force: true }); } catch { /* original write failure is more informative */ }
      }
    }
    records = next;
  }
  function get(key) {
    const receipt = load().get(key);
    return receipt?.until > now() ? receipt : undefined;
  }
  function save(key, fingerprint, terminal, delivery) {
    const prior = load();
    const next = live();
    next.set(key, { fingerprint, until: now() + RETRY_WINDOW_MS, ...(terminal ? { terminal, delivery } : {}) });
    try {
      persist(next);
    } catch (error) {
      // A previously persisted start still fences a restarted process. Keep
      // the known terminal outcome for immediate retries in this process.
      if (terminal && prior.get(key)?.fingerprint === fingerprint) records = next;
      throw error;
    }
  }
  function pending(scope) {
    const time = now();
    return [...live()].filter(([, row]) => {
      const delivery = row.delivery;
      if (!delivery || (scope && delivery.scope !== scope)) return false;
      const attempts = delivery.attempts || 0;
      return attempts < MAX_REPORT_ATTEMPTS &&
        (!attempts || time >= delivery.attempted + FIRST_REPORT_RETRY_MS * 2 ** (attempts - 1));
    }).sort(([, a], [, b]) => (a.delivery.attempted || 0) - (b.delivery.attempted || 0));
  }
  function acknowledge(key) {
    const next = live();
    const receipt = next.get(key);
    if (!receipt?.delivery) return;
    const { delivery: _delivery, ...acked } = receipt;
    next.set(key, acked);
    try { persist(next); } catch { records = next; }
  }
  function attempted(key) {
    const receipt = get(key);
    if (receipt?.delivery) {
      // Rotate old attempts behind other pending commands, even during an outage.
      const next = live();
      next.set(key, { ...receipt, delivery: { ...receipt.delivery, attempted: now(), attempts: (receipt.delivery.attempts || 0) + 1 } });
      try { persist(next); } catch { records = next; }
    }
  }
  return { get, save, pending, attempted, acknowledge };
}

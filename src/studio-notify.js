// Studio notifications travel on the authenticated presence heartbeat. This
// journal contains cursor and delivery receipts, never title, body or credentials.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { promisify } from 'node:util';
import { toastOff, toastScript } from './studio-alerts.js';

const MAX_ORGS = 50;
const MAX_BATCH = 5;
const PER_TICK = 5;
const RETENTION_MS = 30 * 60_000; // Longer than the hosted replay window.
const MAX_RECEIPTS = 250;
const MAX_JOURNAL_BYTES = 48 * 1024;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORG = /^[A-Za-z0-9_.:-]{1,128}$/;
const UID = /^[^\s\x00-\x1f\x7f]{1,128}$/;
const KINDS = new Set(['asset_alert', 'appeal_ready', 'report', 'pc_offline', 'agent_blocked', 'agent_waiting', 'message', 'editor_problem']);
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const cursorOK = value => Number.isSafeInteger(value) && value > 0;

export function studioNotifyOff(env = process.env) {
  return ['0', 'false', 'off', 'no'].includes(String(env.UEFN_STUDIO_NOTIFY ?? '').trim().toLowerCase());
}

const clean = (value, max) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

async function submitToast(notice, { run, env, tag, recovered }) {
  const title = notice.kind === 'message' ? 'New Studio message' : clean(notice.title, 120);
  const body = notice.kind === 'message' ? 'Open your Studio inbox to read it.' : clean(notice.body, 300);
  const script = toastScript(title, body, undefined, { tag, suppressPopup: recovered });
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const powershell = win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    await run(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 5000, maxBuffer: 16_384 });
    // Show() returning is submission to Windows, not proof a person saw it.
    return true;
  } catch { return false; }
}

function loadJournal(path) {
  try {
    if (statSync(path).size > MAX_JOURNAL_BYTES) throw new Error('notice_journal_too_large');
    const data = JSON.parse(readFileSync(path, 'utf8'));
    if (data?.version !== 1 || !Array.isArray(data.cursors) || data.cursors.length > MAX_ORGS ||
        !data.cursors.every(r => Array.isArray(r) && typeof r[0] === 'string' && ORG.test(r[0]) && cursorOK(r[1])) ||
        !Array.isArray(data.receipts) || data.receipts.length > MAX_RECEIPTS ||
        !data.receipts.every(r => Array.isArray(r) && typeof r[0] === 'string' && /^[0-9a-f]{64}$/.test(r[0]) &&
          Number.isSafeInteger(r[1]?.until) && typeof r[1]?.processed === 'boolean')) {
      throw new Error('invalid_notice_journal');
    }
    return { cursors: new Map(data.cursors), receipts: new Map(data.receipts), lastStudio: data.lastStudio };
  } catch (error) {
    if (error.code === 'ENOENT') return { cursors: new Map(), receipts: new Map(), lastStudio: '' };
    throw error;
  }
}

function writeJournal(dir, path, state) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ version: 1, cursors: [...state.cursors], receipts: [...state.receipts],
      lastStudio: state.lastStudio }), { mode: 0o600, flush: true });
    renameSync(temporary, path);
  } finally {
    try { rmSync(temporary, { force: true }); } catch { /* Best-effort cleanup. */ }
  }
}

function batches(checkin) {
  if (!Array.isArray(checkin?.studios) || checkin.studios.length > MAX_ORGS) return [];
  const used = new Set();
  return checkin.studios.filter(row => {
    if (!row?.ok || typeof row.org_id !== 'string' || !ORG.test(row.org_id) || used.has(row.org_id)) return false;
    used.add(row.org_id);
    return true;
  });
}

function validNotices(notices) {
  return Array.isArray(notices) && notices.length > 0 && notices.length <= MAX_BATCH &&
    notices.every(n => n && typeof n.notice_id === 'string' && ID.test(n.notice_id) &&
      KINDS.has(n.kind) && n.authority === 'none' && typeof n.title === 'string' && n.title.length <= 120 &&
      typeof n.body === 'string' && n.body.length <= 300) &&
    new Set(notices.map(n => n.notice_id.toLowerCase())).size === notices.length;
}

/** Prepare acknowledgments before a heartbeat and process the bound response after it. */
export function createStudioNotifications({ dir, env = process.env, platform = process.platform,
  run = promisify(execFile), now = Date.now, diagnostic = () => {} } = {}) {
  let active;
  let identity;
  let processing = false;
  let identityConflict = false;
  const report = code => { try { diagnostic(code); } catch { /* The presence supervisor owns logging. */ } };
  const fileFor = account => join(dir, digest([active.endpoint, account, active.machineId]) + '.json');
  const same = scope => active && scope && active.endpoint === scope.endpoint && active.machineId === scope.machineId &&
    active.credentialKey === scope.credentialKey;

  function prepare(scope) {
    if (!dir || platform !== 'win32') return undefined;
    if (!same(scope)) {
      active = scope;
      identity = undefined;
      identityConflict = false;
    }
    if (!identity) return [];
    try {
      return [...loadJournal(fileFor(identity)).cursors].map(([org_id, cursor]) => ({ org_id, cursor }));
    } catch {
      report('notice_journal_unavailable');
      return [];
    }
  }

  async function accept(checkin, scope) {
    const asserted = checkin?.notice_identity;
    if (identityConflict || !same(scope) || asserted?.machine_id !== scope.machineId || typeof asserted.account_uid !== 'string' ||
        !UID.test(asserted.account_uid)) return;
    if (identity && identity !== asserted.account_uid) {
      identityConflict = true;
      identity = undefined;
      return;
    }
    identity = asserted.account_uid;
    if (processing) return;
    const rows = batches(checkin);
    if (!rows.some(row => row.notice_gap === true || validNotices(row.notices) && cursorOK(row.notice_cursor))) return;
    const path = fileFor(identity);
    const stillCurrent = () => same(scope) && identity === asserted.account_uid;
    processing = true;
    try {
      const state = loadJournal(path);
      for (const [key, receipt] of state.receipts) if (receipt.until <= now()) state.receipts.delete(key);
      const save = () => writeJournal(dir, path, state);
      const start = rows.findIndex(row => row.org_id === state.lastStudio) + 1;
      const ordered = [...rows.slice(start), ...rows.slice(0, start)];
      let attempts = 0;
      for (const row of ordered) {
        if (!stillCurrent()) return;
        if (row.notice_gap === true) report('notice_gap');
        if (!cursorOK(row.notice_cursor) || !validNotices(row.notices)) continue;
        if (row.notice_cursor === state.cursors.get(row.org_id)) continue;
        let complete = true;
        for (const notice of row.notices) {
          const key = digest([row.org_id, notice.notice_id.toLowerCase()]);
          const previous = state.receipts.get(key);
          if (previous?.processed) continue;
          // An explicit preference suppresses the notice and permits its batch to advance.
          if (studioNotifyOff(env) || notice.kind === 'asset_alert' && toastOff(env)) continue;
          if (!stillCurrent()) return;
          if (attempts >= PER_TICK || (!previous && state.receipts.size >= MAX_RECEIPTS)) {
            complete = false;
            break;
          }
          attempts++;
          state.lastStudio = row.org_id;
          state.receipts.set(key, { processed: false, until: now() + RETENTION_MS });
          save(); // Fence crashes before starting the Windows process.
          const tag = digest([scope.endpoint, asserted.account_uid, scope.machineId, row.org_id, notice.notice_id]).slice(0, 16);
          const submitted = await submitToast(notice, { run, env, tag, recovered: Boolean(previous) });
          if (submitted) {
            state.receipts.set(key, { processed: true, until: now() + RETENTION_MS });
            save();
          } else {
            report('notice_submission_failed');
            complete = false;
            break;
          }
        }
        if (complete && stillCurrent()) {
          state.cursors.delete(row.org_id);
          state.cursors.set(row.org_id, row.notice_cursor);
          if (state.cursors.size > MAX_ORGS) state.cursors.delete(state.cursors.keys().next().value);
          save();
        }
      }
    } catch { report('notice_journal_unavailable'); }
    finally { processing = false; }
  }

  return { prepare, accept, stop() { active = undefined; identity = undefined; } };
}

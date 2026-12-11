// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// moderation_gate — stop re-uploading assets that Epic moderation already rejected.
//
// Epic moderates EVERY upload of a UEFN project, private ones included: Launch
// Session, Push Changes, Upload Private Version (private code) and Launch Memory
// Calculation. Moderation is asynchronous: a rejection can arrive hours or a day
// after the upload, and it shows only on the sanctions page
// (https://safety.epicgames.com/sanctions-and-appeals/my-sanctions-and-appeals)
// and briefly in the editor of the account that uploaded. A rejected asset does
// NOT stop the next upload, and every later upload that still contains it logs
// ANOTHER sanction. Enough of them suspend the account's publishing and
// monetization agreements, even for a project that was never published.
//
// The gate keeps a per-project ledger (<island>/.uefn-mcp/moderation-ledger.json)
// and blocks an upload while:
//   1. a rejection in the ledger is still open,
//   2. a fixed asset (or its rename) is back to the exact bytes Epic rejected, or
//   3. the ledger was never synced, or was synced longer ago than
//      max_sync_age_hours (default 24), with the sanctions page.
// No ledger and no recorded upload = gate not adopted: uploads pass with a note.
// A recorded upload (editor log) with no later sanctions-page sync BLOCKs, ledger or not.
// UEFN_MODERATION_GATE=strict also blocks when there is no ledger.
// UEFN_MODERATION_GATE=0 turns the gate off (logged).
//
// Ledger location: UEFN_MODERATION_LEDGER (absolute, or relative to the island),
// else the first line of <island>/.uefn-mcp/moderation-ledger-path.txt (absolute or
// relative to the island; lets a team keep one ledger in revision control), else
// <island>/.uefn-mcp/moderation-ledger.json. Unknown keys are kept on write.
//
// Every check also scans the UEFN editor logs (only new bytes; see scanLogs).

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { accessSync, chmodSync, closeSync, constants as fsConstants, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import path from 'node:path';
import { stripPythonLiterals } from './python-scripting.js';
import { listStagedModules, pickStagedModule, projectContentRoots } from './verse-file-budget.js';
import { lowFreeRamPreflight } from './low-free-ram.js';
import { raiseStudioAlerts, raiseTestAlert, showModerationToast } from './studio-alerts.js';

export const SANCTIONS_PAGE = 'https://safety.epicgames.com/sanctions-and-appeals/my-sanctions-and-appeals';
export const DEFAULT_MAX_SYNC_AGE_HOURS = 24;
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

// Verified against the live page layout (whitespace-collapsed main text).
const ASSET_RE = new RegExp(
  'A UEFN asset rejection - (?<module>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})'
  + 'v(?<version>\\d+)\\s+\\.\\./\\.\\./Plugins/GameFeatures/\\k<module>/Content/(?<rel>\\S+?\\.uasset)\\s+'
  + '(?<state>[A-Za-z]+)\\s+(?<date>[A-Z][a-z]{2} \\d{1,2} \\d{4} - \\d{1,2}:\\d{2} [AP]M)'
  + '.*?regarding (?<rule>.+?) in your', 'g');

/**
 * Local time with its UTC offset, the same text Python's datetime.astimezone().isoformat()
 * writes ('2026-11-03T21:21:00-06:00', microseconds only when non-zero). Ledgers and the log
 * state are shared with Python tooling, so dates use one format and compare as Dates.
 */
export function localIso(date) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n, w = 2) => String(Math.trunc(Math.abs(n))).padStart(w, '0');
  const off = -d.getTimezoneOffset();
  const ms = d.getMilliseconds();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    + (ms ? `.${pad(ms * 1000, 6)}` : '') + `${off >= 0 ? '+' : '-'}${pad(off / 60)}:${pad(off % 60)}`;
}

const time = (v) => (v ? new Date(v).getTime() : NaN);

/** 'Nov 7 2026 - 03:52 PM' (the viewer's local time) -> local ISO string with offset. */
export function parsePageDate(text) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}) (\d{4}) - (\d{1,2}):(\d{2}) ([AP])M$/.exec(String(text).trim());
  if (!m || !(m[1] in MONTHS)) throw new Error(`Unrecognized sanctions date: ${text}`);
  let hour = Number(m[4]) % 12;
  if (m[6] === 'P') hour += 12;
  return localIso(new Date(Number(m[3]), MONTHS[m[1]], Number(m[2]), hour, Number(m[5])));
}

/** Every UEFN asset rejection row in the sanctions page text, in page order (newest first). */
export function parseSanctionsPage(text) {
  const flat = String(text || '').replace(/\s+/g, ' ');
  const rows = [];
  for (const m of flat.matchAll(ASSET_RE)) {
    const g = m.groups;
    rows.push({ module: g.module, version: Number(g.version), rel: g.rel, state: g.state, when: parsePageDate(g.date), rule: g.rule.trim() });
  }
  return rows;
}

export function md5File(path) {
  return createHash('md5').update(readFileSync(path)).digest('hex').toUpperCase();
}

/**
 * Island folder for a UEFN_PROJECT_PATH value. A trailing slash is stripped
 * before the .uefnproject check so `C:/Island/Island.uefnproject/` (a copy of
 * Unreal's project_dir style, or a quoted Windows path) is the island, not a
 * folder named like the project file.
 */
export function projectIsland(projectPath, pathImpl = path) {
  const s = String(projectPath || '').trim().replace(/[\\/]+$/, '');
  if (!s) return '';
  return s.toLowerCase().endsWith('.uefnproject') ? pathImpl.resolve(s, '..') : pathImpl.resolve(s);
}

export const LEDGER_POINTER = 'moderation-ledger-path.txt';

/** First non-empty, non-# line of the island's ledger pointer file, or ''. */
function readPointer(island, pathImpl = path) {
  if (!island) return '';
  try {
    const text = readFileSync(pathImpl.join(island, '.uefn-mcp', LEDGER_POINTER), 'utf8');
    return text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#')) || '';
  } catch { return ''; }
}

/** { file, source: 'env' | 'pointer' | 'island', island } for the project's ledger; file '' when no project. */
export function ledgerLocation({ projectPath, env = process.env, pathImpl = path } = {}) {
  const island = projectIsland(projectPath || env?.UEFN_PROJECT_PATH || '', pathImpl);
  const at = (p) => (pathImpl.isAbsolute(p) || !island ? pathImpl.resolve(p) : pathImpl.resolve(island, p));
  const override = String(env?.UEFN_MODERATION_LEDGER || '').trim();
  if (override) return { file: at(override), source: 'env', island };
  const pointer = readPointer(island, pathImpl);
  if (pointer) return { file: at(pointer), source: 'pointer', island };
  return { file: island ? pathImpl.join(island, '.uefn-mcp', 'moderation-ledger.json') : '', source: 'island', island };
}

export function ledgerPath(opts = {}) {
  return ledgerLocation(opts).file;
}

/**
 * Absolute path of a sanctions-page asset under a Content root, or ''.
 * Rejects `..`, drive-absolute segments, and any result outside the root.
 * Page paths may use `/` or `\`.
 */
export function contentPath(root, rel, pathImpl = path) {
  if (!root || rel == null) return '';
  const parts = String(rel).split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return '';
  if (parts.some((part) => part === '.' || part === '..' || part.includes(':'))) return '';
  const base = pathImpl.resolve(root);
  const candidate = pathImpl.resolve(base, ...parts);
  const relTo = pathImpl.relative(base, candidate);
  if (!relTo || relTo === '..' || relTo.startsWith(`..${pathImpl.sep}`) || pathImpl.isAbsolute(relTo)) return '';
  return candidate;
}

export function emptyLedger() {
  return { page: SANCTIONS_PAGE, module: null, max_sync_age_hours: DEFAULT_MAX_SYNC_AGE_HOURS, last_page_sync: null, assets: {} };
}

export function loadLedger(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * Write the ledger, keeping every key it was read with. An existing file is opened with `p4 edit`
 * first when p4 is on PATH, also when it is already writable (an allwrite client or a cleared
 * read-only bit), so a checked-in ledger is never changed without a checkout. A read-only file p4
 * did not open is made writable. The note says the file is open or was made writable.
 * Submit stays human-gated. UEFN_MODERATION_P4=0 skips p4.
 */
export function saveLedger(ledger, ledgerFile, { spawn = spawnSync, env = process.env } = {}) {
  mkdirSync(path.dirname(ledgerFile), { recursive: true });
  let note = '';
  if (existsSync(ledgerFile)) {
    const writable = () => { try { accessSync(ledgerFile, fsConstants.W_OK); return true; } catch { return false; } };
    const wasWritable = writable();
    let opened = false;
    if (String(env?.UEFN_MODERATION_P4 ?? '').trim() !== '0') {
      try {
        const r = spawn('p4', ['edit', path.basename(ledgerFile)], { cwd: path.dirname(ledgerFile), timeout: 60_000, windowsHide: true, encoding: 'utf8' });
        opened = /opened for edit/i.test(`${r?.stdout || ''}${r?.stderr || ''}`);
      } catch { /* no p4 */ }
    }
    if (!writable()) chmodSync(ledgerFile, statSync(ledgerFile).mode | 0o200);
    const name = path.basename(ledgerFile);
    if (opened) note = `${name} is open for edit in Perforce. Submit stays human-gated.`;
    else if (!wasWritable) note = `${name} was read-only (revision control) and is now writable. Submit stays human-gated.`;
  }
  writeFileSync(ledgerFile, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
  return note;
}

function fileOrNull(root, rel) {
  const p = contentPath(root, rel);
  if (!p) return null;
  try { return statSync(p).isFile() ? p : null; } catch { return null; }
}

/**
 * Which page module is this project: explicit > the staged upload module named like the
 * project > the module whose rejected paths exist under one of the project's Content roots.
 */
export async function resolveModule(rows, { module, island, contentRoots = [], env = process.env } = {}) {
  const pageModules = [...new Set(rows.map((r) => r.module))];
  if (module) return { module: module.toLowerCase(), how: 'explicit' };
  try {
    const name = island ? path.basename(island) : '';
    const pick = pickStagedModule(await listStagedModules(env), { projectName: name });
    if (pick && pageModules.includes(pick.module.toLowerCase())) return { module: pick.module.toLowerCase(), how: 'staged upload module' };
  } catch { /* no staged modules on this machine */ }
  let best = null;
  for (const mod of pageModules) {
    for (const root of contentRoots) {
      const hits = rows.filter((r) => r.module === mod && fileOrNull(root, r.rel)).length;
      if (hits && (!best || hits > best.hits)) best = { module: mod, root, hits };
    }
  }
  if (best) return { module: best.module, root: best.root, how: `rejected paths found locally (${best.hits})` };
  if (pageModules.length === 1) return { module: pageModules[0], how: 'only module on the page' };
  return { module: null, how: 'ambiguous', candidates: pageModules };
}

/** The Content root that holds the module's assets (the one with the most rejected paths, else the plugin root). */
function pickContentRoot(rows, contentRoots) {
  let best = null;
  for (const root of contentRoots) {
    const hits = rows.filter((r) => fileOrNull(root, r.rel)).length;
    if (!best || hits > best.hits) best = { root, hits };
  }
  if (best && best.hits > 0) return best.root;
  return contentRoots.find((r) => /[\\/]Plugins[\\/]/.test(r)) || contentRoots[0] || null;
}

/** Sync list of the island's Content roots (<island>/Content and each <island>/Plugins/<name>/Content). */
export function contentRootsSync(island) {
  if (!island) return [];
  const roots = [];
  const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
  if (isDir(path.join(island, 'Content'))) roots.push(path.join(island, 'Content'));
  let entries = [];
  try { entries = readdirSync(path.join(island, 'Plugins'), { withFileTypes: true }); } catch { /* none */ }
  for (const e of entries) {
    const c = path.join(island, 'Plugins', e.name, 'Content');
    if (e.isDirectory() && isDir(c)) roots.push(c);
  }
  return roots;
}

/**
 * The Content root the ledger's paths are relative to. A stored content_root (older
 * island ledgers) wins; otherwise it is derived from the island at run time, so a shared
 * ledger never carries one machine's absolute path.
 */
export function contentRootFor(ledger, island) {
  if (ledger?.content_root) return ledger.content_root;
  const rows = Object.keys(ledger?.assets || {}).map((rel) => ({ rel }));
  return pickContentRoot(rows, contentRootsSync(island));
}

/**
 * Merge sanctions page text into the ledger. Rejected digest per asset: the local file's
 * MD5 when the file is not newer than the verdict (it still holds the uploaded bytes),
 * plus any explicit rejectedMd5 values. Returns { changes, module, how }.
 */
export async function syncLedger(ledger, pageText, { module, island, contentRoots = [], rejectedMd5 = {}, now = new Date(), env = process.env } = {}) {
  const all = parseSanctionsPage(pageText);
  let how = 'ledger';
  if (!all.length && !/sanction/i.test(String(pageText))) {
    throw new Error('This does not look like the sanctions page text (no sanction rows found). Copy the whole page from ' + SANCTIONS_PAGE);
  }
  if (!ledger.module) {
    const picked = await resolveModule(all, { module, island, contentRoots, env });
    if (!picked.module && all.length) {
      throw new Error(`Several projects appear on the page (${picked.candidates.join(', ')}). Pass module=<id> (the GUID after GameFeatures/ in this project's rows).`);
    }
    ledger.module = picked.module;
    how = picked.how;
  }
  const rows = all.filter((r) => r.module === ledger.module);
  const root = ledger.content_root || pickContentRoot(rows, contentRoots);
  ledger.assets ||= {};
  const changes = [];
  for (const r of rows) {
    let a = ledger.assets[r.rel];
    if (!a) {
      a = ledger.assets[r.rel] = { rule: r.rule, status: 'open', first: r.when, last: r.when, seen: [], rejected_md5: [], note: '' };
      changes.push(`NEW rejection: ${r.rel} (${r.rule})`);
    }
    a.seen ||= [];
    a.rejected_md5 ||= [];
    const key = `${r.version}@${r.when}`;
    if (a.seen.includes(key)) continue;
    a.seen.push(key);
    if (!a.first || time(r.when) < time(a.first)) a.first = r.when;
    if (!a.last || time(r.when) > time(a.last)) a.last = r.when;
    const file = fileOrNull(root, r.rel);
    if (file && statSync(file).mtime <= new Date(r.when)) {
      const d = md5File(file);
      if (!a.rejected_md5.includes(d)) a.rejected_md5.push(d);
    } else if (!a.rejected_md5.length) {
      a.digest_note = 'Local file changed after the verdict (or is missing): pass rejected_md5 if you know the uploaded bytes.';
    }
    if (a.status === 'resolved' && a.resolved_at && time(r.when) > time(a.resolved_at)) {
      a.status = 'open';
      a.note = `REOPENED: rejected again at ${r.when} after it was marked fixed at ${a.resolved_at}. ${a.note || ''}`.trim();
      changes.push(`REOPENED: ${r.rel} was rejected again after its fix`);
    }
  }
  for (const [rel, digests] of Object.entries(rejectedMd5 || {})) {
    const a = ledger.assets[rel];
    if (!a) continue;
    for (const d of [].concat(digests)) {
      const up = String(d).toUpperCase();
      a.rejected_md5 ||= [];
      if (/^[0-9A-F]{32}$/.test(up) && !a.rejected_md5.includes(up)) a.rejected_md5.push(up);
    }
  }
  ledger.last_page_sync = localIso(now);
  return { changes, module: ledger.module, how, rows: rows.length, other_project_rows: all.length - rows.length };
}

/**
 * Only the account that owns the island can read the sanctions page, so page freshness blocks
 * only when asked: ledger "require_page_sync": true or UEFN_MODERATION_GATE=strict. Otherwise
 * a stale or never-synced ledger is a note, and the editor log is the gate.
 */
export function requirePageSync(ledger, env = process.env) {
  return ledger?.require_page_sync === true || String(env?.UEFN_MODERATION_GATE || '').trim().toLowerCase() === 'strict';
}

/** '' when the page sync is fresh, else why it is not. */
export function pageSyncStaleness(ledger, { now = new Date() } = {}) {
  const maxAge = Number(ledger?.max_sync_age_hours ?? DEFAULT_MAX_SYNC_AGE_HOURS);
  if (!ledger?.last_page_sync) return `The moderation ledger was never synced with the sanctions page (${SANCTIONS_PAGE}).`;
  const age = (now - new Date(ledger.last_page_sync)) / 3_600_000;
  if (age > maxAge) return `The ledger was last synced with the sanctions page ${age.toFixed(1)} h ago (limit ${maxAge} h). Only the island owner can read that page; the owner runs moderation_gate action=sync.`;
  return '';
}

/** Reasons to block an upload; [] = pass. */
export function checkLedger(ledger, { now = new Date(), contentRoot, env = process.env } = {}) {
  const root = contentRoot ?? ledger.content_root;
  const reasons = [];
  if (requirePageSync(ledger, env)) {
    const stale = pageSyncStaleness(ledger, { now });
    if (stale) reasons.push(stale);
  }
  for (const [rel, a] of Object.entries(ledger.assets || {}).sort()) {
    if (a.status !== 'resolved') {
      reasons.push(`OPEN rejection (${a.rule}): ${rel}. Fix or remove it, then moderation_gate action=resolve.`);
      continue;
    }
    const bad = new Set(a.rejected_md5 || []);
    if (!bad.size) continue;
    for (const p of [rel, a.renamed_to].filter(Boolean)) {
      const f = fileOrNull(root, p);
      if (f && bad.has(md5File(f))) reasons.push(`REGRESSED: ${p} has the exact bytes Epic rejected (${a.rule}).`);
    }
  }
  return reasons;
}

export function resolveRejection(ledger, rel, { note, renamedTo, dropDigests = [], now = new Date(), contentRoot } = {}) {
  const root = contentRoot ?? ledger.content_root;
  const a = ledger.assets?.[rel];
  if (!a) throw new Error(`No rejection recorded for ${rel}.`);
  if (!note || !String(note).trim()) throw new Error('note is required: say what fixed it (change list, commit, what changed in the art).');
  a.rejected_md5 ||= [];
  for (const d of dropDigests) {
    const up = String(d).toUpperCase();
    const i = a.rejected_md5.indexOf(up);
    if (i >= 0) { a.rejected_md5.splice(i, 1); (a.dropped_md5 ||= []).push(up); }
  }
  const bad = new Set(a.rejected_md5);
  for (const p of [rel, renamedTo].filter(Boolean)) {
    const f = fileOrNull(root, p);
    if (f && bad.has(md5File(f))) throw new Error(`${p} still has the rejected bytes; change or remove it first.`);
  }
  a.status = 'resolved';
  a.resolved_at = localIso(now);
  if (renamedTo) a.renamed_to = renamedTo;
  const f = fileOrNull(root, renamedTo || rel);
  a.fixed_md5 = f ? md5File(f) : 'REMOVED';
  a.note = String(note).trim();
  return a;
}

export function ledgerStatus(ledger, contentRoot) {
  return {
    module: ledger.module,
    content_root: contentRoot ?? ledger.content_root ?? null,
    last_page_sync: ledger.last_page_sync,
    max_sync_age_hours: ledger.max_sync_age_hours,
    assets: Object.entries(ledger.assets || {}).map(([rel, a]) => ({ rel, status: a.status, rule: a.rule, rows_seen: (a.seen || []).length, first: a.first, last: a.last, rejected_md5: a.rejected_md5, note: a.note })),
  };
}

// ---- Editor log scan ---------------------------------------------------------------
// The editor's moderation module (plugin ValkyrieEditorModeration, log category
// LogVKEditorModeration) polls the backend for the open project's moderation results
// and shows them in the editor, but only for an account that can read the project's
// backend doc. Elsewhere it logs, every few minutes:
//   LogVKEditorModeration: Skipping main project '<name>' because its project doc is not set (no backend access)
// That editor is BLIND: rejections never reach it. The exact text of a result line is not
// known yet, so the scan is conservative:
//   - a moderation/rejection line that names an asset opens a rejection for that asset
//     (blocks until the ledger resolves that asset after the line's time),
//   - any other LogVKEditorModeration line that is not the blind notice blocks as
//     UNREVIEWED until ack_log,
//   - the blind notice is reported and never blocks (the 24 h page sync covers it).
// Only new bytes of each log are read; per-file offsets live in a machine-local state
// file under the user's home (not LOCALAPPDATA, which Microsoft Store Python redirects),
// shared with the Python gate: ~/.upload-moderation-gate/log_state.json.

export const LOG_MAX_AGE_DAYS = 14;
export const BLIND_RE = /LogVKEditorModeration: .*project doc is not set.*no backend access/;
const STAMP_RE = /^\[(\d{4})\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d)/;
const REJECT_WORDS = /reject|violat|moderat|sanction|not allowed|prohibited|denied|community rules/i;
// Every upload Epic moderates (Upload to Private Version, Launch Memory Calculation, a session push) ends with:
//   LogValkyrie: Module upload completed [<Project>](<module guid>)
// The menu paths have no tool or Python API, so the log is the only record of them.
export const UPLOAD_LINE_RE = /LogValkyrie: Module upload completed \[([^\]]*)\]\(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/i;
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Asset path in a log line: the sanctions-page form, or the project's mount form (/<Project>/path). */
function logAssetRe(mount) {
  const alt = mount ? `|/${escapeRe(mount)}/` : '';
  return new RegExp(`(?:\\.\\./\\.\\./Plugins/GameFeatures/[0-9a-f-]{36}/Content/${alt})([A-Za-z0-9_/-]+)(?:\\.[A-Za-z0-9_]+)?`);
}

export function logStatePath(env = process.env) {
  return String(env?.UEFN_MODERATION_LOG_STATE || '').trim() || path.join(homedir(), '.upload-moderation-gate', 'log_state.json');
}

export function editorLogDir(env = process.env) {
  if (env?.UEFN_LOG_DIR) return env.UEFN_LOG_DIR;
  return env?.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'UnrealEditorFortnite', 'Saved', 'Logs') : '';
}

export function loadLogState(file) {
  try {
    const st = JSON.parse(readFileSync(file, 'utf8'));
    // A state written before uploads were recorded: read the logs again from the start once so
    // uploads already in them count. Rejections and unreviewed lines are keyed, so a re-read adds nothing twice.
    const backfill = !st.uploads;
    return { offsets: {}, rejections: {}, unreviewed: {}, blind: null, ...st, uploads: st.uploads || {}, ...(backfill ? { offsets: {} } : {}) };
  } catch {
    return { offsets: {}, rejections: {}, unreviewed: {}, blind: null, uploads: {} };
  }
}

export function saveLogState(state, file) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

function stampOf(line) {
  const m = STAMP_RE.exec(line);
  return m ? localIso(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]))) : null;
}

/** ['blind'|'rejection'|'unreviewed'|'upload'|null, asset rel (….uasset) / [name, module] or null]. mount = the project's content mount name. */
export function classifyLogLine(line, { mount = '' } = {}) {
  if (BLIND_RE.test(line)) return ['blind', null];
  const up = UPLOAD_LINE_RE.exec(line);
  if (up) return ['upload', [up[1].trim(), up[2].toLowerCase()]];
  const isMod = line.includes('LogVKEditorModeration');
  if (!isMod && !REJECT_WORDS.test(line)) return [null, null];
  const m = logAssetRe(mount).exec(line);
  if (m && (isMod || (line.includes('GameFeatures/') && REJECT_WORDS.test(line)))) return ['rejection', `${m[1]}.uasset`];
  if (isMod && !line.includes('Skipping main project')) return ['unreviewed', null];
  return [null, null];
}

const md5Text = (t) => createHash('md5').update(t, 'utf8').digest('hex');

/**
 * Read only the new bytes of each UnrealEditorFortnite*.log from the last 14 days and
 * record what the moderation module said. Mutates state; returns [[kind, what, line]].
 */
export function scanLogs(state, logsDir, { now = new Date(), mount = '' } = {}) {
  const found = [];
  let names = [];
  try { names = readdirSync(logsDir).filter((n) => /^UnrealEditorFortnite.*\.log$/.test(n)).sort(); } catch { return found; }
  const cutoff = now.getTime() - LOG_MAX_AGE_DAYS * 86_400_000;
  for (const name of names) {
    const file = path.join(logsDir, name);
    let st;
    try { st = statSync(file); } catch { continue; }
    if (!st.isFile() || st.mtimeMs < cutoff) continue;
    let off = state.offsets[name] || 0;
    if (off > st.size) off = 0; // rotated / rewritten
    if (off === st.size) continue;
    let fd;
    try { fd = openSync(file, 'r'); } catch { continue; }
    let carry = Buffer.alloc(0);
    try {
      const chunk = Buffer.alloc(8 * 1024 * 1024);
      let pos = off;
      while (pos < st.size) {
        const n = readSync(fd, chunk, 0, Math.min(chunk.length, st.size - pos), pos);
        if (n <= 0) break;
        pos += n;
        const buf = Buffer.concat([carry, chunk.subarray(0, n)]);
        const lastNl = buf.lastIndexOf(10);
        const complete = lastNl >= 0 ? buf.subarray(0, lastNl + 1) : Buffer.alloc(0);
        carry = Buffer.from(lastNl >= 0 ? buf.subarray(lastNl + 1) : buf);
        for (const raw of complete.toString('utf8').split(/\r?\n|\r/)) {
          if (!raw.includes('Moderation') && !raw.includes('GameFeatures/') && !raw.includes('eject') && !raw.includes('Module upload completed')) continue;
          const line = raw.trim();
          const [kind, rel] = classifyLogLine(line, { mount });
          const when = stampOf(line) || localIso(now);
          if (kind === 'blind') {
            state.blind = { last_seen: when, log: name, line: line.slice(0, 300) };
          } else if (kind === 'upload') {
            const [project, module] = rel;
            const u = (state.uploads ||= {})[module] ||= { project, count: 0, first: when, last: null };
            u.project = project;
            if (!u.last || time(when) > time(u.last)) { u.last = when; u.log = name; }
            u.count += 1;
            found.push(['upload', module, line]);
          } else if (kind === 'rejection') {
            const r = (state.rejections[rel] ||= { first: when, lines: [] });
            r.last = when;
            if (r.lines.length < 5) r.lines.push(line.slice(0, 400));
            found.push(['rejection', rel, line]);
          } else if (kind === 'unreviewed') {
            const h = md5Text(line).slice(0, 12);
            if (!state.unreviewed[h]) {
              state.unreviewed[h] = { when, log: name, line: line.slice(0, 400), acked: null };
              found.push(['unreviewed', h, line]);
            }
          }
        }
      }
      // A partial last line (the editor is still writing it) is read again next time.
      state.offsets[name] = st.size - carry.length;
    } finally {
      closeSync(fd);
    }
  }
  return found;
}

/**
 * Blocking reasons from the log state, given the ledger's resolutions. The editor log is the
 * gate for every seat: the moderation module logs results in the editor of the account that
 * uploaded, while the sanctions page is readable only by the island owner.
 */
export function logReasons(state, ledger) {
  const reasons = [];
  const assets = ledger?.assets || {};
  for (const [rel, r] of Object.entries(state?.rejections || {}).sort()) {
    const a = assets[rel];
    if (a && a.status === 'resolved' && time(a.resolved_at) >= time(r.last)) continue;
    reasons.push(`EDITOR LOG moderation result names ${rel} (${r.last}): treat it as rejected and upload nothing until it is fixed. Change or remove the asset, then moderation_gate action=resolve asset=${rel} note="what changed" (no sanctions-page access needed). Line: ${(r.lines?.at(-1) || '').slice(0, 200)}`);
  }
  for (const [h, u] of Object.entries(state?.unreviewed || {}).sort()) {
    if (!u.acked) reasons.push(`UNREVIEWED editor moderation message ${h} (${u.when}): ${String(u.line).slice(0, 200)} -- read it (Message Log / notifications in the editor that logged it), then moderation_gate action=ack_log hash=${h} note="what it said, what you did".`);
  }
  return reasons;
}

/** The asset file for rel under one of the island's Content roots, or ''. */
export function findAssetFile(island, rel, ledger) {
  const roots = [contentRootFor(ledger || {}, island), ...contentRootsSync(island)].filter(Boolean);
  for (const root of [...new Set(roots)]) {
    const f = fileOrNull(root, rel);
    if (f) return f;
  }
  return '';
}

/**
 * Remember the bytes a log rejection named: the asset's MD5 when the line is first seen (read
 * soon after the upload, so it still holds the uploaded bytes). resolve refuses while the file
 * still has them. Returns true when the state changed.
 */
export function stampLogRejections(state, { island = '', ledger } = {}) {
  let changed = false;
  for (const [rel, r] of Object.entries(state?.rejections || {})) {
    if (r.md5 !== undefined || !island) continue;
    const f = findAssetFile(island, rel, ledger);
    r.md5 = f ? md5File(f) : null;
    changed = true;
  }
  return changed;
}

/**
 * The latest recorded upload of this project: the ledger's module, else uploads whose project
 * name is the island folder name. null when none is known.
 */
export function lastUpload(state, { module, island = '' } = {}) {
  const ups = state?.uploads || {};
  const name = island ? path.basename(island).trim().toLowerCase() : '';
  const mine = module ? [ups[String(module).toLowerCase()]].filter(Boolean)
    : name ? Object.entries(ups).filter(([, u]) => String(u.project || '').trim().toLowerCase() === name).map(([m, u]) => ({ module: m, ...u })) : [];
  return mine.sort((a, b) => time(b.last) - time(a.last))[0] || null;
}

const OPT_IN = new Set(['1', 'true', 'on', 'yes']);

/** Off by default: only the island owner can read the sanctions page, so other seats could never clear it. */
export function requireSyncAfterUpload(env = process.env, ledger = {}) {
  return OPT_IN.has(String(env?.UEFN_MODERATION_SYNC_AFTER_UPLOAD ?? '').trim().toLowerCase()) || ledger?.require_sync_after_upload === true;
}

/**
 * Opt-in (owner seats): one check of the sanctions page per upload. Blocks when the project was
 * uploaded (editor log) after the last page sync. Any upload counts, including Upload to Private
 * Version and Launch Memory Calculation from the editor menu.
 */
export function uploadReasons(state, ledger, { island = '', env = process.env } = {}) {
  if (!requireSyncAfterUpload(env, ledger)) return [];
  const u = lastUpload(state, { module: ledger?.module, island });
  if (!u?.last) return [];
  const synced = ledger?.last_page_sync;
  if (synced && time(synced) >= time(u.last)) return [];
  return [`This project was uploaded at ${u.last} (editor log: Module upload completed, ${u.count} recorded)${synced ? `, after the last sanctions-page sync at ${synced}` : ' and has no sanctions-page sync'}. Epic moderates every upload, private ones included: read ${SANCTIONS_PAGE} and run moderation_gate action=sync before the next upload.`];
}

export const STOP_TEXT = 'STOP: tell the humans and the other agents on this project now (your team channel), stop every upload that creates a private code (Upload to Private Version, Launch Memory Calculation, Launch Session, Push Changes) on every seat, and fix the moderation issue before anything else.';

/**
 * Alert once per NEW moderation line (each log line is read once, so each fires once). The text
 * goes to the agent in the result, and to UEFN_MODERATION_NOTIFY_CMD when set: a shell command
 * that gets JSON { text, items, island, host } on stdin, e.g. a script that posts to the team
 * channel with the seat's own credential. Never throws.
 */
export function notifyNewFindings(found, { env = process.env, island = '', spawn = spawnSync } = {}) {
  const items = (found || []).filter(([kind]) => kind === 'rejection' || kind === 'unreviewed')
    .map(([kind, what, line]) => ({ kind, what, line: String(line || '').slice(0, 300) }));
  if (!items.length) return null;
  const host = hostname();
  const project = island ? path.basename(island) : 'the UEFN project';
  const named = items.map((i) => (i.kind === 'rejection' ? i.what : `unreviewed message ${i.what}`)).join(', ');
  const text = `MODERATION ALERT (${project}, ${host}): Epic moderation result in the editor log: ${named}. ${STOP_TEXT}`;
  const cmd = String(env?.UEFN_MODERATION_NOTIFY_CMD || '').trim();
  if (!cmd) return { text, items, sent: false, note: 'UEFN_MODERATION_NOTIFY_CMD is not set: post this alert to the team yourself.' };
  try {
    const r = spawn(cmd, { shell: true, input: JSON.stringify({ text, items, island, host }), encoding: 'utf8', timeout: 30_000, windowsHide: true });
    const ok = r?.status === 0;
    return { text, items, sent: ok, ...(ok ? {} : { note: `UEFN_MODERATION_NOTIFY_CMD failed (${r?.error?.message || `exit ${r?.status}`}): post this alert to the team yourself. ${String(r?.stderr || '').slice(0, 200)}` }) };
  } catch (err) {
    return { text, items, sent: false, note: `UEFN_MODERATION_NOTIFY_CMD failed (${err.message}): post this alert to the team yourself.` };
  }
}

/**
 * What happens on this PC and in the Studio when the scan finds a NEW moderation line: a Windows
 * toast (UEFN_MODERATION_TOAST=0 turns it off) and a Studio asset alert through the hosted
 * studio_alert_raise with an existing sign-in only (UEFN_STUDIO_ALERTS=0 turns it off). The
 * Studio call runs in the background; its promise is returned so a caller may wait for it.
 */
export function reportFindings(found, { env = process.env, island = '', state } = {}) {
  const fresh = (found || []).some(([kind]) => kind === 'rejection' || kind === 'unreviewed');
  if (!fresh) return null;
  const toast = showModerationToast(found, { island, env });
  const studio = raiseStudioAlerts(found, { island, state, env }).catch((err) => ({ raised: [], skipped: 'error', errors: [err?.message || String(err)] }));
  return { toast, studio };
}

/** Scan the editor logs into the shared state file. Returns { state, found, alert, report?, error? }. Never throws. */
export function runLogScan({ env = process.env, now = new Date(), island = '', onFindings = reportFindings } = {}) {
  const file = logStatePath(env);
  const state = loadLogState(file);
  const dir = editorLogDir(env);
  try {
    const found = dir ? scanLogs(state, dir, { now, mount: island ? path.basename(island) : '' }) : [];
    saveLogState(state, file);
    const alert = notifyNewFindings(found, { env, island });
    let report = null;
    try { report = onFindings ? onFindings(found, { env, island, state }) : null; } catch { report = null; }
    return { state, found, file, dir, alert, ...(report ? { report } : {}) };
  } catch (err) {
    return { state, found: [], file, dir, error: err.message };
  }
}

function blindNote(state) {
  return state?.blind ? `This editor cannot see moderation results (last "no backend access" ${state.blind.last_seen}): its own log cannot catch a rejection of an upload made from it. The ledger (an owner page sync, or a resolve recorded from a seat whose editor logged it) is the other source.` : '';
}

/**
 * The upload guard every uploading tool calls first.
 * Returns { ok:true, note? } or { ok:false, code:'moderation_gate', error }.
 * A low-free-RAM warning may be attached. It never changes ok.
 */
const OPT_OUT = new Set(['0', 'false', 'off', 'no']);
export const OPT_OUT_LOG = '[moderation_gate] DISABLED by UEFN_MODERATION_GATE=0; upload not checked against Epic rejections.';

export function moderationGateOptOut(env = process.env) {
  return OPT_OUT.has(String(env?.UEFN_MODERATION_GATE || '').trim().toLowerCase());
}

function withLowFreeRamWarning(result, readFreeRam) {
  let ram = { warnings: [] };
  try {
    ram = lowFreeRamPreflight(readFreeRam ? { readFree: readFreeRam } : {});
  } catch {
    ram = { warnings: [] };
  }
  if (!ram.warnings.length) return result;
  const next = { ...result, warnings: [...(result.warnings || []), ...ram.warnings] };
  if (next.ok) next.note = [next.note, ram.warnings[0].message].filter(Boolean).join(' ');
  return next;
}

export function guardUpload({ projectPath, env = process.env, now = new Date(), log = (m) => process.stderr.write(m + '\n'), readFreeRam } = {}) {
  const finish = (result) => withLowFreeRamWarning(result, readFreeRam);
  if (moderationGateOptOut(env)) {
    log(OPT_OUT_LOG);
    return finish({ ok: true, note: 'moderation gate disabled (UEFN_MODERATION_GATE=0)' });
  }
  const mode = String(env.UEFN_MODERATION_GATE || '').trim().toLowerCase();
  const loc = ledgerLocation({ projectPath, env });
  const scan = runLogScan({ env, now, island: loc.island });
  const notes = [blindNote(scan.state), scan.error ? `Editor log scan failed: ${scan.error}` : ''].filter(Boolean);
  let reasons;
  const stamp = (ledger) => {
    if (stampLogRejections(scan.state, { island: loc.island, ledger })) { try { saveLogState(scan.state, scan.file); } catch { /* the block stands either way */ } }
  };
  if (!loc.file || !existsSync(loc.file)) {
    stamp(undefined);
    reasons = [...logReasons(scan.state, {}), ...uploadReasons(scan.state, {}, { island: loc.island, env })];
    if (!reasons.length && mode !== 'strict') return finish(notes.length ? { ok: true, note: notes.join(' ') } : { ok: true });
    if (mode === 'strict') reasons.push(`No moderation ledger${loc.file ? ` at ${loc.file}` : ' (set UEFN_PROJECT_PATH)'} and UEFN_MODERATION_GATE=strict. The island owner reads ${SANCTIONS_PAGE} and runs moderation_gate action=sync before uploading.`);
  } else {
    try {
      const ledger = loadLedger(loc.file);
      stamp(ledger);
      reasons = [...logReasons(scan.state, ledger), ...uploadReasons(scan.state, ledger, { island: loc.island, env }), ...checkLedger(ledger, { now, contentRoot: contentRootFor(ledger, loc.island), env })];
      if (!requirePageSync(ledger, env)) {
        const stale = pageSyncStaleness(ledger, { now });
        if (stale) notes.push(`${stale} Not blocking: the editor log is the gate.`);
      }
    } catch (err) {
      reasons = [`The moderation ledger at ${loc.file} could not be read (${err.message}).`];
    }
  }
  if (!reasons.length) return finish(notes.length ? { ok: true, note: notes.join(' ') } : { ok: true });
  const fromLog = logReasons(scan.state, {}).length > 0;
  if (scan.alert) notes.unshift(scan.alert.sent ? 'The team was alerted (UEFN_MODERATION_NOTIFY_CMD).' : scan.alert.note);
  if (scan.report?.studio) notes.push('A Studio asset alert is being raised (studio_alert_raise) so the Portal and every agent in the Studio see it; moderation_gate action=scan_logs reports whether it landed.');
  return finish({
    ok: false,
    code: 'moderation_gate',
    error: (fromLog ? `${STOP_TEXT} ` : '') + 'Upload blocked by moderation_gate. Each upload that still contains an asset Epic rejected logs another sanction, and repeated sanctions can suspend publishing even for an unpublished project. ' + reasons.join(' ') + (notes.length ? ' ' + notes.join(' ') : ''),
    reasons,
    ...(scan.alert ? { alert: scan.alert } : {}),
  });
}

// Exact editor / SessionToolset commands that send the project to Epic.
// No prefix wildcard: a quoted "Published ..." or "publisher" is not an upload.
// StartGame, StopSession, and GetSessionStatus are not uploads.
export const UPLOAD_TOOL_NAMES = Object.freeze([
  'StartSession',
  'PushChanges',
  'LaunchSession',
  'UploadPrivateVersion',
  'CreatePrivateVersion',
  'LaunchMemoryCalculation',
]);
const UPLOAD_TOOL_SET = new Set(UPLOAD_TOOL_NAMES);
const UPLOAD_CALL_RE = new RegExp(`(?:^|[^\\w])(?:${UPLOAD_TOOL_NAMES.join('|')})\\s*\\(`);

function isUploadToolName(value) {
  const text = String(value || '').trim();
  if (!text || /[\s'"]/.test(text)) return false;
  const leaf = text.includes('.') ? text.slice(text.lastIndexOf('.') + 1) : text;
  return UPLOAD_TOOL_SET.has(leaf) && (text === leaf || text.endsWith(`.${leaf}`));
}

function skipPythonString(source, i) {
  const c = source[i];
  const triple = source.slice(i, i + 3) === c.repeat(3);
  const q = triple ? c.repeat(3) : c;
  i += q.length;
  while (i < source.length) {
    if (source[i] === '\\') { i += 2; continue; }
    if (source.slice(i, i + q.length) === q) return i + q.length;
    i += 1;
  }
  return source.length;
}

function pythonStringLiterals(source) {
  const out = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (c === '#') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      const start = i;
      const end = skipPythonString(source, i);
      const qLen = source.slice(start, start + 3) === source[start].repeat(3) ? 3 : 1;
      out.push(source.slice(start + qLen, end - qLen));
      i = end;
      continue;
    }
    i += 1;
  }
  return out;
}

function readPythonCall(source, openIndex) {
  let depth = 0;
  let i = openIndex;
  const start = openIndex + 1;
  while (i < source.length) {
    const c = source[i];
    if (c === '#') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      i = skipPythonString(source, i);
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i);
    }
    i += 1;
  }
  return source.slice(start);
}

function identAt(source, index, name) {
  if (source.slice(index, index + name.length) !== name) return false;
  const before = index > 0 ? source[index - 1] : '';
  const after = source[index + name.length] || '';
  if (before && /\w/.test(before)) return false;
  if (after && /\w/.test(after)) return false;
  return true;
}

/**
 * True when relay or Epic Python actually calls an upload command.
 * A comment, a log string, or an unrelated quoted word does not count.
 * Dotted programmatic calls do: execute_tool('Toolset.StartSession', ...).
 */
export function pythonUploads(code) {
  const raw = String(code || '');
  if (UPLOAD_CALL_RE.test(stripPythonLiterals(raw))) return true;
  let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === '#') {
      while (i < raw.length && raw[i] !== '\n') i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      i = skipPythonString(raw, i);
      continue;
    }
    const name = identAt(raw, i, 'execute_tool') ? 'execute_tool' : identAt(raw, i, 'call_tool') ? 'call_tool' : '';
    if (name) {
      let j = i + name.length;
      while (j < raw.length && /[ \t]/.test(raw[j])) j += 1;
      if (raw[j] === '(' && pythonStringLiterals(readPythonCall(raw, j)).some(isUploadToolName)) return true;
      i += name.length;
      continue;
    }
    i += 1;
  }
  return false;
}

function scriptSource(target) {
  const candidates = [target.script, target.arguments?.script];
  for (const raw of candidates) {
    if (typeof raw === 'string' && raw) return raw;
    if (raw && typeof raw === 'object' && typeof raw.content === 'string') return raw.content;
  }
  return '';
}

/**
 * True for an Epic MCP call target that uploads the project.
 * `tool` may be the leaf (`StartSession`) or a dotted name whose last
 * segment is an upload command. Execute Python / programmatic scripts may
 * pass `script` as a string or as Epic's CodeBlock `{ content, language }`.
 */
export function epicTargetUploads(target) {
  if (!target || typeof target !== 'object') return false;
  if (isUploadToolName(target.tool)) return true;
  return pythonUploads(scriptSource(target));
}

/** session_control actions that send the project to Epic. */
export const UPLOADING_SESSION_ACTIONS = Object.freeze(['launch_session', 'push_changes', 'refresh_session']);

/** MCP error result for a blocked upload. */
export function blockedResult(guard, tool) {
  return { content: [{ type: 'text', text: JSON.stringify({ ok: false, code: guard.code, tool, error: guard.error, skill: 'skills/uefn-upload-moderation-gate/SKILL.md' }, null, 2) }], isError: true };
}

/** The Studio alert outcome for a tool answer, waiting at most a few seconds; null when nothing was raised. */
async function studioOutcome(report, waitMs = 8000) {
  if (!report?.studio) return null;
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ pending: true, note: 'Still raising the Studio alert in the background.' }), waitMs); });
  try {
    return await Promise.race([report.studio, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The moderation_gate tool body. */
export async function moderationGate({ action, projectPath, page_text, page_path, module, asset, note, renamed_to, rejected_md5, drop_digest, hash, org_id, project_id, request_id, env = process.env, now = new Date(), log = (m) => process.stderr.write(m + '\n'), readFreeRam } = {}) {
  if (action === 'test_alert') {
    const { localEditorAlertTarget } = await import('./editor-hosted-relay.js');
    const relay = localEditorAlertTarget();
    const scope = org_id !== undefined || project_id !== undefined ? { org_id, project_id } : relay?.scope;
    const localPath = projectPath || relay?.projectPath || env.UEFN_PROJECT_PATH || '';
    return raiseTestAlert({ island: projectIsland(localPath), projectPath: localPath, env, scope, request_id });
  }
  const loc = ledgerLocation({ projectPath, env });
  const ledgerFile = loc.file;
  const where = { ledger: ledgerFile || null, ledger_source: loc.source };
  if (action === 'check' && moderationGateOptOut(env)) {
    const guard = guardUpload({ projectPath, env, now, log, readFreeRam });
    return { ok: true, verdict: 'PASS', disabled: true, ...where, adopted: Boolean(ledgerFile && existsSync(ledgerFile)), note: guard.note, ...(guard.warnings?.length ? { warnings: guard.warnings } : {}) };
  }
  if (action === 'scan_logs' || action === 'ack_log') {
    const scan = runLogScan({ env, now, island: loc.island });
    if (action === 'ack_log') {
      const u = hash && scan.state.unreviewed?.[hash];
      if (!u) return { ok: false, error: `No unreviewed editor moderation message ${hash || '(pass hash)'}.`, unreviewed: Object.keys(scan.state.unreviewed || {}) };
      if (!note || !String(note).trim()) return { ok: false, error: 'note is required: what the message said and what you did (synced the page, fixed X).' };
      u.acked = { at: localIso(now), note: String(note).trim() };
      saveLogState(scan.state, scan.file);
      return { ok: true, acknowledged: hash, state_file: scan.file };
    }
    const ledger = ledgerFile && existsSync(ledgerFile) ? loadLedger(ledgerFile) : {};
    const reasons = [...logReasons(scan.state, ledger), ...uploadReasons(scan.state, ledger, { island: loc.island, env })];
    const studio = await studioOutcome(scan.report);
    return { ok: !reasons.length, verdict: reasons.length ? 'BLOCK' : 'PASS', ...(scan.alert ? { alert: scan.alert } : {}), ...(studio ? { studio_alerts: studio } : {}), ...(scan.report?.toast?.shown ? { toast: true } : {}), ...(reasons.length && logReasons(scan.state, {}).length ? { stop: STOP_TEXT } : {}), logs: scan.dir, last_upload: lastUpload(scan.state, { module: ledger.module, island: loc.island }), state_file: scan.file, found: scan.found.map(([kind, what, line]) => ({ kind, what, line: line.slice(0, 300) })), blind: scan.state.blind || null, reasons, ...(scan.error ? { scan_error: scan.error } : {}) };
  }
  if (!ledgerFile) return { ok: false, error: 'No project. Pass projectPath (island folder or .uefnproject) or set UEFN_PROJECT_PATH.' };
  const exists = existsSync(ledgerFile);
  if (action === 'check') {
    const guard = guardUpload({ projectPath, env, now, log: () => {}, readFreeRam });
    const ram = guard.warnings?.length ? { warnings: guard.warnings } : {};
    if (!exists && guard.ok) return { ok: true, verdict: 'PASS', ...where, adopted: false, note: guard.note, ...ram };
    const reasons = guard.ok ? [] : guard.reasons;
    return { ok: !reasons.length, verdict: reasons.length ? 'BLOCK' : 'PASS', ...where, reasons, ...(guard.note ? { note: guard.note } : {}), ...ram };
  }
  if (action === 'status') {
    if (!exists) return { ok: true, ...where, adopted: false };
    const ledger = loadLedger(ledgerFile);
    return { ok: true, ...where, ...ledgerStatus(ledger, contentRootFor(ledger, loc.island)) };
  }
  const ledger = exists ? loadLedger(ledgerFile) : emptyLedger();
  if (action === 'sync') {
    const text = page_text || (page_path ? readFileSync(page_path, 'utf8') : '');
    if (!text) return { ok: false, error: `Pass page_text (or page_path) with the full text of ${SANCTIONS_PAGE}. Scroll the page to the bottom first: rows load as you scroll.` };
    const contentRoots = loc.island ? await projectContentRoots(loc.island) : [];
    const out = await syncLedger(ledger, text, { module, island: loc.island, contentRoots, rejectedMd5: rejected_md5, now, env });
    const saveNote = saveLedger(ledger, ledgerFile);
    const reasons = checkLedger(ledger, { now, contentRoot: contentRootFor(ledger, loc.island), env });
    return { ok: true, ...where, ...out, verdict: reasons.length ? 'BLOCK' : 'PASS', reasons, ...(saveNote ? { note: saveNote } : {}) };
  }
  if (action === 'resolve') {
    if (!asset) return { ok: false, error: 'asset is required (the path under Content as the editor log or the page shows it).' };
    if (!ledger.assets?.[asset]) {
      // A rejection only the editor log knows (no sanctions-page access): adopt it with the bytes seen at detection.
      const scan = runLogScan({ env, now, island: loc.island });
      stampLogRejections(scan.state, { island: loc.island, ledger });
      const r = scan.state.rejections?.[asset];
      if (r) {
        (ledger.assets ||= {})[asset] = { rule: 'editor log moderation result', status: 'open', first: r.first, last: r.last, seen: [], rejected_md5: r.md5 ? [r.md5] : [], note: '', source: 'editor-log', log_line: String(r.lines?.at(-1) || '').slice(0, 400) };
        try { saveLogState(scan.state, scan.file); } catch { /* the ledger entry is what counts */ }
      }
    }
    const contentRoot = contentRootFor(ledger, loc.island);
    const a = resolveRejection(ledger, asset, { note, renamedTo: renamed_to, dropDigests: drop_digest || [], now, contentRoot });
    const saveNote = saveLedger(ledger, ledgerFile);
    const reasons = checkLedger(ledger, { now, contentRoot, env });
    return { ok: true, ...where, asset, fixed_md5: a.fixed_md5, verdict: reasons.length ? 'BLOCK' : 'PASS', reasons, ...(saveNote ? { note: saveNote } : {}) };
  }
  return { ok: false, error: `Unknown action ${action}. Use check, sync, resolve, status, scan_logs, ack_log or test_alert.` };
}

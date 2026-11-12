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
// No ledger at all = gate not adopted: uploads pass with a note, unless
// UEFN_MODERATION_GATE=strict. UEFN_MODERATION_GATE=0 turns the gate off (logged).

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stripPythonLiterals } from './python-scripting.js';
import { listStagedModules, pickStagedModule, projectContentRoots } from './verse-file-budget.js';

export const SANCTIONS_PAGE = 'https://safety.epicgames.com/sanctions-and-appeals/my-sanctions-and-appeals';
export const DEFAULT_MAX_SYNC_AGE_HOURS = 24;
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

// Verified against the live page layout (whitespace-collapsed main text).
const ASSET_RE = new RegExp(
  'A UEFN asset rejection - (?<module>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})'
  + 'v(?<version>\\d+)\\s+\\.\\./\\.\\./Plugins/GameFeatures/\\k<module>/Content/(?<rel>\\S+?\\.uasset)\\s+'
  + '(?<state>[A-Za-z]+)\\s+(?<date>[A-Z][a-z]{2} \\d{1,2} \\d{4} - \\d{1,2}:\\d{2} [AP]M)'
  + '.*?regarding (?<rule>.+?) in your', 'g');

/** 'Nov 7 2026 - 03:52 PM' (the viewer's local time) -> ISO string. */
export function parsePageDate(text) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}) (\d{4}) - (\d{1,2}):(\d{2}) ([AP])M$/.exec(String(text).trim());
  if (!m || !(m[1] in MONTHS)) throw new Error(`Unrecognized sanctions date: ${text}`);
  let hour = Number(m[4]) % 12;
  if (m[6] === 'P') hour += 12;
  return new Date(Number(m[3]), MONTHS[m[1]], Number(m[2]), hour, Number(m[5])).toISOString();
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

export function ledgerPath({ projectPath, env = process.env, pathImpl = path } = {}) {
  const override = String(env?.UEFN_MODERATION_LEDGER || '').trim();
  if (override) return pathImpl.resolve(override);
  const island = projectIsland(projectPath || env?.UEFN_PROJECT_PATH || '', pathImpl);
  return island ? pathImpl.join(island, '.uefn-mcp', 'moderation-ledger.json') : '';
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
  return { version: 1, page: SANCTIONS_PAGE, max_sync_age_hours: DEFAULT_MAX_SYNC_AGE_HOURS, module: null, content_root: null, last_page_sync: null, assets: {} };
}

export function loadLedger(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function saveLedger(ledger, ledgerFile) {
  mkdirSync(path.dirname(ledgerFile), { recursive: true });
  writeFileSync(ledgerFile, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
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

/**
 * Merge sanctions page text into the ledger. Rejected digest per asset: the local file's
 * MD5 when the file is not newer than the verdict (it still holds the uploaded bytes),
 * plus any explicit rejectedMd5 values. Returns { changes, module, how }.
 */
export async function syncLedger(ledger, pageText, { module, island, contentRoots = [], rejectedMd5 = {}, now = new Date(), env = process.env } = {}) {
  const all = parseSanctionsPage(pageText);
  if (!all.length && !/sanction/i.test(String(pageText))) {
    throw new Error('This does not look like the sanctions page text (no sanction rows found). Copy the whole page from ' + SANCTIONS_PAGE);
  }
  if (!ledger.module) {
    const picked = await resolveModule(all, { module, island, contentRoots, env });
    if (!picked.module && all.length) {
      throw new Error(`Several projects appear on the page (${picked.candidates.join(', ')}). Pass module=<id> (the GUID after GameFeatures/ in this project's rows).`);
    }
    ledger.module = picked.module;
    ledger.module_how = picked.how;
  }
  const rows = all.filter((r) => r.module === ledger.module);
  if (!ledger.content_root) ledger.content_root = pickContentRoot(rows, contentRoots);
  const changes = [];
  for (const r of rows) {
    let a = ledger.assets[r.rel];
    if (!a) {
      a = ledger.assets[r.rel] = { rule: r.rule, status: 'open', first: r.when, last: r.when, seen: [], rejected_md5: [], note: '' };
      changes.push(`NEW rejection: ${r.rel} (${r.rule})`);
    }
    const key = `${r.version}@${r.when}`;
    if (a.seen.includes(key)) continue;
    a.seen.push(key);
    if (r.when < a.first) a.first = r.when;
    if (r.when > a.last) a.last = r.when;
    const file = fileOrNull(ledger.content_root, r.rel);
    if (file && statSync(file).mtime <= new Date(r.when)) {
      const d = md5File(file);
      if (!a.rejected_md5.includes(d)) a.rejected_md5.push(d);
    } else if (!a.rejected_md5.length) {
      a.digest_note = 'Local file changed after the verdict (or is missing): pass rejected_md5 if you know the uploaded bytes.';
    }
    if (a.status === 'resolved' && a.resolved_at && r.when > a.resolved_at) {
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
      if (/^[0-9A-F]{32}$/.test(up) && !a.rejected_md5.includes(up)) a.rejected_md5.push(up);
    }
  }
  ledger.last_page_sync = now.toISOString();
  return { changes, module: ledger.module, how: ledger.module_how, rows: rows.length, other_project_rows: all.length - rows.length };
}

/** Reasons to block an upload; [] = pass. */
export function checkLedger(ledger, { now = new Date() } = {}) {
  const reasons = [];
  const maxAge = Number(ledger.max_sync_age_hours ?? DEFAULT_MAX_SYNC_AGE_HOURS);
  if (!ledger.last_page_sync) {
    reasons.push(`The moderation ledger was never synced with the sanctions page (${SANCTIONS_PAGE}).`);
  } else {
    const age = (now - new Date(ledger.last_page_sync)) / 3_600_000;
    if (age > maxAge) {
      reasons.push(`The ledger was last synced with the sanctions page ${age.toFixed(1)} h ago (limit ${maxAge} h). Rejections arrive up to a day after an upload: read the page and run moderation_gate action=sync.`);
    }
  }
  for (const [rel, a] of Object.entries(ledger.assets || {}).sort()) {
    if (a.status !== 'resolved') {
      reasons.push(`OPEN rejection (${a.rule}): ${rel}. Fix or remove it, then moderation_gate action=resolve.`);
      continue;
    }
    const bad = new Set(a.rejected_md5 || []);
    if (!bad.size) continue;
    for (const p of [rel, a.renamed_to].filter(Boolean)) {
      const f = fileOrNull(ledger.content_root, p);
      if (f && bad.has(md5File(f))) reasons.push(`REGRESSED: ${p} has the exact bytes Epic rejected (${a.rule}).`);
    }
  }
  return reasons;
}

export function resolveRejection(ledger, rel, { note, renamedTo, dropDigests = [], now = new Date() } = {}) {
  const a = ledger.assets?.[rel];
  if (!a) throw new Error(`No rejection recorded for ${rel}.`);
  if (!note || !String(note).trim()) throw new Error('note is required: say what fixed it (change list, commit, what changed in the art).');
  for (const d of dropDigests) {
    const up = String(d).toUpperCase();
    const i = a.rejected_md5.indexOf(up);
    if (i >= 0) { a.rejected_md5.splice(i, 1); (a.dropped_md5 ||= []).push(up); }
  }
  const bad = new Set(a.rejected_md5);
  for (const p of [rel, renamedTo].filter(Boolean)) {
    const f = fileOrNull(ledger.content_root, p);
    if (f && bad.has(md5File(f))) throw new Error(`${p} still has the rejected bytes; change or remove it first.`);
  }
  a.status = 'resolved';
  a.resolved_at = now.toISOString();
  if (renamedTo) a.renamed_to = renamedTo;
  const f = fileOrNull(ledger.content_root, renamedTo || rel);
  a.fixed_md5 = f ? md5File(f) : 'REMOVED';
  a.note = String(note).trim();
  return a;
}

export function ledgerStatus(ledger) {
  return {
    module: ledger.module,
    content_root: ledger.content_root,
    last_page_sync: ledger.last_page_sync,
    max_sync_age_hours: ledger.max_sync_age_hours,
    assets: Object.entries(ledger.assets || {}).map(([rel, a]) => ({ rel, status: a.status, rule: a.rule, rows_seen: a.seen.length, first: a.first, last: a.last, rejected_md5: a.rejected_md5, note: a.note })),
  };
}

/**
 * The upload guard every uploading tool calls first.
 * Returns { ok:true, note? } or { ok:false, code:'moderation_gate', error }.
 */
const OPT_OUT = new Set(['0', 'false', 'off', 'no']);
export const OPT_OUT_LOG = '[moderation_gate] DISABLED by UEFN_MODERATION_GATE=0; upload not checked against Epic rejections.';

export function moderationGateOptOut(env = process.env) {
  return OPT_OUT.has(String(env?.UEFN_MODERATION_GATE || '').trim().toLowerCase());
}

export function guardUpload({ projectPath, env = process.env, now = new Date(), log = (m) => process.stderr.write(m + '\n') } = {}) {
  if (moderationGateOptOut(env)) {
    log(OPT_OUT_LOG);
    return { ok: true, note: 'moderation gate disabled (UEFN_MODERATION_GATE=0)' };
  }
  const mode = String(env.UEFN_MODERATION_GATE || '').trim().toLowerCase();
  const path = ledgerPath({ projectPath, env });
  if (!path || !existsSync(path)) {
    if (mode === 'strict') {
      return { ok: false, code: 'moderation_gate', error: `No moderation ledger${path ? ` at ${path}` : ' (set UEFN_PROJECT_PATH)'} and UEFN_MODERATION_GATE=strict. Read ${SANCTIONS_PAGE} and run moderation_gate action=sync before uploading.` };
    }
    return { ok: true, note: `No moderation ledger yet. Epic moderates private uploads; after uploading, read ${SANCTIONS_PAGE} and run moderation_gate action=sync so a rejected asset is never uploaded again (skills/uefn-upload-moderation-gate).` };
  }
  let reasons;
  try {
    reasons = checkLedger(loadLedger(path), { now });
  } catch (err) {
    reasons = [`The moderation ledger at ${path} could not be read (${err.message}).`];
  }
  if (!reasons.length) return { ok: true };
  return {
    ok: false,
    code: 'moderation_gate',
    error: 'Upload blocked by moderation_gate. Each upload that still contains an asset Epic rejected logs another sanction, and repeated sanctions can suspend publishing even for an unpublished project. ' + reasons.join(' '),
    reasons,
  };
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

/** The moderation_gate tool body. */
export async function moderationGate({ action, projectPath, page_text, page_path, module, asset, note, renamed_to, rejected_md5, drop_digest, env = process.env, now = new Date(), log = (m) => process.stderr.write(m + '\n') } = {}) {
  const ledgerFile = ledgerPath({ projectPath, env });
  if (action === 'check' && moderationGateOptOut(env)) {
    const guard = guardUpload({ projectPath, env, now, log });
    return { ok: true, verdict: 'PASS', disabled: true, ledger: ledgerFile || null, adopted: Boolean(ledgerFile && existsSync(ledgerFile)), note: guard.note };
  }
  if (!ledgerFile) return { ok: false, error: 'No project. Pass projectPath (island folder or .uefnproject) or set UEFN_PROJECT_PATH.' };
  const exists = existsSync(ledgerFile);
  if (action === 'check') {
    if (!exists) return { ok: true, ledger: ledgerFile, adopted: false, note: guardUpload({ projectPath, env, now, log: () => {} }).note };
    const reasons = checkLedger(loadLedger(ledgerFile), { now });
    return { ok: !reasons.length, verdict: reasons.length ? 'BLOCK' : 'PASS', ledger: ledgerFile, reasons };
  }
  if (action === 'status') {
    if (!exists) return { ok: true, ledger: ledgerFile, adopted: false };
    return { ok: true, ledger: ledgerFile, ...ledgerStatus(loadLedger(ledgerFile)) };
  }
  const ledger = exists ? loadLedger(ledgerFile) : emptyLedger();
  if (action === 'sync') {
    const text = page_text || (page_path ? readFileSync(page_path, 'utf8') : '');
    if (!text) return { ok: false, error: `Pass page_text (or page_path) with the full text of ${SANCTIONS_PAGE}. Scroll the page to the bottom first: rows load as you scroll.` };
    const island = projectIsland(projectPath || env.UEFN_PROJECT_PATH || '');
    const contentRoots = island ? await projectContentRoots(island) : [];
    const out = await syncLedger(ledger, text, { module, island, contentRoots, rejectedMd5: rejected_md5, now, env });
    saveLedger(ledger, ledgerFile);
    const reasons = checkLedger(ledger, { now });
    return { ok: true, ledger: ledgerFile, ...out, verdict: reasons.length ? 'BLOCK' : 'PASS', reasons };
  }
  if (action === 'resolve') {
    if (!asset) return { ok: false, error: 'asset is required (the path under Content as the page shows it).' };
    const a = resolveRejection(ledger, asset, { note, renamedTo: renamed_to, dropDigests: drop_digest || [], now });
    saveLedger(ledger, ledgerFile);
    const reasons = checkLedger(ledger, { now });
    return { ok: true, ledger: ledgerFile, asset, fixed_md5: a.fixed_md5, verdict: reasons.length ? 'BLOCK' : 'PASS', reasons };
  }
  return { ok: false, error: `Unknown action ${action}. Use check, sync, resolve or status.` };
}

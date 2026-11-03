import { readdirSync } from 'fs';
import { join } from 'path';
import { CONFIG } from './config.js';

// VerseBuild: Error: C:/GameDev/.../file.verse(55,43, 55,60): Script error 3506: Unknown member `UW_CamcorderPower` in `VhsSystem`.
// Note: UEFN duplicates errors with slightly different formatting (extra space before colon). We deduplicate.
const VERSE_ERROR_RE = /^.*VerseBuild:\s*(Error|Warning):\s*(.+?\.verse)\((\d+),(\d+),\s*(\d+),(\d+)\)\s*:?\s*Script error (\d+):\s*(.+)$/;

// LogVerse: Error: Verse-Scripts-ResourceSystem-log_resources: (Rolling Back) DUPLICATE RESOURCE NAME ...
const RUNTIME_ERROR_RE = /^.*LogVerse:\s*(Error|Warning):\s*(.+)$/;

/**
 * Parse a single VerseBuild error/warning line.
 * Returns null if line doesn't match.
 */
export function parseVerseBuildLine(line) {
  const m = line.match(VERSE_ERROR_RE);
  if (!m) return null;

  const filePath = m[2].replace(/\\/g, '/');
  const shortPath = filePath.startsWith(CONFIG.projectRoot)
    ? filePath.slice(CONFIG.projectRoot.length)
    : filePath;

  return {
    severity: m[1].toLowerCase(),
    file: shortPath,
    fullPath: filePath,
    line: parseInt(m[3], 10),
    col: parseInt(m[4], 10),
    endLine: parseInt(m[5], 10),
    endCol: parseInt(m[6], 10),
    code: parseInt(m[7], 10),
    message: m[8].trim(),
  };
}

/**
 * Parse a LogVerse runtime error line.
 */
export function parseRuntimeErrorLine(line) {
  const m = line.match(RUNTIME_ERROR_RE);
  if (!m) return null;
  return {
    severity: m[1].toLowerCase(),
    message: m[2].trim(),
  };
}

/**
 * Deduplicate parsed errors. UEFN often emits the same error twice with
 * slightly different formatting (with/without extra space before colon).
 */
export function deduplicateErrors(errors) {
  const seen = new Set();
  return errors.filter(e => {
    const key = `${e.file}:${e.line}:${e.col}:${e.code}:${e.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Revision-control check-in crashes. Epic staff (forum 2845194, 2026-10-28):
// crashes since Oct 24 are Windows STATUS_DEVICE_DATA_ERROR (0xC000009C) when
// revision control reads project files. 0xc0000006 is STATUS_IN_PAGE_ERROR, the
// Unhandled Exception on that same check-in crash. "Failed reading from
// packstore file" is the same disk-read class. Guidance is the staff steps.
// This module never deletes .lore.backup.
const DISK_HEALTH_FORUM =
  'https://forums.unrealengine.com/t/uefn-42-40-crashing-when-performing-a-check-in-to-revision-control/2845194';

export const DISK_HEALTH_SIGNALS = [
  { id: '0xC000009C', re: /0xC000009C\b/i, status: 'STATUS_DEVICE_DATA_ERROR' },
  { id: '0xc0000006', re: /0xC0000006\b/i, status: 'STATUS_IN_PAGE_ERROR' },
  { id: 'packstore_read', re: /Failed reading from packstore file/i, status: null },
];

export const REVISION_CONTROL_DISK_HEALTH = {
  id: 'revision_control_disk_health',
  skill: 'uefn-p4',
  summary:
    'Revision control failed while reading project files from disk. Epic staff attributed check-in crashes since Oct 24 to Windows STATUS_DEVICE_DATA_ERROR (0xC000009C). 0xc0000006 is STATUS_IN_PAGE_ERROR, the Unhandled Exception on that check-in crash. "Failed reading from packstore file" is the same disk-read class. Details: get_skill(\'uefn-p4\').',
  guidance: [
    'Back up anything not checked in onto a different drive. Files that fail to copy are the damaged ones.',
    'Check that drive\'s health, then run chkdsk /r from an admin prompt.',
    'Move the projects folder to a healthy drive, download the project fresh from revision control, copy the changes back, and check in.',
  ],
  loreBackup:
    'A project .lore.backup folder is revision-control content. Deleting it is human-gated. This client only reports it and does not delete it.',
  autoDelete: false,
  forum: DISK_HEALTH_FORUM,
};

// Content-service refusal for a GameFeatureSet the service no longer serves.
// delmargfs is the retired Rocket Racing set named in forum 2845811. There is
// no client migrate/reset. Do not invent one.
const GAMEFEATURESET_FORUM = 'https://forums.unrealengine.com/t/2845811';

const GAMEFEATURESET_SIGNALS = [
  { id: 'FailedToGenerateContentPackage', re: /ContentBeaconV2\.FailedToGenerateContentPackage/i },
  { id: 'gamefeatureset_unavailable', re: /gamefeatureset_unavailable/i },
  { id: 'activities_unavailable', re: /Gamefeatureset-related activities are unavailable/i },
];

const GAMEFEATURESET_SUMMARY =
  'Content-service gamefeatureset_unavailable: a GameFeatureSet is unavailable, so content package generation fails (ContentBeaconV2.FailedToGenerateContentPackage). This is not a local Verse or asset failure. No client remediation. Details: get_skill(\'uefn-performance-audit\').';

const GAMEFEATURESET_DELMARGFS_SUMMARY =
  'Content-service gamefeatureset_unavailable for delmargfs, a retired Rocket Racing GameFeatureSet. Launch and publish fail at ContentBeaconV2.FailedToGenerateContentPackage. This is not a local Verse or asset failure. No client remediation. Details: get_skill(\'uefn-performance-audit\').';

function gameFeatureSetIssue(retired) {
  return {
    id: 'gamefeatureset_unavailable',
    skill: 'uefn-performance-audit',
    summary: retired ? GAMEFEATURESET_DELMARGFS_SUMMARY : GAMEFEATURESET_SUMMARY,
    remediation: null,
    forum: GAMEFEATURESET_FORUM,
  };
}

function isGameFeatureSetUnavailable(text) {
  const unavailable = /gamefeatureset_unavailable/i.test(text)
    || /Gamefeatureset-related activities are unavailable/i.test(text);
  if (unavailable) return true;
  // The beacon failure names this class only when a GameFeatureSet is in the same line.
  return /ContentBeaconV2\.FailedToGenerateContentPackage/i.test(text)
    && (/gamefeatureset/i.test(text) || /delmargfs/i.test(text));
}

// Stuck In-Island Transactions check (Epic FORT-1181959). Both publish
// wordings share one substring. A module that exceeds processing time is the
// same check. Versions uploaded during the outage are not reprocessed.
// Do not delete transactions or change Verse.
export const IN_ISLAND_TRANSACTION_HINT =
  'Stuck In-Island Transactions check (Epic FORT-1181959): upload a new private version and rerun the memory check; versions uploaded during the outage are not reprocessed. Do not delete transactions or change Verse.';

const IN_ISLAND_RELEASE_SUBSTRING =
  "You can't create a new release with this version because it has in-island transaction errors";

// Module id is the only variable token. The rest of the sentence is fixed.
const MODULE_PROCESSING_TIME_RE =
  /Module\s+(\S+)\s+has exceeded the expected processing time\.\s*Please report this issue/i;

// Same sentence with an optional module id, used when a second marker decides
// which issue it is. "Module has exceeded …" (no id) still matches.
const MODULE_EXCEEDED_TIME_RE =
  /Module(?:\s+(\S+))?\s+has exceeded the expected processing time/gi;

const HEX_UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

// Published/private version cook on the linux-server-vm artifact. A launch
// session uses linux-server and must not match. Matchmaking Error 1.7 alone
// must not match.
export const LINUX_SERVER_VM_COOK_HINT =
  'Published/private version cook failed on linux-server-vm (launch sessions may still cook). Confirm a launch-session cook works, upload one fresh private version, then file an Epic bug with the cookJobId and module id. No project edit is known to fix this.';

const LINUX_SERVER_VM_COOK_SIGNALS = [
  { id: 'content_service_cook_failure', re: /errors\.com\.epicgames\.content-service\.cook_failure/i },
  { id: 'cookplugin_cookfailure', re: /errors\.com\.epicgames\.cookplugin\.cookfailure/i },
  { id: 'FailedToBuildManifestServer', re: /ContentBeaconV2\.FailedToBuildManifestServer/i },
];

const COOK_JOB_ID_RE = new RegExp(
  `\\bcookJobId\\s*[:=]?\\s*["']?((?:${HEX_UUID})(?:\\s*;\\s*${HEX_UUID})*)`,
  'gi',
);
const COOK_MODULE_RE = new RegExp(`failed to cook module\\s+(${HEX_UUID})`, 'gi');
const LABELED_MODULE_ID_RE = new RegExp(
  `\\bmodule(?:\\s+|_)?id\\s*[:=]\\s*["']?(${HEX_UUID})`,
  'gi',
);

// Private version stuck in Processing. The module-time sentence is shared with
// in-island transactions; the release sentence keeps that issue instead.
export const PRODUCT_DISCOVERY_PENDING_HINT =
  'Private version stuck in Processing (product discovery pending; Epic-side stall). Upload one new private version; report to Epic if it stays on Processing.';

const PRODUCT_DISCOVERY_PENDING_RE = /publishing_with_product_discovery_pending/i;

function normalizedApostrophes(text) {
  return text.replace(/[\u2018\u2019]/g, "'");
}

function hasInIslandTransactionString(text) {
  return normalizedApostrophes(text).toLowerCase().includes(IN_ISLAND_RELEASE_SUBSTRING.toLowerCase());
}

function pushUnique(list, value) {
  if (value && !list.includes(value)) list.push(value);
}

function inIslandTransactionIssue(text) {
  const normalized = normalizedApostrophes(text);
  const signals = [];
  const moduleIds = [];
  if (hasInIslandTransactionString(text)) signals.push('in_island_transaction_errors');
  for (const match of normalized.matchAll(new RegExp(MODULE_PROCESSING_TIME_RE.source, 'gi'))) {
    if (!signals.includes('module_processing_time')) signals.push('module_processing_time');
    pushUnique(moduleIds, match[1]);
  }
  if (!signals.length) return null;
  return {
    id: 'in_island_transactions',
    skill: 'uefn-epic-update-troubleshooting',
    hint: IN_ISLAND_TRANSACTION_HINT,
    summary: `${IN_ISLAND_TRANSACTION_HINT} Details: get_skill('uefn-epic-update-troubleshooting').`,
    signals,
    ...(moduleIds.length ? { moduleIds } : {}),
    line: text.trim(),
  };
}

function captureCookJobIds(text) {
  const ids = [];
  for (const match of text.matchAll(new RegExp(COOK_JOB_ID_RE.source, 'gi'))) {
    for (const id of match[1].split(/\s*;\s*/)) pushUnique(ids, id);
  }
  return ids;
}

function captureCookModuleIds(text) {
  const ids = [];
  for (const re of [COOK_MODULE_RE, LABELED_MODULE_ID_RE]) {
    for (const match of text.matchAll(new RegExp(re.source, 'gi'))) pushUnique(ids, match[1]);
  }
  return ids;
}

function linuxServerVmCookIssue(text) {
  if (!/linux-server-vm/i.test(text)) return null;
  const signals = LINUX_SERVER_VM_COOK_SIGNALS.filter((s) => s.re.test(text)).map((s) => s.id);
  if (!signals.length) return null;
  const cookJobIds = captureCookJobIds(text);
  const moduleIds = captureCookModuleIds(text);
  return {
    id: 'linux_server_vm_cook_failure',
    skill: 'uefn-epic-update-troubleshooting',
    hint: LINUX_SERVER_VM_COOK_HINT,
    summary: `${LINUX_SERVER_VM_COOK_HINT} Details: get_skill('uefn-epic-update-troubleshooting').`,
    signals,
    ...(cookJobIds.length ? { cookJobIds } : {}),
    ...(moduleIds.length ? { moduleIds } : {}),
    line: text.trim(),
  };
}

function productDiscoveryPendingStall(text) {
  if (hasInIslandTransactionString(text)) return null;
  if (!PRODUCT_DISCOVERY_PENDING_RE.test(text)) return null;
  const moduleIds = [];
  let matched = false;
  for (const match of text.matchAll(new RegExp(MODULE_EXCEEDED_TIME_RE.source, 'gi'))) {
    matched = true;
    if (match[1] && !/^has$/i.test(match[1])) pushUnique(moduleIds, match[1]);
  }
  if (!matched) return null;
  return {
    id: 'product_discovery_pending_stall',
    skill: 'uefn-epic-update-troubleshooting',
    hint: PRODUCT_DISCOVERY_PENDING_HINT,
    summary: `${PRODUCT_DISCOVERY_PENDING_HINT} Details: get_skill('uefn-epic-update-troubleshooting').`,
    signals: ['module_processing_time', 'publishing_with_product_discovery_pending'],
    ...(moduleIds.length ? { moduleIds } : {}),
    line: text.trim(),
  };
}

// 43.00 publish blockers (community forum reports, Nov 1-2 2026). Each matcher
// needs two fixed markers on the same line so generic strings ("forbidden",
// "Ambiguous identifier", "Script error 3587" alone) never match.
export const MEMORY_CALC_PROFILING_FORBIDDEN_HINT =
  'Memory calculation ran but the result was not saved (content-service 403, missing content-service:profiling UPDATE; Epic FORT-1185415). Server-side. Epic released a fix on Nov 1, 2026: rerun Launch Memory Calculation on a fresh private version. If the Publish dialog still says Memory Usage: Action Needed, attach fresh logs to the forum thread. No project edit fixes this.';

export const MEMORY_CALC_MODULE_NOT_FOUND_HINT =
  'Memory calculation failed: content-service module_not_found (Epic FORT-1185425). Server-side, no client fix. A MemoryManifest.json path usually points at referenced Epic content, not your module. Epic reported a deployed fix on Nov 2, 2026: retry once, then send logs to the forum thread.';

export const VERSE_PROGRESSION_3587_HINT =
  'Script error 3587 on /Verse.org/Progression in Creator Portal validation (Epic FORT-1185445, unconfirmed). The 43.00 digest does contain /Verse.org/Progression, and the same code builds in UEFN, so the validator is rejecting a module that exists. A live island built from it can show CONTENT DOWNLOAD ERROR (#2). No confirmed project fix: do not delete the using line to pass validation. Follow the forum thread and add your project ID. Details: get_skill(\'uefn-verse-pitfalls\').';

export const AMBIGUOUS_PUBLISH_IDENTIFIER_HINT =
  'Publish validation found an ambiguous identifier. Since 43.00, folders with reflected assets are visible project-wide, so two folders with the same name collide. Run scan_duplicate_folder_names, rename one folder or qualify the Verse reference, then upload a new private version. If every error is under sys/published (the live release), no upload fixes it: report it to Epic. Details: get_skill(\'uefn-epic-update-troubleshooting\').';

export const VERSE_LAST_BUILTIN_3588_HINT =
  'Script error 3588 Ambiguous identifier on Last (Epic FORT-1185964, Unconfirmed). 43.00 added a built-in array Last[], so a local, field or parameter named Last now fails on every use. Rename the declaration and its uses (for example LastValue); Arr.Last[] itself is fine. No tool renames it. Details: get_skill(\'uefn-verse-pitfalls\').';

export const STALE_PUBLISHED_MODULE_HINT =
  'Every path in this Ambiguous identifier error is under sys/published, the version that was live before 43.00 (Epic FORT-1185886 / FORT-1187058, Unconfirmed). The candidate is not what failed: do not keep changing or re-uploading it. Report the island code, candidate link and error to Epic and ask for the published-module check to be re-baselined. Details: get_skill(\'uefn-epic-update-troubleshooting\').';

export const VERSE_LSP_AWAIT_FALSE_HINT =
  'Verse language server (VS Code) false error on Await() for an event or listenable (Epic v43.00 known issue, FORT-1185403). UEFN compiles this code. Not a build failure and not a Verse error count: trust compile_project / get_verse_errors, and do not rewrite working Await() calls. The separate "race macro must be async" squiggle is not this issue. Details: get_skill(\'uefn-verse-pitfalls\').';

const ISSUE_FORUM = {
  verse_last_builtin_3588: 'https://forums.unrealengine.com/t/2848989',
  verse_lsp_await_false_error: 'https://forums.unrealengine.com/t/2849198',
  memory_calc_profiling_forbidden: 'https://forums.unrealengine.com/t/2848304',
  memory_calc_module_not_found: 'https://forums.unrealengine.com/t/2848393',
  verse_progression_scope_3587: 'https://forums.unrealengine.com/t/2848469',
  publish_ambiguous_identifier: 'https://forums.unrealengine.com/t/2848913',
};

const PITFALL_ISSUES = new Set(['verse_progression_scope_3587', 'verse_last_builtin_3588', 'verse_lsp_await_false_error']);

function normalizedQuotes(text) {
  return text.replace(/[\u2018\u2019\u201C\u201D]/g, "'");
}

function publishBlockerIssue(id, hint, extra = {}) {
  return {
    id,
    skill: PITFALL_ISSUES.has(id) ? 'uefn-verse-pitfalls' : 'uefn-epic-update-troubleshooting',
    hint,
    summary: hint,
    forum: ISSUE_FORUM[id],
    autoDelete: false,
    ...extra,
  };
}

function memoryCalcIssues(text) {
  const t = normalizedQuotes(text);
  const out = [];
  const missingPerm = /Missing required permission\s*'?content-service:profiling UPDATE/i.test(t);
  const forbiddenReport = /Memory calculation not reported/i.test(t)
    && /errors\.com\.epicgames\.content-service\.forbidden/i.test(t);
  if (missingPerm || forbiddenReport) {
    const signals = [];
    if (missingPerm) signals.push('missing_profiling_permission');
    if (forbiddenReport) signals.push('memory_calculation_not_reported');
    if (/add-profile\/link\//i.test(t)) signals.push('add_profile_link');
    out.push(publishBlockerIssue('memory_calc_profiling_forbidden', MEMORY_CALC_PROFILING_FORBIDDEN_HINT, {
      signals, ticket: 'FORT-1185415', line: text.trim(),
    }));
  }
  if (/Memory calculation failed/i.test(t) && /errors\.com\.epicgames\.content-service\.module_not_found/i.test(t)) {
    const signals = ['module_not_found'];
    const manifest = /MemoryManifest\.json/i.test(t);
    if (manifest) signals.push('memory_manifest');
    const artifact = t.match(new RegExp(`/artifact/(${HEX_UUID})`, 'i'));
    const job = t.match(new RegExp(`/job/(${HEX_UUID})`, 'i'));
    out.push(publishBlockerIssue('memory_calc_module_not_found', MEMORY_CALC_MODULE_NOT_FOUND_HINT, {
      signals,
      ticket: 'FORT-1185425',
      ...(artifact ? { artifactId: artifact[1] } : {}),
      ...(job ? { cookJobId: job[1] } : {}),
      line: text.trim(),
    }));
  }
  return out;
}

function progression3587Issue(text) {
  const t = normalizedQuotes(text);
  if (!/Script error 3587/i.test(t)) return null;
  if (!/identifier 'Progression' in \/Verse\.org does not refer to a logical scope/i.test(t)) return null;
  return publishBlockerIssue('verse_progression_scope_3587', VERSE_PROGRESSION_3587_HINT, {
    signals: ['script_error_3587', 'verse_org_progression'],
    ticket: 'FORT-1185445',
    line: text.trim(),
  });
}

function ambiguousPublishIssue(text) {
  const t = normalizedQuotes(text);
  if (!/verse_validate_publish_error/i.test(t)) return null;
  if (!/Ambiguous identifier;?\s*could be/i.test(t)) return null;
  const signals = ['verse_validate_publish_error', 'ambiguous_identifier'];
  const liveRelease = /[\\/]sys[\\/]published[\\/]/i.test(t);
  if (liveRelease) signals.push('sys_published');
  // FORT-1185886: every .verse path on the line is the stale live module.
  const versePaths = t.match(/[^\s"'(]+\.verse\b/gi) || [];
  const stale = liveRelease && versePaths.length > 0
    && versePaths.every((p) => /[\\/]sys[\\/]published[\\/]/i.test(p));
  if (stale) signals.push('stale_published_module');
  const names = [];
  for (const m of t.matchAll(/:\)\s*([A-Za-z_][A-Za-z0-9_]*)/g)) pushUnique(names, m[1]);
  return publishBlockerIssue('publish_ambiguous_identifier', AMBIGUOUS_PUBLISH_IDENTIFIER_HINT, {
    signals,
    liveRelease,
    ...(stale ? { stalePublishedModule: true, ticket: 'FORT-1185886', staleHint: STALE_PUBLISHED_MODULE_HINT } : {}),
    ...(names.length ? { identifiers: names } : {}),
    line: text.trim(),
  });
}

function lastBuiltin3588Issue(text) {
  const t = normalizedQuotes(text);
  if (!/Script error 3588\b/i.test(t)) return null;
  if (!/Ambiguous identifier/i.test(t)) return null;
  if (!/operator\s*'\.Last'/.test(t)) return null;
  return publishBlockerIssue('verse_last_builtin_3588', VERSE_LAST_BUILTIN_3588_HINT, {
    signals: ['script_error_3588', 'operator_last'],
    ticket: 'FORT-1185964',
    line: text.trim(),
  });
}

// LSP-only Await() squiggles (43.00 known issue, origin FORT-1185403). Never a
// UEFN VerseBuild line: a VerseBuild error with the same words is a real
// compile failure. Await must be the whole member name (not AwaitSomething).
// "All the top level expressions in a race macro must be async" is a neighbor
// squiggle and a real compile error in other files, so it does not match.
const LSP_AWAIT_FALSE_RE = [
  /Invalid access of internal function \(\/Verse\.org\/Verse\/event:\)Await\b/,
  /Unknown member `?Await(?!\w)`? in `?listenable\(/,
];

function lspAwaitFalseIssue(text) {
  if (/VerseBuild:/.test(text)) return null;
  if (!LSP_AWAIT_FALSE_RE.some((re) => re.test(text))) return null;
  return publishBlockerIssue('verse_lsp_await_false_error', VERSE_LSP_AWAIT_FALSE_HINT, {
    signals: ['verse_lsp', 'await_false_error'],
    ticket: 'FORT-1185403',
    severity: 'info',
    buildFailure: false,
    line: text.trim(),
  });
}

/**
 * Map one log line onto a known editor/URC failure.
 * Returns [] when the line is ordinary Verse or an unrecognized error.
 * Each hit is a fresh object. autoDelete is never true.
 */
export function matchKnownLogIssues(line) {
  const text = String(line ?? '');
  if (!text.trim()) return [];
  const out = [];
  const diskSignals = DISK_HEALTH_SIGNALS.filter((s) => s.re.test(text));
  if (diskSignals.length) {
    out.push({
      ...REVISION_CONTROL_DISK_HEALTH,
      guidance: [...REVISION_CONTROL_DISK_HEALTH.guidance],
      signals: diskSignals.map((s) => s.id),
      statuses: diskSignals.map((s) => s.status).filter(Boolean),
      line: text.trim(),
      autoDelete: false,
    });
  }
  if (isGameFeatureSetUnavailable(text)) {
    const retired = /delmargfs/i.test(text);
    const signals = GAMEFEATURESET_SIGNALS.filter((s) => s.re.test(text)).map((s) => s.id);
    out.push({
      ...gameFeatureSetIssue(retired),
      signals,
      line: text.trim(),
      ...(retired ? { gameFeatureSet: 'delmargfs', retired: true } : {}),
    });
  }
  const stall = productDiscoveryPendingStall(text);
  if (stall) out.push(stall);
  else {
    const transactions = inIslandTransactionIssue(text);
    if (transactions) out.push(transactions);
  }
  const cook = linuxServerVmCookIssue(text);
  if (cook) out.push(cook);
  out.push(...memoryCalcIssues(text));
  const progression = progression3587Issue(text);
  if (progression) out.push(progression);
  const ambiguous = ambiguousPublishIssue(text);
  if (ambiguous) out.push(ambiguous);
  const last = lastBuiltin3588Issue(text);
  if (last) out.push(last);
  const lsp = lspAwaitFalseIssue(text);
  if (lsp) out.push(lsp);
  return out;
}

const LORE_BACKUP_SKIP = new Set([
  'saved',
  'intermediate',
  'deriveddatacache',
  'binaries',
  '.git',
  'node_modules',
]);

/**
 * Read-only presence check for a `.lore.backup` directory under a project.
 * Revision control treats that folder as content. Never deletes it.
 */
export function findLoreBackup(projectPath, {
  readdir = readdirSync,
  maxEntries = 8000,
  maxDepth = 12,
} = {}) {
  const empty = {
    ok: true,
    present: false,
    paths: [],
    autoDelete: false,
    action: 'none',
    warning: null,
    truncated: false,
  };
  if (!projectPath || typeof projectPath !== 'string') {
    return { ...empty, ok: false, error: 'project path required' };
  }
  const found = [];
  let scanned = 0;
  let truncated = false;
  const stack = [{ dir: projectPath, depth: 0 }];
  let rootMissing = false;
  while (stack.length && found.length < 20) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = readdir(dir, { withFileTypes: true });
    } catch {
      if (dir === projectPath) rootMissing = true;
      continue;
    }
    for (const ent of entries) {
      scanned += 1;
      if (scanned > maxEntries) {
        truncated = true;
        break;
      }
      const name = typeof ent === 'string' ? ent : ent.name;
      if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('..')) {
        continue;
      }
      if (name.toLowerCase() === '.lore.backup') {
        found.push(join(dir, name));
        continue;
      }
      const link = typeof ent?.isSymbolicLink === 'function' && ent.isSymbolicLink();
      const isDir = !link && typeof ent?.isDirectory === 'function' && ent.isDirectory();
      if (isDir && depth < maxDepth && !LORE_BACKUP_SKIP.has(name.toLowerCase())) {
        stack.push({ dir: join(dir, name), depth: depth + 1 });
      }
    }
    if (truncated) break;
  }
  if (rootMissing && found.length === 0) return empty;
  const present = found.length > 0;
  return {
    ok: true,
    present,
    paths: found,
    autoDelete: false,
    action: present ? 'human-gated' : 'none',
    warning: present
      ? 'Revision control treats .lore.backup as project content. This client does not delete it. A person can remove it after keeping a copy elsewhere. Details: get_skill(\'uefn-p4\').'
      : null,
    truncated,
  };
}

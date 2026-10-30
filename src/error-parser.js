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

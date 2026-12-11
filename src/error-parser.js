import { readdirSync } from 'fs';
import { join } from 'path';
import { CONFIG } from './config.js';
import { modifierStackIssueFromLine } from './modifier-stack-43.js';
import { componentOwnershipLogIssue } from './component-ownership-43.js';
import { VERSE_AWAITABLE_EVENT_HINT, awaitableEventLogParts } from './awaitable-event-43.js';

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
  { id: 'cookplugin_cookfailure', re: /errors\.com\.epicgames\.cookplugin\.cookfailure\b/i },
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

// publish / Project Size cook. Distinct from the linux-server-vm case: the
// error code alone means Epic's cook failed. There is no local project fix.
export const SERVER_SIDE_COOK_FAILURE_HINT =
  'Server-side cook failure (errors.com.epicgames.cookplugin.cookfailure) on publish or Project Size. Not a local fix. File an Epic bug and include the cook job IDs from the log. Details: get_skill(\'uefn-performance-audit\').';

// Creator Portal Create Release cannot resolve Verse build info. The code
// looks like a Verse validation failure. It is a transient content-service
// backend error (UEFN 43.12; Epic staff fix, reporter confirmed Nov 19, 2026).
export const VERSE_VALIDATION_BUILD_INFO_RESOLVE_HINT =
  'Creator Portal Create Release failed with errors.com.epicgames.content-service.verse_validation_build_info_resolve_error (UEFN 43.12). Transient Epic content-service backend error. Not a Verse compile or validation failure. Do not edit Verse. Retry Create Release after a short wait. Epic staff reported a backend fix; a reporter confirmed it resolved on Nov 19, 2026. Details: get_skill(\'uefn-creator-publishing\').';

const VERSE_VALIDATION_BUILD_INFO_RESOLVE_RE =
  /errors\.com\.epicgames\.content-service\.verse_validation_build_info_resolve_error\b/i;

const VERSE_VALIDATION_BUILD_INFO_FORUM =
  'https://forums.unrealengine.com/t/creator-portal-create-release-fails-with-verse-validation-error-on-multiple-private-versions/2858603';

// Private-version publish dies in Verse validation with a cook heartbeat
// timeout. Epic is investigating FORT-1206359.
export const COOKPLUGIN_HEARTBEAT_TIMEOUT_HINT =
  'Private-version publish fails Verse validation with errors.com.epicgames.cookplugin.heartbeattimeout even when the editor reports no Verse errors (FORT-1206359, Needs Triage, escalated by Epic). The publish validation service timed out. The cause is unconfirmed. Retry once and record the evidence. Do not edit Verse. Details: get_skill(\'uefn-creator-publishing\') and get_skill(\'uefn-epic-update-troubleshooting\').';

const COOKPLUGIN_HEARTBEAT_TIMEOUT_RE =
  /errors\.com\.epicgames\.cookplugin\.heartbeattimeout\b/i;

const COOKPLUGIN_HEARTBEAT_TIMEOUT_FORUM =
  'https://forums.unrealengine.com/t/2876033';

const COOK_JOB_PATH_RE = new RegExp(`/job/(${HEX_UUID})`, 'gi');
const LABELED_COOK_JOB_RE = new RegExp(
  `\\b(?:cook\\s*)?job\\s*ids?\\s*[:=]\\s*["']?((?:${HEX_UUID})(?:\\s*[;,]\\s*${HEX_UUID})*)`,
  'gi',
);

function capturePublishCookJobIds(text) {
  const ids = captureCookJobIds(text);
  for (const match of text.matchAll(new RegExp(COOK_JOB_PATH_RE.source, 'gi'))) pushUnique(ids, match[1]);
  for (const match of text.matchAll(new RegExp(LABELED_COOK_JOB_RE.source, 'gi'))) {
    for (const id of match[1].split(/\s*[;,]\s*/)) pushUnique(ids, id);
  }
  return ids;
}

function verseValidationBuildInfoResolveIssue(text) {
  if (!VERSE_VALIDATION_BUILD_INFO_RESOLVE_RE.test(text)) return null;
  return {
    id: 'verse_validation_build_info_resolve_error',
    skill: 'uefn-creator-publishing',
    hint: VERSE_VALIDATION_BUILD_INFO_RESOLVE_HINT,
    summary: VERSE_VALIDATION_BUILD_INFO_RESOLVE_HINT,
    signals: ['verse_validation_build_info_resolve_error'],
    classification: 'transient_backend',
    transient: true,
    serverSide: true,
    verseFailure: false,
    remediation: 'retry_after_short_wait',
    forum: VERSE_VALIDATION_BUILD_INFO_FORUM,
    line: text.trim(),
  };
}

function cookpluginHeartbeatTimeoutIssue(text) {
  if (!COOKPLUGIN_HEARTBEAT_TIMEOUT_RE.test(text)) return null;
  return {
    id: 'cookplugin_heartbeattimeout',
    skill: 'uefn-creator-publishing',
    also: 'uefn-epic-update-troubleshooting',
    hint: COOKPLUGIN_HEARTBEAT_TIMEOUT_HINT,
    summary: COOKPLUGIN_HEARTBEAT_TIMEOUT_HINT,
    signals: ['cookplugin_heartbeattimeout'],
    classification: 'epic_cook_validation_backend',
    serverSide: true,
    remediation: 'retry_once_record_evidence',
    ticket: 'FORT-1206359',
    status: 'Needs Triage',
    forum: COOKPLUGIN_HEARTBEAT_TIMEOUT_FORUM,
    line: text.trim(),
  };
}

function serverSideCookFailureIssue(text) {
  if (!/errors\.com\.epicgames\.cookplugin\.cookfailure\b/i.test(text)) return null;
  // linux-server-vm plus this code is the published-version cook issue.
  if (linuxServerVmCookIssue(text)) return null;
  const cookJobIds = capturePublishCookJobIds(text);
  return {
    id: 'server_side_cook_failure',
    skill: 'uefn-performance-audit',
    hint: SERVER_SIDE_COOK_FAILURE_HINT,
    summary: SERVER_SIDE_COOK_FAILURE_HINT,
    signals: ['cookplugin_cookfailure'],
    serverSide: true,
    remediation: null,
    ...(cookJobIds.length ? { cookJobIds } : {}),
    line: text.trim(),
  };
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
  'Script error 3587 on /Verse.org/Progression in Creator Portal validation (Epic FORT-1185445, Closed as Fixed on Nov 5, 2026; no fix version named). The 43.00 digest does contain /Verse.org/Progression, and the same code builds in UEFN, so the validator is rejecting a module that exists. A live island built from it can show CONTENT DOWNLOAD ERROR (#2). Upload a new private version and retest before changing code; do not delete the using line to pass validation. If it still fails, add your project ID to the forum thread. Details: get_skill(\'uefn-verse-pitfalls\').';

export const AMBIGUOUS_PUBLISH_IDENTIFIER_HINT =
  'Publish validation found an ambiguous identifier. Since 43.00, folders with reflected assets are visible project-wide, so two folders with the same name collide. Run scan_duplicate_folder_names, rename one folder or qualify the Verse reference, then upload a new private version. If every error is under sys/published (the live release), Epic posted on Nov 4, 2026 that a fix is deployed: upload a new version from UEFN with no changes and publish that version. Older versions can still show the error. Do not rename identifiers for that case alone. Not live-tested. Details: get_skill(\'uefn-epic-update-troubleshooting\').';

export const VERSE_AWAITABLE_LISTENABLE_HINT =
  'Verse 43.00 rejects a payload listenable assigned to awaitable() (the compiler prints that as awaitable(true); forum 2849206, Epic FORT-1186985, Ready for QA). listenable(payload) is an awaitable(payload). On that thread the editor compile succeeded with awaitable(any) when the payload is ignored; awaitable(<payload type>) keeps it. Confirm the event with get_symbol, then compile_check. If every error is under sys/published (the live release), Creator Portal is still checking that published file and a new upload does not replace the check. Not live-tested on 43.00. Details: get_skill(\'uefn-verse-pitfalls\').';

const ISSUE_FORUM = {
  verse_awaitable_listenable_43: 'https://forums.unrealengine.com/t/2849206',
  memory_calc_profiling_forbidden: 'https://forums.unrealengine.com/t/2848304',
  memory_calc_module_not_found: 'https://forums.unrealengine.com/t/2848393',
  verse_progression_scope_3587: 'https://forums.unrealengine.com/t/2848469',
  publish_ambiguous_identifier: 'https://forums.unrealengine.com/t/2848913',
};

function normalizedQuotes(text) {
  return text.replace(/[\u2018\u2019\u201C\u201D]/g, "'");
}

const VERSE_PITFALL_ISSUE_IDS = new Set([
  'verse_progression_scope_3587',
  'verse_awaitable_listenable_43',
  'verse_awaitable_event_43',
]);

function publishBlockerIssue(id, hint, extra = {}) {
  return {
    id,
    skill: VERSE_PITFALL_ISSUE_IDS.has(id) ? 'uefn-verse-pitfalls' : 'uefn-epic-update-troubleshooting',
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

// Balanced listenable(...) capture. One level of nesting covers tuple(player,logic);
// device payloads also nest option() / map() inside that tuple.
function captureListenableType(text) {
  const marker = /incompatible value of type /i.exec(text);
  if (!marker) return null;
  const rest = text.slice(marker.index + marker[0].length);
  const head = /^listenable\s*\(/i.exec(rest);
  if (!head) return null;
  let depth = 0;
  for (let i = head[0].lastIndexOf('('); i < rest.length; i++) {
    if (rest[i] === '(') depth++;
    else if (rest[i] === ')') {
      depth--;
      if (depth === 0) return rest.slice(0, i + 1);
    }
  }
  return null;
}

// 43.00: needs both the awaitable(true) initializer text and a listenable(
// source type on the same line, so either phrase alone never matches.
function awaitableListenableIssue(text) {
  const t = normalizedQuotes(text);
  if (!/expects to be initialized with a value of type awaitable\(true\)/i.test(t)) return null;
  if (!/incompatible value of type listenable\(/i.test(t)) return null;
  const signals = ['awaitable_true', 'listenable_payload'];
  const liveRelease = /[\\/]sys[\\/]published[\\/]/i.test(t);
  if (liveRelease) signals.push('sys_published');
  const sourceType = captureListenableType(t);
  return publishBlockerIssue('verse_awaitable_listenable_43', VERSE_AWAITABLE_LISTENABLE_HINT, {
    signals,
    liveRelease,
    liveTested: false,
    ticket: 'FORT-1186985',
    ...(sourceType ? { sourceType } : {}),
    line: text.trim(),
  });
}

// 43.00 Creator Portal: event(t) passed to awaitable()/awaitable(true).
// The listenable initializer above stays separate. A function-body result of
// type event(tuple()) is not an argument and does not match.
function awaitableEventIssue(text) {
  const parts = awaitableEventLogParts(text);
  if (!parts) return null;
  return publishBlockerIssue('verse_awaitable_event_43', VERSE_AWAITABLE_EVENT_HINT, {
    ...parts,
    liveTested: false,
    ticket: 'FORT-1194342',
  });
}

function ambiguousPublishIssue(text) {
  const t = normalizedQuotes(text);
  if (!/verse_validate_publish_error/i.test(t)) return null;
  if (!/Ambiguous identifier;?\s*could be/i.test(t)) return null;
  const signals = ['verse_validate_publish_error', 'ambiguous_identifier'];
  const liveRelease = /[\\/]sys[\\/]published[\\/]/i.test(t);
  if (liveRelease) signals.push('sys_published');
  const names = [];
  for (const m of t.matchAll(/:\)\s*([A-Za-z_][A-Za-z0-9_]*)/g)) pushUnique(names, m[1]);
  return publishBlockerIssue('publish_ambiguous_identifier', AMBIGUOUS_PUBLISH_IDENTIFIER_HINT, {
    signals,
    liveRelease,
    ...(names.length ? { identifiers: names } : {}),
    line: text.trim(),
  });
}

// Lore team-project Launch Session. The three log strings are one likely
// Creator Portal role issue. Clearing ValkyrieUploadTemp alone did not fix it.
// Changing the role is a policy gate. This classification does not change
// other pass/fail results.
export const LORE_TEAM_PROJECT_LAUNCH_ID = 'lore_team_project_launch';

export const LORE_TEAM_PROJECT_LAUNCH_PHRASES = [
  { id: 'failed_to_stage_project', re: /Failed to stage project for upload/i },
  { id: 'lore_authenticate', re: /Could not authenticate with Lore servers/i },
  { id: 'lore_not_authorized', re: /Not authorized to access repository/i },
];

export const LORE_TEAM_PROJECT_LAUNCH_HINT =
  'Lore team-project Launch Session: "Failed to stage project for upload", "Could not authenticate with Lore servers", or "Not authorized to access repository" is a likely Creator Portal role issue. Read the member\'s Creator Portal role and record it. Owner or Administrator is the role to report as needed. Collaborator or Publisher-only can fail Launch Session or push. Changing the role is a policy gate. Clearing ValkyrieUploadTemp alone did not fix it. Details: get_skill(\'uefn-epic-update-troubleshooting\').';

export function loreTeamProjectLaunchIssue(text) {
  const signals = LORE_TEAM_PROJECT_LAUNCH_PHRASES.filter((item) => item.re.test(text)).map((item) => item.id);
  if (!signals.length) return null;
  return {
    id: LORE_TEAM_PROJECT_LAUNCH_ID,
    skill: 'uefn-epic-update-troubleshooting',
    hint: LORE_TEAM_PROJECT_LAUNCH_HINT,
    summary: LORE_TEAM_PROJECT_LAUNCH_HINT,
    remediation: LORE_TEAM_PROJECT_LAUNCH_HINT,
    signals,
    blocks: false,
    policyGate: true,
    roleNeeded: ['Owner', 'Administrator'],
    liveTested: false,
    line: String(text).trim(),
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
  const serverCook = serverSideCookFailureIssue(text);
  if (serverCook) out.push(serverCook);
  const buildInfo = verseValidationBuildInfoResolveIssue(text);
  if (buildInfo) out.push(buildInfo);
  const heartbeat = cookpluginHeartbeatTimeoutIssue(text);
  if (heartbeat) out.push(heartbeat);
  out.push(...memoryCalcIssues(text));
  const progression = progression3587Issue(text);
  if (progression) out.push(progression);
  const ambiguous = ambiguousPublishIssue(text);
  if (ambiguous) out.push(ambiguous);
  const awaitable = awaitableListenableIssue(text);
  if (awaitable) out.push(awaitable);
  const awaitableEvent = awaitableEventIssue(text);
  if (awaitableEvent) out.push(awaitableEvent);
  const componentOwnership = componentOwnershipLogIssue(text);
  if (componentOwnership) out.push(componentOwnership);
  const modifierStack = modifierStackIssueFromLine(text);
  if (modifierStack) out.push(modifierStack);
  const loreTeam = loreTeamProjectLaunchIssue(text);
  if (loreTeam) out.push(loreTeam);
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

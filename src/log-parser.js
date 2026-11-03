import { readFileSync, statSync } from 'fs';
import { CONFIG, SOURCES, resolveNewest, resolveNewestMeta, editorLogPath } from './config.js';
import { describeLogMeta } from './get-log-tail.js';
import { parseVerseBuildLine, parseRuntimeErrorLine, deduplicateErrors, matchKnownLogIssues, findLoreBackup } from './error-parser.js';
import { resolveOwnEditorLog } from './log-identity.js';
import { checkVerseFileBudget, findTooManyStagedFiles, TOO_MANY_STAGED_FILES, TOO_MANY_STAGED_EXPLANATION } from './verse-file-budget.js';

const BUILD_START_RE = /GatherAllVersePackages\(\) took/;
// HAZARD (pre-existing, unchanged here): `VerseBuild: SUCCESS -- Build complete.` is
// emitted BYTE-IDENTICALLY whether packages were compiled or nothing was ingested at
// all. So `status: 'success'` from this parser can mean "compiled fine" OR "compiled
// nothing" and cannot distinguish them. This is why get_build_status is ADVISORY and
// why no health gate may be built on it.
// The unambiguous discriminator is `(N packages compiled) finished: SUCCESS`, pinned in
// client/canary_verdict.py (`_VERDICT_RE`) and shared with an earlier broker. Use the
// canary (npm run canary) when you need to know whether a compile actually happened.
const BUILD_SUCCESS_RE = /VerseBuild:\s*SUCCESS\s*--\s*Build complete/;
const BUILD_FAILED_RE = /Global Verse compile.*finished:\s*FAILED/;
const VERSE_BUILD_LINE_RE = /VerseBuild:\s*(Error|Warning):/;
const RUNTIME_ERROR_LINE_RE = /LogVerse:\s*(Error|Warning):/;

// Categorized signatures for cross-source session diagnostics. These are the
// things that actually explain "passed validation but the playtest won't load":
// Verse runtime errors, hard crashes, server/beacon disconnects, and GameThread
// hitches/hangs (a server hang shows as the latter with no Verse error).
const SIGNATURES = {
  verse: /LogVerse:\s*(Error|Warning):/,
  validation: /UEFNValidation:\s*(Error|Warning):|Unable to [Pp]lay|Validation failed|FlowStep_RunLocalValidation\(\): Failed|FlowStep_ResolveSessionCandidates\(\):.*failed validation/,
  crash: /(Fatal error|Assertion failed|=== Critical error|Unhandled Exception|appError|EXCEPTION_ACCESS_VIOLATION|GPU Crash)/i,
  disconnect: /(Connection TIMED OUT|NetworkFailure|Failed to connect to beacon|LoadingNewContent - Initial failure|ServerConnectionLost|TravelFailure|PendingConnectionLost)/i,
  hitch: /(HITCHHUNTER: Hitch in GameThread of ([0-9.]+) ms|Hitch detected on gamethread \(frame hasn't finished for\s*([0-9.]+)ms)/i,
  session: /LogValkyrieActivityTracker: Session ->/,
};

function readTail(path, maxLines = CONFIG.maxScanLines) {
  const content = readFileSync(path, 'utf-8');
  const lines = content.split('\n').map((l) => l.replace(/\r$/, ''));
  return lines.slice(Math.max(0, lines.length - maxLines));
}

/**
 * Read the tail of the editor log belonging to OUR project.
 *
 * NOT simply the newest log. UEFN numbers concurrent instances `.log`/`_2.log`/
 * `_3.log`, and newest-by-mtime answers "written most recently", not "built our
 * project" — on a test workstation 2026-07-30 those were different files and `get_build_status`
 * returned `success / 0 errors` from an instance that had never compiled this
 * project. resolveOwnEditorLog proves identity via the VerseProject/<name> digest
 * tell and RAISES rather than handing back a stranger's verdict.
 */
function readOwnLog(maxLines = CONFIG.maxScanLines) {
  const identity = resolveOwnEditorLog();
  try {
    statSync(identity.path);
  } catch {
    throw new Error(`Editor log not found: ${identity.path}`);
  }
  return { lines: readTail(identity.path, maxLines), identity };
}

function findBuildBlocks(lines) {
  const blocks = [];
  let i = lines.length - 1;
  while (i >= 0) {
    if (BUILD_SUCCESS_RE.test(lines[i]) || BUILD_FAILED_RE.test(lines[i])) {
      const status = BUILD_SUCCESS_RE.test(lines[i]) ? 'success' : 'failed';
      const endIdx = i;
      let startIdx = i;
      while (startIdx > 0) {
        startIdx--;
        if (BUILD_START_RE.test(lines[startIdx])) break;
      }
      blocks.unshift({ startIdx, endIdx, status });
      // Step back ONE line, not to startIdx-1. Several builds share a single
      // "GatherAllVersePackages() took" marker (incremental compiles do not emit
      // their own), so jumping to startIdx-1 leapt over the end-markers of every
      // earlier build in the group — collapsing them into one block that swallowed
      // their errors. That produced `status: success` alongside another build's
      // errorCount (observed 2026-07-24: a green build reporting 3 stale errors).
      i = endIdx - 1;
    } else {
      i--;
    }
  }
  // Clamp each block so it cannot reach back past the previous build's end.
  // BUILD_START_RE ("GatherAllVersePackages() took") is NOT emitted by every
  // incremental compile; when it is missing, the backward scan runs to line 0 and
  // the block swallows errors belonging to EARLIER builds. That surfaced as
  // `status: success` with `errorCount: 3` — the 3 errors were from two prior
  // failed attempts (observed 2026-07-24). Blocks are chronological here.
  for (let b = 1; b < blocks.length; b++) {
    const prevEnd = blocks[b - 1].endIdx;
    if (blocks[b].startIdx <= prevEnd) blocks[b].startIdx = prevEnd + 1;
  }
  return blocks;
}

export function getVerseErrors() {
  const { lines, identity } = readOwnLog();
  const blocks = findBuildBlocks(lines);
  if (blocks.length === 0) {
    return { errors: [], warnings: [], buildFound: false, ...identityFields(identity) };
  }

  const lastBlock = blocks[blocks.length - 1];
  const errors = [];
  const warnings = [];
  for (let i = lastBlock.startIdx; i <= lastBlock.endIdx; i++) {
    if (VERSE_BUILD_LINE_RE.test(lines[i])) {
      const parsed = parseVerseBuildLine(lines[i]);
      if (parsed && parsed.code === 3588) {
        const known = matchKnownLogIssues(lines[i]).find((k) => k.id === 'verse_last_builtin_3588');
        if (known) {
          parsed.knownIssue = known.id;
          parsed.ticket = known.ticket;
          parsed.hint = known.hint;
        }
      }
      if (parsed) (parsed.severity === 'error' ? errors : warnings).push(parsed);
    }
  }
  const stamp = parseLogTimestamp(lines[lastBlock.endIdx]);
  return {
    errors: deduplicateErrors(errors),
    warnings: deduplicateErrors(warnings),
    buildFound: true,
    buildStatus: lastBlock.status,
    // FRESHNESS — the parser reports the LAST build in the log, which is not
    // necessarily a build of your current edits. A stale "success" was read as
    // a passing build on the CCA project (2026-07-22) when the real compile had
    // never run. ALWAYS compare buildFinishedAt against your edit time before
    // trusting the status; buildAgeSeconds is a convenience for the same check.
    buildFinishedAt: stamp ? stamp.toISOString() : null,
    buildAgeSeconds: stamp ? Math.round((Date.now() - stamp.getTime()) / 1000) : null,
    ...identityFields(identity),
  };
}

/**
 * Which log this verdict came from, and whether that log was PROVEN to belong to
 * our project. `identityProven: false` means the project name could not be
 * determined, so the verdict is from the newest log by mtime and must not be
 * treated as authoritative.
 */
function identityFields(identity) {
  const out = {
    logFile: identity.path,
    projectName: identity.projectName,
    identityProven: identity.identityProven,
  };
  if (identity.identityWarning) out.identityWarning = identity.identityWarning;
  return out;
}

/**
 * Parse a UE log timestamp — `[2026.07.23-04.13.51:060]` — into a Date.
 * UE writes these in UTC. Returns null when the line carries no timestamp.
 */
export function parseLogTimestamp(line) {
  if (!line) return null;
  const m = /\[(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2}):(\d{3})\]/.exec(line);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, ms] = m;
  return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, +ms));
}

export function getBuildStatus() {
  const result = getVerseErrors();
  if (!result.buildFound) {
    return {
      status: 'no_build_found',
      errorCount: 0,
      warningCount: 0,
      logFile: result.logFile,
      projectName: result.projectName,
      identityProven: result.identityProven,
      ...(result.identityWarning ? { identityWarning: result.identityWarning } : {}),
    };
  }
  return {
    status: result.buildStatus,
    // ADVISORY. errorCount can carry the PREVIOUS build's numbers; a sibling project saw
    // ok=False on a genuine success (their PR #468). The build LOG is the sole
    // source of truth — do not gate anything on these counts alone, and never build
    // a health check on this tool's reply. Use the canary (scripts/canary.mjs).
    errorCount: result.errors.length,
    warningCount: result.warnings.length,
    // See getVerseErrors: this is the LAST build in the log, not necessarily a
    // build of your current edits. Verify buildFinishedAt is AFTER your last
    // file write before treating `status: success` as a green build.
    buildFinishedAt: result.buildFinishedAt,
    buildAgeSeconds: result.buildAgeSeconds,
    logFile: result.logFile,
    projectName: result.projectName,
    identityProven: result.identityProven,
    ...(result.identityWarning ? { identityWarning: result.identityWarning } : {}),
  };
}

/**
 * Runtime LogVerse errors. Now scans BOTH the newest editor log and the Fortnite
 * client log (server Verse output relays to one or the other depending on the
 * session), deduped, with source attribution.
 */
export function getRuntimeErrors() {
  const out = [];
  const seen = new Set();
  for (const key of ['editor', 'client', 'server']) {
    const path = resolveNewest(key);
    if (!path) continue;
    let lines;
    try {
      lines = readTail(path);
    } catch {
      continue;
    }
    for (const line of lines) {
      if (RUNTIME_ERROR_LINE_RE.test(line)) {
        const parsed = parseRuntimeErrorLine(line);
        if (parsed && !seen.has(parsed.message)) {
          seen.add(parsed.message);
          out.push({ ...parsed, source: SOURCES[key].label });
        }
      }
    }
  }
  return out;
}

/**
 * Concurrent multi-source session diagnostics. Reads the newest file of every
 * source and surfaces categorized findings — the one-call answer to "why did the
 * playtest fail to load." Hitches are summarized (they flood); everything else
 * returns the last few matches per source with attribution.
 */
export async function getSessionDiagnostics({
  tailLines = 20000,
  perCategory = 8,
  verseFileBudget = checkVerseFileBudget,
  projectPath,
  findLoreBackup: findBackup = findLoreBackup,
} = {}) {
  const keys = Object.keys(SOURCES);
  const results = await Promise.all(
    keys.map(async (key) => {
      const meta = resolveNewestMeta(key);
      if (!meta) {
        const empty = { key, path: null, exists: false, stale: true };
        if (key === 'server') {
          empty.note = 'No local dedicated-server log. UEFN Launch Session DS is Epic cloud; server Verse Print() relays to the editor log.';
        }
        return empty;
      }
      const freshness = describeLogMeta(meta);
      let lines;
      try {
        lines = readTail(meta.path, tailLines);
      } catch (e) {
        return { key, path: meta.path, error: e.message, ...freshness };
      }
      const found = { verse: [], validation: [], crash: [], disconnect: [], session: [] };
      const knownHits = [];
      const stagedFiles = findTooManyStagedFiles(lines);
      let hitchCount = 0;
      let worstHitchMs = 0;
      for (const line of lines) {
        const issuesOnLine = matchKnownLogIssues(line);
        // LSP Await() squiggles are not Verse failures. A neighboring LogVerse
        // line still counts; only the line that matched the false error is skipped.
        const lspFalse = issuesOnLine.some((issue) => issue.id === 'verse_lsp_await_false_error');
        if (SIGNATURES.verse.test(line) && !lspFalse) found.verse.push(line.trim());
        if (SIGNATURES.validation.test(line)) found.validation.push(line.trim());
        if (SIGNATURES.crash.test(line)) found.crash.push(line.trim());
        if (SIGNATURES.disconnect.test(line)) found.disconnect.push(line.trim());
        if (SIGNATURES.session.test(line)) found.session.push(line.trim());
        const h = SIGNATURES.hitch.exec(line);
        if (h) {
          hitchCount++;
          const ms = parseFloat(h[2] || h[3] || '0');
          if (ms > worstHitchMs) worstHitchMs = ms;
        }
        for (const issue of issuesOnLine) knownHits.push({ ...issue, source: key });
      }
      const lastN = (arr) => arr.slice(-perCategory);
      return {
        key,
        label: SOURCES[key].label,
        path: meta.path,
        ...freshness,
        verse: lastN(found.verse),
        validation: lastN(found.validation),
        session: lastN(found.session),
        crashes: lastN(found.crash),
        disconnects: lastN(found.disconnect),
        hitches: { count: hitchCount, worstMs: worstHitchMs },
        ...(stagedFiles.length ? { tooManyStagedFiles: stagedFiles.slice(-perCategory) } : {}),
        knownHits,
      };
    })
  );

  const sources = {};
  let anyVerse = 0;
  let anyValidation = 0;
  let anyCrash = 0;
  let anyDisconnect = 0;
  let worstHitch = 0;
  const knownHits = [];
  for (const r of results) {
    if (r.knownHits) knownHits.push(...r.knownHits);
    delete r.knownHits;
    sources[r.key] = r;
    if (r.verse) anyVerse += r.verse.length;
    if (r.validation) anyValidation += r.validation.length;
    if (r.crashes) anyCrash += r.crashes.length;
    if (r.disconnects) anyDisconnect += r.disconnects.length;
    if (r.hitches && r.hitches.worstMs > worstHitch) worstHitch = r.hitches.worstMs;
  }
  const knownIssues = await attachLoreBackup(mergeKnownIssues(knownHits), {
    projectPath,
    findLoreBackup: findBackup,
  });

  const launchFailure = await describeTooManyStagedFiles(results, verseFileBudget);

  return {
    summary: {
      verseErrorLines: anyVerse,
      validationLines: anyValidation,
      crashLines: anyCrash,
      disconnectLines: anyDisconnect,
      worstHitchMs: worstHitch,
      // A server-side Verse hang shows as bad hitches + disconnects with NO verse
      // error line; a clean Verse runtime error shows verseErrorLines > 0.
      likelyHang: anyVerse === 0 && (worstHitch > 250 || anyDisconnect > 0),
      ...(launchFailure ? { launchFailure: TOO_MANY_STAGED_FILES } : {}),
      ...(knownIssues.length ? { knownIssues: knownIssues.map((issue) => issue.id) } : {}),
    },
    ...(launchFailure ? { launchFailure } : {}),
    ...(knownIssues.length ? { knownIssues } : {}),
    sources,
  };
}

function mergeKnownIssues(hits) {
  const byId = new Map();
  for (const hit of hits) {
    let row = byId.get(hit.id);
    if (!row) {
      row = {
        id: hit.id,
        skill: hit.skill,
        summary: hit.summary,
        signals: [...(hit.signals || [])],
        samples: [],
      };
      if (hit.id === 'revision_control_disk_health') row.autoDelete = false;
      if (hit.guidance) row.guidance = [...hit.guidance];
      if (hit.loreBackup) row.loreBackupNote = hit.loreBackup;
      if (hit.forum) row.forum = hit.forum;
      if (Object.prototype.hasOwnProperty.call(hit, 'remediation')) row.remediation = hit.remediation;
      if (hit.statuses?.length) row.statuses = [...hit.statuses];
      if (hit.gameFeatureSet) row.gameFeatureSet = hit.gameFeatureSet;
      if (hit.retired) row.retired = true;
      if (hit.hint) row.hint = hit.hint;
      if (hit.moduleIds?.length) row.moduleIds = [...hit.moduleIds];
      if (hit.cookJobIds?.length) row.cookJobIds = [...hit.cookJobIds];
      byId.set(hit.id, row);
    } else {
      for (const signal of hit.signals || []) {
        if (!row.signals.includes(signal)) row.signals.push(signal);
      }
      for (const status of hit.statuses || []) {
        row.statuses = row.statuses || [];
        if (!row.statuses.includes(status)) row.statuses.push(status);
      }
      if (hit.retired) {
        row.retired = true;
        row.gameFeatureSet = hit.gameFeatureSet;
        row.summary = hit.summary;
      }
      if (hit.hint) row.hint = hit.hint;
      for (const moduleId of hit.moduleIds || []) {
        row.moduleIds = row.moduleIds || [];
        if (!row.moduleIds.includes(moduleId)) row.moduleIds.push(moduleId);
      }
      for (const cookJobId of hit.cookJobIds || []) {
        row.cookJobIds = row.cookJobIds || [];
        if (!row.cookJobIds.includes(cookJobId)) row.cookJobIds.push(cookJobId);
      }
    }
    if (hit.ticket && !row.ticket) row.ticket = hit.ticket;
    if (hit.buildFailure === false) row.buildFailure = false;
    if (hit.severity && !row.severity) row.severity = hit.severity;
    // Stale live-module variant holds only when every ambiguous line is stale.
    // samples.length is the count so far (capped later); the verdict still
    // updates after the third sample.
    if (hit.id === 'publish_ambiguous_identifier') {
      const stale = hit.stalePublishedModule === true;
      row.stalePublishedModule = row.samples.length === 0 ? stale : (row.stalePublishedModule === true && stale);
      if (row.stalePublishedModule) {
        row.ticket = 'FORT-1185886';
        row.staleHint = hit.staleHint;
      } else {
        delete row.staleHint;
        if (row.ticket === 'FORT-1185886') delete row.ticket;
      }
    }
    if (hit.artifactId) {
      row.artifactIds = row.artifactIds || [];
      if (!row.artifactIds.includes(hit.artifactId)) row.artifactIds.push(hit.artifactId);
    }
    if (hit.cookJobId) {
      row.cookJobIds = row.cookJobIds || [];
      if (!row.cookJobIds.includes(hit.cookJobId)) row.cookJobIds.push(hit.cookJobId);
    }
    for (const name of hit.identifiers || []) {
      row.identifiers = row.identifiers || [];
      if (!row.identifiers.includes(name)) row.identifiers.push(name);
    }
    // Hosted rule: sys/published matters only when every ambiguous line is the live release.
    if (typeof hit.liveRelease === 'boolean') {
      row.liveRelease = typeof row.liveRelease === 'boolean' ? (row.liveRelease && hit.liveRelease) : hit.liveRelease;
    }
    // Signals are a union as lines arrive. The stale and sys/published signals
    // are verdicts, so drop them when a later line clears the flag. Otherwise
    // a candidate path leaves stalePublishedModule false while the signal stays.
    if (hit.id === 'publish_ambiguous_identifier') {
      row.signals = row.signals.filter((signal) => signal !== 'stale_published_module' && signal !== 'sys_published');
      if (row.stalePublishedModule === true) row.signals.push('stale_published_module');
      if (row.liveRelease === true) row.signals.push('sys_published');
    }
    if (row.samples.length < 3) row.samples.push({ source: hit.source, line: hit.line });
  }
  return [...byId.values()];
}

async function attachLoreBackup(issues, { projectPath, findLoreBackup: findBackup }) {
  const disk = issues.find((issue) => issue.id === 'revision_control_disk_health');
  if (!disk) return issues;
  const root = projectPath || process.env.UEFN_PROJECT_PATH || '';
  if (!root) {
    disk.loreBackup = { ok: false, present: false, paths: [], autoDelete: false, action: 'none', skipped: 'no project path' };
    return issues;
  }
  try {
    disk.loreBackup = await findBackup(root);
  } catch (err) {
    disk.loreBackup = { ok: false, present: false, paths: [], autoDelete: false, action: 'none', error: err.message };
  }
  if (disk.loreBackup && disk.loreBackup.autoDelete !== false) disk.loreBackup.autoDelete = false;
  return issues;
}

/**
 * Launch Session `candidate_handler_too_many_staged_files`: name the cause and
 * attach the current .verse count instead of leaving a generic validation line.
 */
async function describeTooManyStagedFiles(results, verseFileBudget) {
  const hits = results.flatMap((r) => (r.tooManyStagedFiles || []).map((h) => ({ ...h, source: r.key })));
  if (!hits.length) return null;
  const latest = hits.reduce((a, b) => ((b.at || '') >= (a.at || '') ? b : a));
  let budget = null;
  try {
    budget = await verseFileBudget({ module: latest.module || undefined });
    // A module id from the log that is no longer staged: fall back to the project match.
    if (latest.module && budget?.staged?.found === false) budget = await verseFileBudget({});
  } catch (err) {
    budget = { ok: false, error: err.message };
  }
  return {
    error: TOO_MANY_STAGED_FILES,
    explanation: TOO_MANY_STAGED_EXPLANATION,
    module: latest.module,
    at: latest.at,
    source: latest.source,
    line: latest.line,
    occurrences: hits.length,
    verseFileBudget: budget,
    next: 'check_verse_file_budget (session toolset) after each merge/delete; relaunch the session when status is ok.',
  };
}

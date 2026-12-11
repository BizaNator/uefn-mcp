// Live editor log lines for the Studio: the new lines of this PC's own UEFN editor log,
// bounded and redacted, tagged with the known problem each one shows.
//
// The background presence process (src/machine-presence.js) collects once a minute and
// sends the batch with its Studio check-in (studio_machine_checkin_all field editor_log).
// The Studio that holds the open project stores it three days, shows each PC's problems
// on the Machines page, and tells people about a crash, a lost session, Epic services out
// or an import error (VerseIsland packages/cloudflare-worker/editor-log-flags.ts).
//
// What leaves the PC: errors, warnings and lines that match a known problem, at most 200
// a minute, each at most 500 characters, after redaction (no user name, e-mail address,
// network address or credential). Never the log file, never a path to it.
// While a playtest or a recording runs (markEditorLogRun) each line carries its run_id.
// Opt out: UEFN_EDITOR_LOG_STREAM=0. The PC owner's pause stops it too.
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { matchKnownLogIssues } from './error-parser.js';
import { editorLogCandidates, resolveOwnEditorLog } from './log-identity.js';

export const EDITOR_LOG_BATCH_MAX = 200;
export const EDITOR_LOG_TEXT_MAX = 500;
/** New bytes read per collection; a burst past this keeps only its newest part. */
export const EDITOR_LOG_READ_MAX = 2 * 1024 * 1024;
/** A log first seen smaller than this is a fresh editor session and is read from its start. */
const FRESH_LOG_BYTES = 256 * 1024;
/** How long the resolved log path is trusted before identity is checked again. */
const RESOLVE_EVERY_MS = 10 * 60 * 1000;

/**
 * Known problems, in priority order: a line takes the first that matches.
 * verified: the pattern comes from lines captured from a real editor log (src/log-parser.js
 * SIGNATURES, src/error-parser.js). Unverified patterns are labelled "possible" in the Portal
 * until a real line confirms them. Keep the ids in step with VerseIsland editor-log-flags.ts.
 */
export const EDITOR_LOG_PATTERNS = [
  { flag: 'crash', verified: true, re: /(Fatal error|Assertion failed|=== Critical error|Unhandled Exception|appError|EXCEPTION_ACCESS_VIOLATION|GPU Crash)/i },
  { flag: 'disconnect', verified: true, re: /(Connection TIMED OUT|NetworkFailure|Failed to connect to beacon|LoadingNewContent - Initial failure|ServerConnectionLost|TravelFailure|PendingConnectionLost)/i },
  { flag: 'epic_services', verified: false, re: /(errors\.com\.epicgames\.(?:common\.(?:server_error|service_unavailable|processing)|[a-z.]*(?:unavailable|timeout))|LogOnline\w*:\s*(?:Error|Warning):.*(?:unreachable|timed? ?out|failed to (?:reach|connect|login)|service unavailable)|LogEOS\w*:\s*(?:Error|Warning):.*(?:EOS_(?:NoConnection|TimedOut|ServiceFailure)))/i },
  { flag: 'moderation', verified: true, re: /LogVKEditorModeration:/ },
  { flag: 'verse_build_error', verified: true, re: /VerseBuild:\s*Error:|Global Verse compile.*finished:\s*FAILED/ },
  { flag: 'verse_error', verified: true, re: /LogVerse:\s*Error:/ },
  { flag: 'validation', verified: true, re: /UEFNValidation:\s*(Error|Warning):|Unable to [Pp]lay|Validation failed|FlowStep_RunLocalValidation\(\): Failed|FlowStep_ResolveSessionCandidates\(\):.*failed validation/ },
  { flag: 'import_error', verified: false, re: /Log(?:Interchange\w*|FbxImport|Fbx|AssetTools|EditorFactories|Import\w*|TextureFactory|SoundFactory|StaticMesh(?:Editor)?):\s*Error:|Failed to import/i },
  { flag: 'texture_resized', verified: false, re: /LogTexture\w*:\s*(?:Warning|Display):.*(?:resiz|downscal|too large|exceeds|maximum (?:texture )?size|power of two)/i },
  { flag: 'python_error', verified: false, re: /LogPython:\s*Error:/ },
  { flag: 'hitch', verified: true, re: /HITCHHUNTER: Hitch in GameThread of ([0-9.]+) ms|Hitch detected on gamethread \(frame hasn't finished for\s*([0-9.]+)ms/i },
  { flag: 'scene_graph', verified: false, re: /LogSceneGraph\w*:|LogEntity\w*:\s*(?:Error|Warning):|SceneGraph/ },
];

// [2026.07.30-20.15.30:471][327]LogSolaris: Display: Successfully wrote amalgamated digest
const UE_LINE = /^\[(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2}):(\d{3})\]\[\s*\d+\](Log[A-Za-z0-9_]+|[A-Za-z][A-Za-z0-9_]{0,63}):\s*(?:(Error|Warning|Display|Log|Verbose|VeryVerbose|Fatal):\s*)?(.*)$/;

/** One editor log line as { at, category, level, text }, or null for a line that is not one. */
export function parseEditorLogLine(raw) {
  const line = String(raw ?? '').replace(/\r$/, '');
  if (!line.trim()) return null;
  const m = UE_LINE.exec(line);
  if (!m) return { at: null, category: null, level: /\berror\b/i.test(line) ? 'error' : 'log', text: line.trim() };
  const [, y, mo, d, h, mi, s, ms, category, verbosity, text] = m;
  // UE writes these stamps in UTC unless the editor was started with -LogTimes=Local.
  const at = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, +ms));
  const level = verbosity === 'Error' || verbosity === 'Fatal' ? 'error' : verbosity === 'Warning' ? 'warning'
    : verbosity === 'Display' ? 'display' : verbosity === 'Verbose' || verbosity === 'VeryVerbose' ? 'verbose' : 'log';
  return { at: Number.isNaN(at.getTime()) ? null : at.toISOString(), category, level, text: `${category}: ${verbosity ? `${verbosity}: ` : ''}${text}`.trim() };
}

/** The known problem a line shows, or null. A line the known-issue table names is known_issue. */
export function flagEditorLogLine(text) {
  for (const p of EDITOR_LOG_PATTERNS) if (p.re.test(text)) return p.flag;
  try { if (matchKnownLogIssues(text).length) return 'known_issue'; } catch { /* the table is advisory */ }
  return null;
}

/** Remove what must never leave the PC. Applied before anything is sent; the server applies it again. */
export function redactEditorLogText(value) {
  return String(value)
    .replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"'<>]+/gi, '$1<user>')
    .replace(/(\/(?:Users|home)\/)[^/\s"'<>]+/g, '$1<user>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '<ip>')
    .replace(/\bBearer\s+[^\s"'<>]+/gi, 'Bearer <redacted>')
    .replace(/\b(?:uefn_sk_|sk-proj-|sk-|eg1~)[A-Za-z0-9_~.-]{12,}/g, '<redacted>')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|authorization|cookie|secret|code)\s*[=:]\s*)[^\s,;&"']+/gi, '$1<redacted>');
}

const RANK = { error: 0, warning: 1, display: 2, log: 3 };

/**
 * Pick what to send from parsed lines: flagged lines at any level, errors and warnings.
 * Consecutive repeats collapse into one line with repeat. Over the batch cap, flagged
 * lines and errors are kept first; the rest are counted in dropped.
 */
export function selectEditorLogLines(rawLines, { max = EDITOR_LOG_BATCH_MAX } = {}) {
  const out = [];
  for (const raw of rawLines) {
    const parsed = parseEditorLogLine(raw);
    if (!parsed) continue;
    const flag = flagEditorLogLine(parsed.text);
    if (!flag && parsed.level !== 'error' && parsed.level !== 'warning') continue;
    const level = parsed.level === 'verbose' ? 'log' : parsed.level;
    const text = redactEditorLogText(parsed.text).slice(0, EDITOR_LOG_TEXT_MAX);
    const last = out[out.length - 1];
    if (last && last.text === text && last.level === level) { last.repeat = (last.repeat || 1) + 1; continue; }
    out.push({ ...(parsed.at ? { at: parsed.at } : {}), level, ...(parsed.category ? { category: parsed.category } : {}), text, ...(flag ? { flag } : {}) });
  }
  if (out.length <= max) return { lines: out, dropped: 0 };
  const keep = out.map((line, i) => ({ line, i, score: (line.flag ? 0 : 10) + RANK[line.level] }))
    .sort((a, b) => a.score - b.score || b.i - a.i).slice(0, max).sort((a, b) => a.i - b.i).map(x => x.line);
  return { lines: keep, dropped: out.length - keep.length };
}

// ---- the playtest / recording marker -------------------------------------------------

const runFile = (env = process.env) => join(env.LOCALAPPDATA || join(homedir(), '.uefn-mcp'), 'uefn-mcp', 'editor-log-run.json');

/** Say that a playtest or a recording runs, so the presence process tags editor log lines with it. */
export function markEditorLogRun(runId, { ttlMs = 2 * 60 * 60 * 1000, env = process.env, now = Date.now(), ifIdle = false } = {}) {
  if (!/^[A-Za-z0-9_.:@-]{1,160}$/.test(String(runId || ''))) return false;
  // A recording inside a playtest keeps the playtest's run id.
  if (ifIdle && activeEditorLogRun({ env, now })) return false;
  const path = runFile(env);
  try {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path + '.tmp', JSON.stringify({ run_id: runId, until: now + ttlMs }));
    renameSync(path + '.tmp', path);
    return true;
  } catch { return false; }
}

/** The run ended. Only the run that set the marker (or, with prefix, any id starting with it) clears it. */
export function clearEditorLogRun(runId, { env = process.env, prefix = false } = {}) {
  const current = activeEditorLogRun({ env, now: 0 });
  if (current && (prefix ? !current.startsWith(runId) : current !== runId)) return false;
  try { unlinkSync(runFile(env)); return true; } catch { return false; }
}

export function activeEditorLogRun({ env = process.env, now = Date.now() } = {}) {
  try {
    const value = JSON.parse(readFileSync(runFile(env), 'utf8'));
    return typeof value?.run_id === 'string' && Number(value.until) > now ? value.run_id : null;
  } catch { return null; }
}

// ---- the tail --------------------------------------------------------------------------

/** The editor log to follow: this project's own when it can be proven, never one that proves another project. */
export function defaultEditorLogPath() {
  try {
    const own = resolveOwnEditorLog();
    return own?.path || null;
  } catch (error) {
    // A positive mismatch (another project's log) sends nothing. No log at all also sends nothing.
    if (/prove a build of/.test(String(error?.message))) return null;
    return editorLogCandidates()[0]?.path || null;
  }
}

/**
 * Follow one editor log across collections. collect() returns the lines appended since
 * the last call, already selected and redacted, or null when there is no log to follow.
 * The first time a log is seen only its new lines count, unless it is a fresh session.
 */
export function createEditorLogStream({ resolvePath = defaultEditorLogPath, now = () => Date.now(), fs = { openSync, fstatSync, readSync, closeSync } } = {}) {
  let path = null;
  let resolvedAt = 0;
  let offset = 0;
  let ino = null;
  let rest = '';
  return {
    collect() {
      if (!path || now() - resolvedAt > RESOLVE_EVERY_MS) {
        let next = null;
        try { next = resolvePath(); } catch { next = null; }
        resolvedAt = now();
        if (next !== path) { path = next; offset = -1; rest = ''; }
      }
      if (!path) return null;
      let fd;
      try { fd = fs.openSync(path, 'r'); } catch { path = null; return null; }
      try {
        const stat = fs.fstatSync(fd);
        const sameFile = ino === null || stat.ino === ino;
        if (offset < 0) offset = stat.size <= FRESH_LOG_BYTES ? 0 : stat.size;
        else if (!sameFile || stat.size < offset) { offset = 0; rest = ''; }
        ino = stat.ino;
        let skipped = 0;
        if (stat.size - offset > EDITOR_LOG_READ_MAX) { skipped = stat.size - EDITOR_LOG_READ_MAX - offset; offset = stat.size - EDITOR_LOG_READ_MAX; rest = ''; }
        const length = stat.size - offset;
        if (length <= 0) return { lines: [], dropped: 0, skipped_bytes: 0 };
        const buffer = Buffer.alloc(length);
        const read = fs.readSync(fd, buffer, 0, length, offset);
        offset += read;
        const text = rest + buffer.subarray(0, read).toString('utf8');
        const parts = text.split('\n');
        rest = parts.pop() ?? '';
        if (rest.length > 64 * 1024) rest = '';
        // A skipped burst starts mid-line: drop the partial first line.
        if (skipped && parts.length) parts.shift();
        const picked = selectEditorLogLines(parts);
        return { ...picked, skipped_bytes: skipped };
      } finally { try { fs.closeSync(fd); } catch { /* closed */ } }
    },
    get path() { return path; },
  };
}

/** The check-in field for this minute, or undefined when nothing is to be sent. */
export function editorLogField(stream, { env = process.env, paused = false } = {}) {
  if (env.UEFN_EDITOR_LOG_STREAM === '0' || paused || !stream) return undefined;
  let batch;
  try { batch = stream.collect(); } catch { return undefined; }
  if (!batch?.lines?.length) return undefined;
  const run = activeEditorLogRun({ env });
  return { ...(run ? { run_id: run } : {}), lines: batch.lines };
}

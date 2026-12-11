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
// a minute, each at most 500 UTF-8 bytes after redaction. Never the log file or its path.
// Only a live hosted playtest on the same project can tag a batch.
// Opt out: UEFN_EDITOR_LOG_STREAM=0. The PC owner's pause stops it too.
import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { matchKnownLogIssues } from './error-parser.js';
import { editorLogCandidates, EDITOR_LOG_OPENING_PROJECT } from './log-identity.js';
import { normalizeProjectPath } from './editor-instance-binding.js';

export const EDITOR_LOG_BATCH_MAX = 200;
export const EDITOR_LOG_TEXT_MAX = 500;
/** Total file data read per collection, including cursor continuity checks. */
export const EDITOR_LOG_READ_MAX = 2 * 1024 * 1024;
/** A log first seen smaller than this is a fresh editor session and is read from its start. */
const FRESH_LOG_BYTES = 256 * 1024;
const MAX_CANDIDATES = 8;
const MAX_LINE_BYTES = 64 * 1024;
const MAX_LINES_CONSIDERED = 8192;
const CURSOR_CHECK_BYTES = 128;
const FILE_TIME_SLACK = 2000;
const MAX_RETRY_MS = 5 * 60 * 1000;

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
    .replace(/\b(?:authorization|proxy-authorization|(?:set-)?cookie)\s*:\s*[^\r\n]+/gi, '<redacted header>')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '<url>')
    .replace(/(?:file:\/\/[^"'<>\r\n]+|"(?:[A-Za-z]:[\\/]|\\\\|\/)[^"\r\n]+"|'(?:[A-Za-z]:[\\/]|\\\\|\/)[^'\r\n]+')/gi, '<path>')
    .replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\r\n,;|"'<>]+/g, '<path>')
    .replace(/\/(?:Users|home|private|tmp|var|mnt|Volumes)\/[^\r\n,;|"'<>]+/gi, '<path>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/\[(?=[0-9a-f:.]*:)[0-9a-f:.]+\](?::\d{1,5})?|(?<![\w:])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,}(?:%[\w.-]+)?(?![\w:])/gi, '<ip>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '<ip>')
    .replace(/\b(?:Bearer|Basic)\s+[^\s"'<>]+/gi, '<redacted>')
    .replace(/\b(?:uefn_sk_|sk-proj-|sk-|eg1~|eyJ)[A-Za-z0-9_~.-]{10,}/g, '<redacted>')
    .replace(/((?:[\w-]*(?:api[_-]?key|token|password|secret)|authorization|(?:set[-_])?cookie|credential|session[_-]?id|machine[_-]?id|account[_-]?id|user[_-]?name|email|code)["']?\s*[=:]\s*)(?:"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|[^\s,;&]+)/gi, '$1<redacted>')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ');
}

function clipUtf8(value, bytes) {
  const text = Buffer.from(value);
  if (text.length <= bytes) return value;
  let end = bytes;
  while ((text[end] & 0xc0) === 0x80) end--;
  return text.subarray(0, end).toString('utf8');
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
    const text = clipUtf8(redactEditorLogText(parsed.text), EDITOR_LOG_TEXT_MAX);
    const last = out[out.length - 1];
    if (last && last.text === text && last.level === level && last.at === (parsed.at || undefined)) {
      last.repeat = Math.min((last.repeat || 1) + 1, 1000);
      continue;
    }
    out.push({ ...(parsed.at ? { at: parsed.at } : {}), level,
      ...(parsed.category && parsed.category.length <= 64 ? { category: parsed.category } : {}), text, ...(flag ? { flag } : {}) });
  }
  if (out.length <= max) return { lines: out, dropped: 0 };
  const keep = out.map((line, i) => ({ line, i, score: (line.flag ? 0 : 10) + RANK[line.level] }))
    .sort((a, b) => a.score - b.score || b.i - a.i).slice(0, max).sort((a, b) => a.i - b.i).map(x => x.line);
  return { lines: keep, dropped: out.length - keep.length };
}

const runFile = (env, scope) => join(env.LOCALAPPDATA || join(homedir(), '.uefn-mcp'), 'uefn-mcp', 'editor-log-runs', `${scope.org_id}_${scope.project_id}.json`);
const validScope = scope => /^(?:personal_[A-Za-z0-9._-]{1,119}|org_[a-f0-9]{16,32})$/.test(scope?.org_id || '')
  && /^[a-z0-9][a-z0-9-]{0,62}$/.test(scope?.project_id || '');
const validRun = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);

/** A hosted, resolved playtest may link only lines from this exact Studio/project. */
export function markEditorLogRun(runId, { scope, env = process.env, now = Date.now() } = {}) {
  if (env.UEFN_EDITOR_LOG_STREAM === '0' || !validScope(scope) || !validRun(runId)) return false;
  const path = runFile(env, scope), temp = path + '.' + randomUUID();
  try {
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(temp, JSON.stringify({ run_id: runId, since: now, until: now + 2 * 60 * 60 * 1000 }), { mode: 0o600 });
    renameSync(temp, path);
    return true;
  } catch {
    try { unlinkSync(temp); } catch { /* best effort */ }
    return false;
  }
}

export function clearEditorLogRun(runId, { scope, env = process.env } = {}) {
  if (activeEditorLogRun({ scope, env, now: 0 })?.run_id !== runId) return false;
  try { unlinkSync(runFile(env, scope)); return true; } catch { return false; }
}

export function activeEditorLogRun({ scope, env = process.env, now = Date.now() } = {}) {
  if (!validScope(scope)) return null;
  try {
    const value = JSON.parse(readFileSync(runFile(env, scope), 'utf8'));
    return validRun(value?.run_id) && Number.isFinite(value.since) && value.until > now ? value : null;
  } catch { return null; }
}

function newCursor(stat, skipExisting) {
  return { dev: stat.dev, ino: stat.ino, birth: stat.birthtimeMs, offset: 0, partial: Buffer.alloc(0),
    discardLine: false, checkpoint: Buffer.alloc(0), openProject: '',
    emitFrom: skipExisting || stat.size > FRESH_LOG_BYTES ? stat.size : 0 };
}

function sameFile(stat, cursor) {
  return stat.dev === cursor.dev && stat.ino === cursor.ino && stat.birthtimeMs === cursor.birth;
}

function projectOpened(raw) {
  // Only the engine's own log category can change the project marker. Log
  // messages from Verse or other categories can contain arbitrary text.
  if (UE_LINE.exec(raw)?.[8] !== 'LogValkyrie' || !/^\[[^\]\r\n]+\]\[\s*\d+\]LogValkyrie: Opening project '/.test(raw)) return '';
  const opened = [...raw.matchAll(EDITOR_LOG_OPENING_PROJECT)].at(-1)?.[1];
  return normalizeProjectPath(opened);
}

function consume(cursor, chunk, expectedProject, complete) {
  const bytes = Buffer.concat([cursor.partial, chunk]);
  const start = cursor.offset - cursor.partial.length;
  const eligible = [];
  let lineStart = 0;
  for (let nl = bytes.indexOf(10); nl >= 0; nl = bytes.indexOf(10, lineStart)) {
    if (!cursor.discardLine && nl - lineStart <= MAX_LINE_BYTES) {
      const raw = bytes.subarray(lineStart, nl).toString('utf8');
      const opened = projectOpened(raw);
      if (opened) {
        if (cursor.openProject !== opened) eligible.length = 0;
        cursor.openProject = opened;
      } else if (complete && cursor.openProject === expectedProject && start + lineStart >= cursor.emitFrom) {
        eligible.push(raw);
      }
    }
    cursor.discardLine = false;
    lineStart = nl + 1;
  }
  const remainder = bytes.subarray(lineStart);
  if (remainder.length > MAX_LINE_BYTES) cursor.discardLine = true;
  cursor.partial = cursor.discardLine ? Buffer.alloc(0) : Buffer.from(remainder);
  return eligible.slice(-MAX_LINES_CONSIDERED);
}

/** Only a current relay's exact local project-file marker can admit a log. */
export function createEditorLogStream({ candidates = () => editorLogCandidates({ maxCandidates: MAX_CANDIDATES }), fs = { openSync, fstatSync, lstatSync, readSync, closeSync } } = {}) {
  let currentSession;
  let skipExisting = false;
  const cursors = new Map();
  return {
    suspend() { currentSession = undefined; skipExisting = true; cursors.clear(); },
    collect({ session, projectFile, startedAt } = {}) {
      const expectedProject = normalizeProjectPath(projectFile);
      if (!session || !expectedProject.endsWith('.uefnproject') || !Number.isFinite(startedAt) || startedAt <= 0) return null;
      if (session !== currentSession) {
        if (currentSession !== undefined) skipExisting = true;
        currentSession = session;
        cursors.clear();
      }
      const candidatesNow = candidates().filter(row => row.mtime >= startedAt - FILE_TIME_SLACK);
      if (candidatesNow.length > MAX_CANDIDATES) return null;
      const paths = new Set(candidatesNow.map(row => row.path));
      for (const path of cursors.keys()) if (!paths.has(path)) cursors.delete(path);
      let remaining = EDITOR_LOG_READ_MAX;
      let incomplete = false;
      const matching = [];
      for (const { path } of candidatesNow) {
        let fd;
        try {
          const pathStat = fs.lstatSync(path);
          if (!pathStat.isFile() || pathStat.birthtimeMs < startedAt - FILE_TIME_SLACK) continue;
          fd = fs.openSync(path, 'r');
          const stat = fs.fstatSync(fd);
          if (!sameFile(stat, { dev: pathStat.dev, ino: pathStat.ino, birth: pathStat.birthtimeMs })) continue;
          let previous = cursors.get(path);
          if (previous && (!sameFile(stat, previous) || stat.size < previous.offset)) previous = undefined;
          if (previous && previous.checkpoint.length) {
            if (remaining < previous.checkpoint.length) { incomplete = true; break; }
            const check = Buffer.alloc(previous.checkpoint.length);
            remaining -= check.length;
            if (fs.readSync(fd, check, 0, check.length, previous.offset - check.length) !== check.length
                || !check.equals(previous.checkpoint)) previous = undefined;
          }
          const cursor = previous || newCursor(stat, skipExisting);
          cursors.set(path, cursor);
          let eligible = [];
          if (cursor.offset < stat.size) {
            const length = Math.min(remaining, stat.size - cursor.offset);
            if (!length) { incomplete = true; break; }
            const bytes = Buffer.alloc(length);
            const read = fs.readSync(fd, bytes, 0, length, cursor.offset);
            remaining -= length;
            const complete = cursor.offset + read === stat.size;
            eligible = consume(cursor, bytes.subarray(0, read), expectedProject, complete);
            cursor.offset += read;
            if (read) cursor.checkpoint = Buffer.from(bytes.subarray(Math.max(0, read - CURSOR_CHECK_BYTES), read));
            const after = fs.fstatSync(fd);
            if (!complete || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) { incomplete = true; continue; }
          }
          if (cursor.openProject === expectedProject) matching.push(eligible);
        } catch { cursors.delete(path); incomplete = true; }
        finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* best effort */ } }
      }
      // Resume at the end of any file already present when privacy was suspended.
      if (!incomplete && candidatesNow.length) skipExisting = false;
      if (incomplete || matching.length !== 1) return null;
      return selectEditorLogLines(matching[0]);
    },
  };
}

const UNAVAILABLE = new Set(['no_project', 'ambiguous_project', 'project_not_registered', 'unsupported']);
const TERMINAL = new Set(['bad_request', 'forbidden', 'not_found', 'conflict']);

/** Keep one immutable pending batch in memory. Pause, logout and routing changes discard it. */
export function createEditorLogDelivery(stream, { env = process.env, now = Date.now } = {}) {
  let held;
  return {
    suspend() { held = undefined; stream?.suspend(); },
    prepare(authority) {
      if (!authority || env.UEFN_EDITOR_LOG_STREAM === '0' || !validScope(authority)) return undefined;
      if (held && (held.session !== authority.session || now() - held.created >= MAX_RETRY_MS)) held = undefined;
      if (held) return held.payload;
      const batch = stream?.collect(authority);
      if (!batch?.lines?.length) return undefined;
      const run = activeEditorLogRun({ scope: authority, env, now: now() });
      const run_id = run && batch.lines.every(line => {
        const when = Date.parse(line.at);
        return when >= run.since && when <= now();
      }) ? run.run_id : undefined;
      const payload = { batch_id: randomUUID(), org_id: authority.org_id, ...(run_id ? { run_id } : {}), lines: batch.lines };
      held = { session: authority.session, created: now(), payload };
      return payload;
    },
    accept(payload, receipt) {
      if (held?.payload !== payload) return;
      if ((Number.isSafeInteger(receipt?.stored) && receipt.stored > 0) || receipt?.duplicate === true) {
        if (receipt.org_id === payload.org_id) held = undefined;
      } else if (UNAVAILABLE.has(receipt?.skipped) || TERMINAL.has(receipt?.code)) held = undefined;
    },
  };
}

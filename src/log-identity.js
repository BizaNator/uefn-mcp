/**
 * Editor-log INSTANCE IDENTITY.
 *
 * UEFN numbers concurrent editor instances `UnrealEditorFortnite.log`, `_2.log`,
 * `_3.log`. Picking the newest by mtime — which is what `resolveNewest('editor')`
 * does — answers "which log was written most recently", NOT "which log belongs to
 * an editor that built OUR project". Those are different questions, and reading a
 * verdict out of a stranger's log is a rubber stamp.
 *
 * Observed on a test workstation 2026-07-30 with three editors up:
 *   UnrealEditorFortnite_2.log  digests under VerseProject/Template_CharacterCamerasAndNPCs
 *                               + "Global Verse compile (incremental, 2 packages
 *                                 compiled in 2911.3 ms) finished: SUCCESS."   <- ours
 *   UnrealEditorFortnite.log    digests under VerseProject/FortniteGame only
 *                               + "No packages found requiring compilation."   <- NOT ours
 *   UnrealEditorFortnite_3.log  same as above                                  <- NOT ours
 *
 * `get_build_status` reported `success / 0 errors` off an instance that had never
 * compiled the project. a sibling project traced the same class downstream into
 * `compile_worker.py` (SBAI-5833, their PR #579): if another editor finishes a real
 * build of ITS project inside the read window, that unrelated SUCCESS becomes the
 * verdict for code that may never have compiled.
 *
 * The tell is the digest path. A real build of project X writes
 *   .../Saved/VerseProject/<X>/Verse/Verse.digest.verse
 * An instance that only ever loaded the base game writes VerseProject/FortniteGame.
 *
 * Regexes here are matched against VERBATIM log lines captured from the live box,
 * never a guessed format — a regex that silently never matches yields zero detail
 * while looking healthy.
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, basename } from 'path';
import { SOURCES, CONFIG } from './config.js';

// [2026.07.30-20.15.30:471][327]LogSolaris: Display: Successfully wrote amalgamated
//   digest: C:/Users/dev/AppData/Local/UnrealEditorFortnite/Saved/VerseProject/
//   Template_CharacterCamerasAndNPCs/Verse/Verse.digest.verse
const DIGEST_PROJECT_RE = /VerseProject[\/\\]([A-Za-z0-9_.\-]+)[\/\\]/g;

// Recorded in a real UEFN session. The full file path disambiguates islands
// with the same display name or folder basename.
export const EDITOR_LOG_OPENING_PROJECT = /LogValkyrie: Opening project '([^'\r\n]+\.uefnproject)'/g;

// NOTE: this module answers WHOSE log this is, and nothing else. It deliberately does
// NOT parse compile verdicts. That regex is pinned production code shared with
// an earlier compile broker and lives in exactly one place, client/canary_verdict.py
// (`_VERDICT_RE` / `_NO_PACKAGES`). A second copy here in JS would be a drift risk for
// no benefit -- nothing in the MCP server needs it, and the canary is the only thing
// entitled to turn a log into a compile verdict.

/** Base-game digests: present in every instance, so they prove nothing on their own. */
const BASE_GAME_PROJECT = 'FortniteGame';

/**
 * The UEFN project name this process is responsible for.
 *
 * Derived from ONE root wherever possible — two independently-settable paths that
 * must agree is a bug generator (the reviewer). Precedence: explicit name -> project
 * root -> the Verse source root we already carry.
 */
export function deriveProjectName(explicitPath) {
  if (process.env.UEFN_PROJECT_NAME) return process.env.UEFN_PROJECT_NAME.trim();

  const root = explicitPath || process.env.UEFN_PROJECT_PATH;
  if (root) return basename(root.replace(/[\/\\]+$/, ''));

  // Fall back to the Verse source root, e.g.
  //   .../UEFN/CityOfBrains/Plugins/CityOfBrains/Content/Verse/  -> CityOfBrains
  //   .../UEFN/MyIsland/Content/Verse/                           -> MyIsland
  // The digest is written under the PROJECT name, so a plugin segment must not win.
  const vr = (CONFIG.projectRoot || '').replace(/[\/\\]+$/, '');
  if (!vr) return null;
  const parts = vr.split(/[\/\\]+/);
  const contentIdx = parts.lastIndexOf('Content');
  if (contentIdx <= 0) return null;
  let idx = contentIdx - 1;
  // step back over  Plugins/<PluginName>
  if (idx >= 1 && parts[idx - 1] === 'Plugins') idx -= 2;
  return parts[idx] || null;
}

/** Every live (non-backup) editor log, newest first. */
export function editorLogCandidates({ maxCandidates = Infinity } = {}) {
  const src = SOURCES.editor;
  let files;
  try {
    files = readdirSync(src.dir);
  } catch {
    return [];
  }
  const logs = files.filter((f) => src.match.test(f));
  if (logs.length > maxCandidates) return [];
  return logs
    .map((f) => {
      const p = join(src.dir, f);
      try {
        return { path: p, mtime: statSync(p).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime);
}

/**
 * What does this log text prove about WHICH project the instance built?
 * Pure function over text so it is unit-testable without a live editor.
 */
export function classifyLogText(text, projectName) {
  const projects = new Set();
  let m;
  DIGEST_PROJECT_RE.lastIndex = 0;
  while ((m = DIGEST_PROJECT_RE.exec(text)) !== null) projects.add(m[1]);

  return {
    projectsSeen: [...projects],
    // The load-bearing test: digests written under OUR project name.
    provesProject: Boolean(projectName) && projects.has(projectName),
    onlyBaseGame: projects.size > 0 && [...projects].every((p) => p === BASE_GAME_PROJECT),
  };
}

export function readLogText(path) {
  return readFileSync(path, 'utf-8');
}

/**
 * Resolve the editor log belonging to OUR project.
 *
 * Sweeps candidates newest-first and returns the first whose digests prove our
 * project. RAISES when none can be proven rather than handing back a stranger's
 * verdict — unknown or unreadable counts as not-ours.
 *
 * When no project name can be determined at all we cannot make the judgement, so
 * we fall back to newest-by-mtime and say so via `identityProven: false`. Callers
 * must not present an unproven verdict as authoritative.
 */
export function resolveOwnEditorLog({ projectPath, projectName } = {}) {
  const name = projectName || deriveProjectName(projectPath);
  const candidates = editorLogCandidates();

  if (candidates.length === 0) {
    throw new Error(
      `No editor log found in ${SOURCES.editor.dir}. Cannot determine build status ` +
        `for ${name || 'an unnamed project'}.`
    );
  }

  if (!name) {
    return {
      path: candidates[0].path,
      identityProven: false,
      projectName: null,
      identityWarning:
        'Project name unknown (set UEFN_PROJECT_PATH or UEFN_PROJECT_NAME). Fell back to the ' +
        'newest editor log by mtime, which may belong to a DIFFERENT editor instance. Treat ' +
        'this verdict as unproven.',
      candidatesInspected: candidates.length,
    };
  }

  const inspected = [];
  const seenAcross = [];
  for (const c of candidates) {
    let info;
    try {
      info = classifyLogText(readLogText(c.path), name);
    } catch (e) {
      inspected.push(`${basename(c.path)} (unreadable: ${e.message})`);
      continue; // unreadable counts as not-ours
    }
    if (info.provesProject) {
      return {
        path: c.path,
        identityProven: true,
        projectName: name,
        projectsSeen: info.projectsSeen,
        candidatesInspected: candidates.length,
      };
    }
    inspected.push(
      `${basename(c.path)} (built: ${info.projectsSeen.join(', ') || 'nothing identifiable'})`
    );
    // Accumulate what every candidate log claims to have built, so the pending-vs-mismatch
    // decision below rests on evidence rather than on absence.
    for (const p of info.projectsSeen) seenAcross.push(p);
  }

  // TWO DIFFERENT STATES, and collapsing them is a real defect -- this is the exact
  // mistake caught in review of a sibling project hours before shipping it here:
  //
  //   a) a log PROVES a DIFFERENT project  -> genuinely not-ours -> refusing is correct
  //   b) NOTHING proves ours YET           -> healthy startup window -> must be RETRYABLE
  //
  // (b) is not theoretical. A cold editor writes FortniteGame digests before its project
  // digest, so for roughly the first minute after every launch nothing proves the project.
  // an earlier watchdog relaunches editors routinely, so throwing here would hard-fail
  // their compile gate after every relaunch -- and the message would read like a
  // misconfigured box rather than a race. A flapping gate gets switched off, and then
  // there is no gate at all: worse than the bug this identity check was added to fix.
  //
  // Fail OPEN-AND-RETRYABLE on pending; fail CLOSED only on a positive mismatch.
  const others = [...new Set(seenAcross.filter((p) => p && p !== name && p !== 'FortniteGame'))];

  if (others.length === 0) {
    // Nothing identifiable, or only FortniteGame (pre-project-load). NOT a mismatch.
    return {
      path: candidates[0]?.path ?? null,
      identityProven: false,
      identityPending: true,
      reason: 'identityPending',
      projectName: name,
      projectsSeen: seenAcross,
      candidatesInspected: candidates.length,
      warning:
        `No editor log proves project "${name}" YET -- only ${seenAcross.join(', ') || 'nothing'} ` +
        `seen. This is the normal startup window before a project's digests are written, so it is ` +
        `PENDING rather than wrong. Retry; do not treat as a verdict.`,
    };
  }

  // A different project positively identified -> genuine mismatch -> refuse.
  // Remediation order matters: the likeliest cause first, per the rule that the first
  // fix offered is the one people take.
  throw new Error(
    `Editor log(s) prove a build of ${others.join(', ')}, not "${name}". Refusing to report a ` +
      `verdict from another instance's log. Inspected newest-first: ${inspected.join('; ')}. ` +
      `FIX 1: confirm UEFN actually has ${name} open (a second editor instance is the usual cause). ` +
      `FIX 2: set UEFN_PROJECT_NAME if the project is named differently from its folder.`
  );
}

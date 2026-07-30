/**
 * Editor-log INSTANCE IDENTITY.
 *
 * UEFN numbers concurrent editor instances `UnrealEditorFortnite.log`, `_2.log`,
 * `_3.log`. Picking the newest by mtime — which is what `resolveNewest('editor')`
 * does — answers "which log was written most recently", NOT "which log belongs to
 * an editor that built OUR project". Those are different questions, and reading a
 * verdict out of a stranger's log is a rubber stamp.
 *
 * Observed on EROS 2026-07-30 with three editors up:
 *   UnrealEditorFortnite_2.log  digests under VerseProject/Template_CharacterCamerasAndNPCs
 *                               + "Global Verse compile (incremental, 2 packages
 *                                 compiled in 2911.3 ms) finished: SUCCESS."   <- ours
 *   UnrealEditorFortnite.log    digests under VerseProject/FortniteGame only
 *                               + "No packages found requiring compilation."   <- NOT ours
 *   UnrealEditorFortnite_3.log  same as above                                  <- NOT ours
 *
 * `get_build_status` reported `success / 0 errors` off an instance that had never
 * compiled the project. verse-cortex traced the same class downstream into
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
//   digest: C:/Users/Biza/AppData/Local/UnrealEditorFortnite/Saved/VerseProject/
//   Template_CharacterCamerasAndNPCs/Verse/Verse.digest.verse
const DIGEST_PROJECT_RE = /VerseProject[\/\\]([A-Za-z0-9_.\-]+)[\/\\]/g;

// [2026.07.30-20.15.30:209][327]LogSolLoadCompiler: Display: Global Verse compile
//   (incremental, 2 packages compiled in 2911.3 ms) finished: SUCCESS.
const REAL_COMPILE_RE =
  /Global Verse compile\s*\(incremental,\s*(\d+)\s*packages? compiled in [^)]*\)\s*finished:\s*(SUCCESS|FAILED)/i;

// "Global Verse compile finished: No packages found requiring compilation."
const NO_PACKAGES_RE = /Global Verse compile finished:\s*No packages found requiring compilation/i;

/** Base-game digests: present in every instance, so they prove nothing on their own. */
const BASE_GAME_PROJECT = 'FortniteGame';

/**
 * The UEFN project name this process is responsible for.
 *
 * Derived from ONE root wherever possible — two independently-settable paths that
 * must agree is a bug generator (vi-lead). Precedence: explicit name -> project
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
export function editorLogCandidates() {
  const src = SOURCES.editor;
  let files;
  try {
    files = readdirSync(src.dir);
  } catch {
    return [];
  }
  return files
    .filter((f) => src.match.test(f))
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

  const compile = REAL_COMPILE_RE.exec(text);
  return {
    projectsSeen: [...projects],
    // The load-bearing test: digests written under OUR project name.
    provesProject: Boolean(projectName) && projects.has(projectName),
    onlyBaseGame: projects.size > 0 && [...projects].every((p) => p === BASE_GAME_PROJECT),
    sawRealCompile: Boolean(compile),
    realCompileResult: compile ? compile[2].toLowerCase() : null,
    sawNoPackages: NO_PACKAGES_RE.test(text),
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
        sawRealCompile: info.sawRealCompile,
        candidatesInspected: candidates.length,
      };
    }
    inspected.push(
      `${basename(c.path)} (built: ${info.projectsSeen.join(', ') || 'nothing identifiable'})`
    );
  }

  throw new Error(
    `No editor log proves a build of project "${name}". Refusing to report a verdict from ` +
      `another instance's log. Inspected newest-first: ${inspected.join('; ')}. ` +
      `Open ${name} in UEFN and compile it, or set UEFN_PROJECT_NAME if the project is named ` +
      `differently from its folder.`
  );
}

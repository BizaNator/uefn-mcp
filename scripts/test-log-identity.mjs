#!/usr/bin/env node
/**
 * Regression tests for editor-log INSTANCE IDENTITY.
 *
 * The CANARY verdict logic is deliberately NOT retested here: it lives in
 * client/canary_verdict.py (the single implementation, shared with islandcrew's
 * compile broker) and is covered by client/test_canary_verdict.py.
 *
 * Every fixture below is a VERBATIM line shape captured from a live UEFN 41.30 box
 * on 2026-07-30, not an invented format. That matters: verse-cortex lost real time
 * to a two-number error regex that silently never matched a four-number span, so a
 * fix-loop got zero detail while looking healthy. A regex that never matches is
 * indistinguishable from "nothing was wrong" — which is the exact false-green class
 * this whole change exists to kill.
 *
 * Pure functions over text: no editor, no ports, no network. Safe anywhere.
 *   npm run test:identity
 */
import { classifyLogText } from '../src/log-identity.js';

const OURS = 'Template_CharacterCamerasAndNPCs';

// --- verbatim fixtures ------------------------------------------------------
const L = {
  // [327] is the frame counter; LogSolLoadCompiler is the real category.
  compileSuccess:
    '[2026.07.30-20.15.30:209][327]LogSolLoadCompiler: Display: Global Verse compile ' +
    '(incremental, 2 packages compiled in 2911.3 ms) finished: SUCCESS.',
  compileFailed:
    '[2026.07.30-20.15.30:209][327]LogSolLoadCompiler: Display: Global Verse compile ' +
    '(incremental, 1 packages compiled in 812.4 ms) finished: FAILED.',
  noPackages:
    '[2026.07.30-19.48.34:100][700]LogSolLoadCompiler: Display: Global Verse compile ' +
    'finished: No packages found requiring compilation.',
  digestOurs:
    '[2026.07.30-20.15.30:471][327]LogSolaris: Display: Successfully wrote amalgamated ' +
    'digest: C:/Users/Biza/AppData/Local/UnrealEditorFortnite/Saved/VerseProject/' +
    OURS + '/Verse/Verse.digest.verse',
  digestBaseGame:
    '[2026.07.30-19.48.34:269][700]LogSolaris: Display: Successfully wrote amalgamated ' +
    'digest: C:/Users/Biza/AppData/Local/UnrealEditorFortnite/Saved/VerseProject/' +
    'FortniteGame/Verse/Verse.digest.verse',
  verseBuildSuccess: '[2026.07.30-20.15.30:449][327]VerseBuild: SUCCESS -- Build complete.',
};
const join = (...ls) => ls.join('\n');

let failed = 0;
function eq(label, got, want) {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
}

console.log('classifyLogText — which project does this log prove a build of?');
{
  const ours = classifyLogText(join(L.digestBaseGame, L.digestOurs, L.compileSuccess), OURS);
  eq('digests under our name prove the project', ours.provesProject, true);
  eq('base-game digests alongside ours do not confuse it', ours.onlyBaseGame, false);

  const stranger = classifyLogText(join(L.digestBaseGame, L.noPackages), OURS);
  eq('base-game-only log does NOT prove our project', stranger.provesProject, false);
  eq('base-game-only log is flagged as such', stranger.onlyBaseGame, true);

  // Compile VERDICTS are deliberately not this module's job — a log can prove whose it
  // is while saying nothing about whether a compile happened. Those are orthogonal, and
  // the verdict half lives only in client/canary_verdict.py.
  eq('identity holds even with no compile line at all',
    classifyLogText(L.digestOurs, OURS).provesProject, true);

  // Windows-style separators appear in some log paths; both must parse.
  const backslash = classifyLogText(`...VerseProject\\${OURS}\\Verse\\Verse.digest.verse`, OURS);
  eq('backslash digest paths parse too', backslash.provesProject, true);

  // A substring of another project name must not count as a match.
  eq('prefix collision does not match', classifyLogText(L.digestOurs, 'Template_Char').provesProject, false);
}

console.log('\nnot-yet-provable (cold editor) vs wrong-project (real mismatch)');
{
  // The distinction resolveOwnEditorLog now rests on, and it has been gotten wrong twice:
  // once in verse-cortex's compile_worker (caught by verse-eros) and once in the first
  // attempt at this very fix. A cold editor is NOT "nothing seen" — it has already written
  // FortniteGame digests — so the discriminator must be a FOREIGN project, never "any
  // project at all". Verbatim fixtures only: a paraphrased log line passed the wrong model.
  const stranger = L.digestOurs.replace(OURS, 'SomeOtherProject');

  const cold = classifyLogText(L.digestBaseGame, OURS);
  eq('cold editor: our project not proven', cold.provesProject, false);
  eq('cold editor: only the base game seen -> retryable, not a mismatch',
    cold.onlyBaseGame, true);
  eq('cold editor: no FOREIGN project seen',
    (cold.projectsSeen || []).some((p) => p !== 'FortniteGame' && p !== OURS), false);

  const foreign = classifyLogText(stranger, OURS);
  eq('stranger: our project not proven', foreign.provesProject, false);
  eq('stranger: a FOREIGN project IS identified -> positive mismatch',
    (foreign.projectsSeen || []).some((p) => p !== 'FortniteGame' && p !== OURS), true);
  eq('stranger: not merely the base game', foreign.onlyBaseGame, false);
}

console.log(`\n${failed === 0 ? 'PASS — all instance-identity assertions hold' : `FAIL — ${failed} assertion(s)`}`);
process.exit(failed === 0 ? 0 : 1);

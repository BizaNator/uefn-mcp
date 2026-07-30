#!/usr/bin/env node
/**
 * Regression tests for editor-log INSTANCE IDENTITY and the CANARY verdict logic.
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
import { verdictFromLog, combineVerdicts } from '../src/canary.js';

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
  eq('the incremental-compile line is recognised', ours.sawRealCompile, true);
  eq('its result is parsed', ours.realCompileResult, 'success');

  const stranger = classifyLogText(join(L.digestBaseGame, L.noPackages), OURS);
  eq('base-game-only log does NOT prove our project', stranger.provesProject, false);
  eq('base-game-only log is flagged as such', stranger.onlyBaseGame, true);
  eq('"No packages found" is not a real compile', stranger.sawRealCompile, false);

  // Windows-style separators appear in some log paths; both must parse.
  const backslash = classifyLogText(`...VerseProject\\${OURS}\\Verse\\Verse.digest.verse`, OURS);
  eq('backslash digest paths parse too', backslash.provesProject, true);

  // A substring of another project name must not count as a match.
  eq('prefix collision does not match', classifyLogText(L.digestOurs, 'Template_Char').provesProject, false);
}

console.log('\nverdictFromLog — gate on a POSITIVE pass, never absence-of-failure');
{
  const oursSuccess = join(L.digestOurs, L.compileSuccess, L.verseBuildSuccess);
  const oursFailed = join(L.digestOurs, L.compileFailed);
  const strangerLog = join(L.digestBaseGame, L.noPackages);

  eq('known-good + real SUCCESS = honest',
    verdictFromLog(oursSuccess, { projectName: OURS, expect: 'success' }).verdict, 'honest');
  eq('known-bad + real FAILED = honest',
    verdictFromLog(oursFailed, { projectName: OURS, expect: 'failure' }).verdict, 'honest');

  // THE dangerous case: source that must not compile came back green.
  eq('known-bad + SUCCESS = rubber-stamp',
    verdictFromLog(oursSuccess, { projectName: OURS, expect: 'failure' }).verdict, 'rubber-stamp');

  // Absence of failure is not a pass.
  eq('"No packages found" is never a pass',
    verdictFromLog(join(L.digestOurs, L.noPackages), { projectName: OURS, expect: 'success' }).verdict, 'unproven');
  eq('another instance\'s log is never a pass',
    verdictFromLog(strangerLog, { projectName: OURS, expect: 'success' }).verdict, 'unproven');
  eq('no project name is never a pass',
    verdictFromLog(oursSuccess, { projectName: null, expect: 'success' }).verdict, 'unproven');
  eq('wrong-instance is named as the reason',
    verdictFromLog(strangerLog, { projectName: OURS, expect: 'success' }).reason, 'wrong-instance');
}

console.log('\ncombineVerdicts — HONEST requires BOTH halves to positively pass');
{
  const h = { verdict: 'honest' }, u = { verdict: 'unproven' }, r = { verdict: 'rubber-stamp' };
  eq('honest + honest', combineVerdicts({ knownBad: h, knownGood: h }).state, 'HONEST');
  eq('honest + unproven', combineVerdicts({ knownBad: h, knownGood: u }).state, 'UNPROVEN');
  eq('unproven + honest', combineVerdicts({ knownBad: u, knownGood: h }).state, 'UNPROVEN');
  eq('rubber-stamp dominates', combineVerdicts({ knownBad: r, knownGood: h }).state, 'RUBBER-STAMP');
  eq('healthy flag only when HONEST', combineVerdicts({ knownBad: h, knownGood: h }).healthy, true);
  eq('unproven is not healthy', combineVerdicts({ knownBad: u, knownGood: u }).healthy, false);
}

console.log(`\n${failed === 0 ? 'PASS — all identity + canary assertions hold' : `FAIL — ${failed} assertion(s)`}`);
process.exit(failed === 0 ? 0 : 1);

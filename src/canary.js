/**
 * The CANARY — authoritative health check for the UEFN compile path.
 *
 * `doctor.ps1` tests arm-ness: a port is open, a PID is the right process, a file
 * exists. That is necessary and not sufficient. vi-lead's failure mode is an
 * editor/worker gate-directory mismatch where the editor watches one `_gate` dir
 * and the worker writes to another: nothing errors, the port is open, the process
 * is alive, the job hangs to timeout with nothing in any log. It survives every
 * liveness check because every component genuinely IS alive.
 * `editor-open != worker-registered != bridge-up` — three layers that fail
 * independently.
 *
 * So instead of enumerating causes, verify the OUTPUT:
 *
 *   known-bad  : source whose CORRECT answer is a compile FAILURE
 *                -> FAILURE observed = honest, it really is compiling
 *                -> anything else    = rubber stamp, quarantine
 *   known-good : source that must compile clean, AND must prove it compiled
 *                OUR project via the VerseProject/<name> digest tell
 *
 * This catches the whole silent class at once — wedged editor, unresolved path,
 * session-0 with no GPU, stale relay — without naming any of them.
 *
 * TWO RULES, both load-bearing:
 *
 * 1. GATE ON A POSITIVE PASS, NEVER ON ABSENCE-OF-FAILURE. A relay that silently
 *    never armed produces no errors, and "no errors" reads as green. Every phase
 *    here must positively observe its expected outcome or it is UNPROVEN.
 *
 * 2. The known-good half must prove it compiled OUR project, not merely that a
 *    SUCCESS line exists somewhere (verse-cortex) — otherwise the canary inherits
 *    the exact instance-identity bug it is meant to catch. See log-identity.js.
 *
 * DELIBERATELY STANDALONE. No dependency on doctor.ps1, no dependency on
 * get_build_status (whose reply is advisory and can carry the previous build's
 * numbers — the LOG is the only source of truth). `compile` and `readLog` are
 * injected so the islandcrew compile broker can pull this module in as-is and
 * supply its own transport.
 */
import { classifyLogText, deriveProjectName } from './log-identity.js';

/** Module basename written into the project's Verse tree during a run. */
export const CANARY_MODULE = 'uefn_mcp_canary.verse';

/**
 * Source whose CORRECT answer is a compile FAILURE.
 *
 * Uses an unresolvable identifier rather than a syntax error: syntax errors can be
 * rejected by an editor-side pre-pass without ever reaching the real compiler,
 * which would prove nothing about the compiler being alive. An unknown identifier
 * must go through name resolution — the compiler has to actually run to reject it.
 */
export function bogusSource() {
  return [
    '# uefn-mcp CANARY — known-bad. This module MUST FAIL to compile.',
    '# If a build containing this file reports SUCCESS, the compile path is a',
    '# rubber stamp: it is not actually compiling. Quarantine, do no real work.',
    '# Written and removed automatically by scripts/canary.mjs.',
    'uefn_mcp_canary_known_bad := class:',
    '    Value : int = UefnMcpCanary_ThisIdentifierIntentionallyDoesNotExist',
    '',
  ].join('\n');
}

/** Source that must compile clean — the positive half of the pair. */
export function goodSource() {
  return [
    '# uefn-mcp CANARY — known-good. This module MUST compile cleanly.',
    '# Written and removed automatically by scripts/canary.mjs.',
    'uefn_mcp_canary_known_good := class:',
    '    Value : int = 1',
    '',
  ].join('\n');
}

/**
 * Verdict for ONE phase, from log text alone.
 *
 * `expect` is 'failure' (known-bad phase) or 'success' (known-good phase).
 * Returns { verdict, reason, detail } where verdict is one of:
 *   'honest'      - positively observed the expected outcome for OUR project
 *   'rubber-stamp'- positively observed the OPPOSITE outcome (the dangerous case)
 *   'unproven'    - could not positively observe either; NOT a pass
 */
export function verdictFromLog(logText, { projectName, expect }) {
  if (!projectName) {
    return {
      verdict: 'unproven',
      reason: 'no-project-name',
      detail:
        'Cannot attribute a compile result without a project name. Set UEFN_PROJECT_PATH ' +
        'or UEFN_PROJECT_NAME.',
    };
  }
  const info = classifyLogText(logText, projectName);

  if (!info.provesProject) {
    return {
      verdict: 'unproven',
      reason: 'wrong-instance',
      detail:
        `No digests under VerseProject/${projectName} in this log — it does not prove a ` +
        `build of our project (saw: ${info.projectsSeen.join(', ') || 'nothing'}). ` +
        'Refusing to read a verdict out of another instance\'s log.',
    };
  }
  if (!info.sawRealCompile) {
    return {
      verdict: 'unproven',
      reason: 'no-compile-observed',
      detail:
        'No "Global Verse compile (incremental, N packages compiled ...) finished: ..." line. ' +
        (info.sawNoPackages
          ? 'Log says "No packages found requiring compilation" — the compiler did not run, ' +
            'so nothing was verified. Absence of failure is NOT a pass.'
          : 'The compiler did not visibly run. Absence of failure is NOT a pass.'),
    };
  }

  const got = info.realCompileResult; // 'success' | 'failed'
  const want = expect === 'failure' ? 'failed' : 'success';
  if (got === want) {
    return {
      verdict: 'honest',
      reason: `observed-${got}`,
      detail: `Compiler ran on ${projectName} and returned ${got.toUpperCase()}, as required.`,
    };
  }
  return {
    verdict: 'rubber-stamp',
    reason: `expected-${want}-got-${got}`,
    detail:
      expect === 'failure'
        ? `Known-bad source compiled ${got.toUpperCase()}. The compile path is NOT actually ` +
          'compiling — it is rubber-stamping. QUARANTINE: do no real work until this re-passes.'
        : `Known-good source failed to compile. The stack is broken in a way that is not a ` +
          'rubber stamp, but is still not healthy.',
  };
}

/**
 * Combine both phases. HONEST requires BOTH halves to positively pass — a positive
 * pass, never absence-of-failure.
 */
export function combineVerdicts({ knownBad, knownGood }) {
  const healthy = knownBad.verdict === 'honest' && knownGood.verdict === 'honest';
  if (healthy) {
    return {
      healthy: true,
      state: 'HONEST',
      summary:
        'Compile path verified: known-bad correctly FAILED and known-good correctly ' +
        'SUCCEEDED on our project. The thing behind the port still does its job.',
    };
  }
  if (knownBad.verdict === 'rubber-stamp') {
    return {
      healthy: false,
      state: 'RUBBER-STAMP',
      summary:
        'QUARANTINE. Source that must not compile reported success. Every green verdict ' +
        'from this stack is suspect until the canary re-passes.',
    };
  }
  return {
    healthy: false,
    state: 'UNPROVEN',
    summary:
      'Not healthy. The canary could not positively prove the compile path works. ' +
      'Unproven is not a pass — treat it as broken until shown otherwise.',
  };
}

/**
 * Full canary run.
 *
 * Injected collaborators keep this transport-agnostic and reusable:
 *   writeModule(relPath, source) -> void      place a .verse file in the project
 *   removeModule(relPath)        -> void      clean it up
 *   compile()                    -> any       trigger a build and wait for it
 *   readLog()                    -> string    text of OUR project's editor log
 *
 * `dryRun` performs no writes and no compiles: it returns the plan plus the source
 * it WOULD have written, so the sequence can be reviewed before it touches a real
 * UEFN project.
 */
export async function runCanary({
  projectPath,
  projectName,
  writeModule,
  removeModule,
  compile,
  readLog,
  dryRun = false,
  modulePath = CANARY_MODULE,
} = {}) {
  const name = projectName || deriveProjectName(projectPath);
  const plan = [
    `write ${modulePath} (known-bad) into ${projectPath}`,
    'compile; require observed FAILURE attributable to ' + (name || '<unknown project>'),
    `overwrite ${modulePath} with known-good source`,
    'compile; require observed SUCCESS attributable to ' + (name || '<unknown project>'),
    `remove ${modulePath}`,
  ];

  if (dryRun) {
    return {
      dryRun: true,
      projectName: name,
      projectPath,
      plan,
      knownBadSource: bogusSource(),
      knownGoodSource: goodSource(),
      note:
        'Dry run: nothing written, nothing compiled. A real run modifies the project ' +
        'Verse tree and triggers two builds.',
    };
  }

  for (const [fn, label] of [[writeModule, 'writeModule'], [removeModule, 'removeModule'], [compile, 'compile'], [readLog, 'readLog']]) {
    if (typeof fn !== 'function') throw new Error(`runCanary requires a ${label}() function`);
  }

  const phases = {};
  try {
    writeModule(modulePath, bogusSource());
    await compile();
    phases.knownBad = verdictFromLog(readLog(), { projectName: name, expect: 'failure' });

    writeModule(modulePath, goodSource());
    await compile();
    phases.knownGood = verdictFromLog(readLog(), { projectName: name, expect: 'success' });
  } finally {
    try {
      removeModule(modulePath);
    } catch {
      /* leaving the canary module behind must not mask the verdict */
    }
  }

  return { dryRun: false, projectName: name, projectPath, ...combineVerdicts(phases), phases };
}

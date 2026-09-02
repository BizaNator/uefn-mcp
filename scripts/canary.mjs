#!/usr/bin/env node
/**
 * Canary ORCHESTRATION — `npm run canary`.
 *
 * Contains NO verdict logic. Every verdict comes from client/canary_verdict.py, which
 * is the single shared implementation (islandcrew's compile broker consumes the same
 * core). Two implementations that agree until they don't is the bug class this whole
 * change exists to remove, so this file only sequences the steps:
 *
 *   write known-bad -> SAVE -> compile -> ask Python for the verdict (expect FAIL)
 *   write known-good -> SAVE -> compile -> ask Python for the verdict (expect PASS)
 *   remove the module
 *
 * THE SAVE IS LOAD-BEARING. UEFN only ingests a just-written .verse after a save.
 * Writing the file and reading the log without saving first reads the empty case
 * ("No packages found requiring compilation") and, if that were treated as anything
 * other than "not yet", would produce a false verdict in BOTH directions. The Python
 * core maps it to INDETERMINATE for exactly this reason.
 *
 *   node scripts/canary.mjs --project <UEFN project root> [--run] [--json]
 *
 * Dry run by default: a real run writes into the project's Verse tree and compiles.
 */
import { writeFileSync, unlinkSync, mkdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { resolveOwnEditorLog, deriveProjectName } from '../src/log-identity.js';
import { withVerseWorkflow } from '../src/verse-workflow-client.js';
import { runEditorPython } from '../src/editor-python-client.js';
import { buildSaveEditor } from '../src/asset-tools.js';
import { CONFIG } from '../src/config.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const VERDICT_PY = join(HERE, '..', 'client', 'canary_verdict.py');
const CANARY_MODULE = 'uefn_mcp_canary.verse';

// Source whose CORRECT answer is a compile FAILURE. An unresolvable identifier rather
// than a syntax error: a syntax error can be rejected by an editor-side pre-pass without
// the real compiler ever running, which would prove nothing.
const KNOWN_BAD = `# uefn-mcp CANARY — known-bad. This module MUST FAIL to compile.
# If a build containing this file reports SUCCESS, the compile path is a rubber
# stamp: it is not actually compiling. Quarantine — do no real work until it re-passes.
# Written and removed automatically by scripts/canary.mjs.
uefn_mcp_canary_known_bad := class:
    Value : int = UefnMcpCanary_ThisIdentifierIntentionallyDoesNotExist
`;

const KNOWN_GOOD = `# uefn-mcp CANARY — known-good. This module MUST compile cleanly.
# Written and removed automatically by scripts/canary.mjs.
uefn_mcp_canary_known_good := class:
    Value : int = 1
`;

function parseArgs(argv) {
  const out = { dryRun: true, json: false, project: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project' || a === '-p') out.project = argv[++i];
    else if (a === '--run') out.dryRun = false;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`uefn-mcp canary — authoritative compile-path health check

  node scripts/canary.mjs --project <UEFN project root> [--run] [--json]

  --project, -p   UEFN project root (default: $UEFN_PROJECT_PATH)
  --run           Actually write the canary module, save, and compile twice.
                  WITHOUT this it is a DRY RUN and touches nothing.
  --json          Machine-readable output.

Verdicts come from client/canary_verdict.py (shared with the islandcrew broker).
Exit 0 only on HEALTHY. RUBBER_STAMP and INDETERMINATE both exit 1 —
INDETERMINATE is not a pass.`);
  process.exit(0);
}

const projectPath = args.project || process.env.UEFN_PROJECT_PATH;
if (!projectPath) {
  console.error('canary: no project. Pass --project <UEFN project root> or set UEFN_PROJECT_PATH.');
  process.exit(1);
}

// Everything derives from the ONE root.
const verseDir = join(projectPath, 'Content', 'Verse');
const modulePath = join(verseDir, CANARY_MODULE);
const projectName = deriveProjectName(projectPath);

if (args.dryRun) {
  const plan = [
    `write ${CANARY_MODULE} (known-bad) into ${verseDir}`,
    'save_editor  <- REQUIRED: UEFN does not ingest an unsaved .verse',
    'compile, then ask canary_verdict.py for the verdict (expect FAIL)',
    `overwrite ${CANARY_MODULE} with known-good source`,
    'save_editor, compile, ask for the verdict (expect PASS, packages >= 1)',
    `remove ${CANARY_MODULE}`,
  ];
  if (args.json) {
    console.log(JSON.stringify({ dryRun: true, projectName, projectPath, verseDir, plan }, null, 2));
  } else {
    console.log('=== uefn-mcp canary — DRY RUN (nothing written, nothing compiled) ===');
    console.log(`project : ${projectName || '<unknown>'}  (${projectPath})`);
    console.log(`verse   : ${verseDir}`);
    console.log(`verdict : ${VERDICT_PY}`);
    console.log('\nplan:');
    plan.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
    console.log('\nknown-bad source (its CORRECT answer is a compile FAILURE):');
    console.log(KNOWN_BAD.replace(/^/gm, '    '));
    console.log('re-run with --run to execute.');
  }
  process.exit(0);
}

// --- real run ---------------------------------------------------------------
const writeModule = (src) => {
  mkdirSync(dirname(modulePath), { recursive: true });
  writeFileSync(modulePath, src, 'utf-8');
};
const removeModule = () => { if (existsSync(modulePath)) unlinkSync(modulePath); };

// UEFN ingests a .verse only after a save. Without this the log shows the empty case.
const saveEditor = async () => {
  try {
    await runEditorPython(buildSaveEditor({}));
  } catch (e) {
    console.error(`canary: save_editor failed (${e.message}). Without a save UEFN will not ` +
                  'ingest the canary module and the verdict will be INDETERMINATE.');
  }
};

// The reply is ADVISORY and can carry the previous build's numbers — ignored on purpose.
// The log is the sole source of truth.
const compile = async () => {
  try {
    await withVerseWorkflow(CONFIG.verseWorkflow, (c) => c.compileProject({ timeoutMs: 180_000 }));
  } catch (e) {
    console.error(`canary: compile trigger errored (continuing — the log is the verdict): ${e.message}`);
  }
  await new Promise((r) => setTimeout(r, 5000)); // let UEFN finish its scan + digest write
};

function askVerdict(expect) {
  const logPath = resolveOwnEditorLog({ projectPath, projectName }).path;
  const py = spawnSync('python', [VERDICT_PY, '--project-root', projectPath, '--log', logPath,
                                  '--expect', expect, '--json'], { encoding: 'utf-8' });
  if (py.error) throw new Error(`could not run ${VERDICT_PY}: ${py.error.message}`);
  try {
    return JSON.parse(py.stdout);
  } catch {
    throw new Error(`canary_verdict.py produced unparseable output:\n${py.stdout}\n${py.stderr}`);
  }
}

let phases = {};
try {
  writeModule(KNOWN_BAD);
  await saveEditor();
  await compile();
  phases.knownBad = askVerdict('bad');

  writeModule(KNOWN_GOOD);
  await saveEditor();
  await compile();
  phases.knownGood = askVerdict('good');
} finally {
  removeModule();
}

// Combination rule also lives in Python; mirror only the trivial join here.
const bad = phases.knownBad.gate;
const good = phases.knownGood.gate;
const state = bad === 'PASS' && good === 'PASS' ? 'HEALTHY'
            : bad === 'FAIL' ? 'RUBBER_STAMP'
            : 'INDETERMINATE';
const healthy = state === 'HEALTHY';

if (args.json) {
  console.log(JSON.stringify({ dryRun: false, projectName, projectPath, state, healthy, phases }, null, 2));
} else {
  console.log('=== uefn-mcp canary ===');
  console.log(`project    : ${projectName}`);
  console.log(`known-bad  : ${bad} — ${phases.knownBad.detail}`);
  console.log(`known-good : ${good} — ${phases.knownGood.detail}`);
  console.log(`\n${state}`);
  if (!healthy) {
    console.log(state === 'RUBBER_STAMP'
      ? 'QUARANTINE: this stack reports success without compiling. Do no real work until it re-passes.'
      : 'INDETERMINATE is NOT a pass. The compile path could not be proven to work.');
  }
}
process.exit(healthy ? 0 : 1);

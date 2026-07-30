#!/usr/bin/env node
/**
 * Standalone canary CLI — `npm run canary`.
 *
 * Deliberately NOT welded into doctor.ps1: vi-lead wants to pull the canary into
 * the islandcrew compile broker, so the logic lives in ../src/canary.js with its
 * collaborators injected, and this file is only the wiring.
 *
 * doctor.ps1 tells you a port is owned by the right PID.
 * The canary tells you the thing behind that port still does its job.
 * Only the canary is authoritative.
 *
 *   node scripts/canary.mjs --project <UEFN project root> [--dry-run] [--json]
 *
 * A REAL run writes a .verse module into the project and triggers two compiles.
 * --dry-run is the default precisely because that is a destructive-ish act against
 * a live UEFN tree; pass --run to actually do it.
 */
import { writeFileSync, unlinkSync, mkdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { runCanary } from '../src/canary.js';
import { resolveOwnEditorLog, readLogText, deriveProjectName } from '../src/log-identity.js';
import { withVerseWorkflow } from '../src/verse-workflow-client.js';
import { CONFIG } from '../src/config.js';

function parseArgs(argv) {
  const out = { dryRun: true, json: false, project: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project' || a === '-p') out.project = argv[++i];
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--run') out.dryRun = false;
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
  --run           Actually write the canary module and compile twice.
                  WITHOUT this the run is a DRY RUN and touches nothing.
  --json          Machine-readable output.

Exit codes: 0 = HONEST, 1 = RUBBER-STAMP or UNPROVEN (both mean "do not trust this stack").`);
  process.exit(0);
}

const projectPath = args.project || process.env.UEFN_PROJECT_PATH;
if (!projectPath) {
  console.error('canary: no project. Pass --project <UEFN project root> or set UEFN_PROJECT_PATH.');
  process.exit(1);
}

// Everything derives from the ONE root — no independently-settable second path.
// Two paths that must agree is a bug generator (vi-lead).
const verseDir = join(projectPath, 'Content', 'Verse');
const projectName = deriveProjectName(projectPath);

const writeModule = (rel, source) => {
  const full = join(verseDir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, source, 'utf-8');
};
const removeModule = (rel) => {
  const full = join(verseDir, rel);
  if (existsSync(full)) unlinkSync(full);
};
// The LOG is the sole source of truth. compileProject's reply is advisory and can
// carry the previous build's numbers, so we ignore what it returns and read the log.
const compile = async () => {
  try {
    await withVerseWorkflow(CONFIG.verseWorkflow, (client) =>
      client.compileProject({ timeoutMs: 180_000 })
    );
  } catch (e) {
    console.error(`canary: compile trigger errored (continuing — the log is the verdict): ${e.message}`);
  }
  // UEFN finishes its file scan and digest write AFTER the RPC returns. Reading the
  // verdict too early yields the PREVIOUS build's state (verse-cortex). Give it room.
  await new Promise((r) => setTimeout(r, 5000));
};
const readLog = () => readLogText(resolveOwnEditorLog({ projectPath, projectName }).path);

const result = await runCanary({
  projectPath,
  projectName,
  writeModule,
  removeModule,
  compile,
  readLog,
  dryRun: args.dryRun,
});

if (args.json) {
  console.log(JSON.stringify(result, null, 2));
} else if (result.dryRun) {
  console.log('=== uefn-mcp canary — DRY RUN (nothing written, nothing compiled) ===');
  console.log(`project : ${result.projectName || '<unknown>'}  (${result.projectPath})`);
  console.log(`verse   : ${verseDir}`);
  console.log('\nplan:');
  result.plan.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
  console.log('\nknown-bad source (its CORRECT answer is a compile FAILURE):');
  console.log(result.knownBadSource.replace(/^/gm, '    '));
  console.log('re-run with --run to execute.');
} else {
  console.log('=== uefn-mcp canary ===');
  console.log(`project     : ${result.projectName}`);
  console.log(`known-bad   : ${result.phases.knownBad.verdict} — ${result.phases.knownBad.detail}`);
  console.log(`known-good  : ${result.phases.knownGood.verdict} — ${result.phases.knownGood.detail}`);
  console.log(`\n${result.state}: ${result.summary}`);
}

process.exit(result.dryRun || result.healthy ? 0 : 1);

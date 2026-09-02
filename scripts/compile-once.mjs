#!/usr/bin/env node
/**
 * One-shot native compile for the client compile worker (VISL-85).
 * Speaks the Verse Workflow Server on this machine — no SSH, no hosted MCP.
 *
 *   node scripts/compile-once.mjs [--timeout 180]
 *
 * Prints one JSON object { ok, numErrors, numWarnings, message, buildState, logs }.
 */
import { VerseWorkflowClient } from '../src/verse-workflow-client.js';
import { CONFIG } from '../src/config.js';

const timeoutIdx = process.argv.indexOf('--timeout');
const timeoutSec = timeoutIdx >= 0 ? Number(process.argv[timeoutIdx + 1]) : 180;

const client = new VerseWorkflowClient(CONFIG.verseWorkflow);
try {
  await client.connect();
  const result = await client.compileProject({ timeoutMs: (timeoutSec || 180) * 1000 });
  const numErrors = result.numErrors || 0;
  process.stdout.write(JSON.stringify({
    ok: numErrors === 0,
    numErrors,
    numWarnings: result.numWarnings || 0,
    message: result.message,
    buildState: client.buildState,
    logs: client.logs,
  }));
  process.stdout.write('\n');
} catch (err) {
  process.stdout.write(JSON.stringify({ ok: false, error: err.message }));
  process.stdout.write('\n');
  process.exitCode = 1;
} finally {
  client.close();
}

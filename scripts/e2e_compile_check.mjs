#!/usr/bin/env node
// One-off live check of the compile_check client path (VISL-484).
// Usage: HOSTED_MCP_KEY=uefn_sk_... node scripts/e2e_compile_check.mjs <json-with-source-or-files>
// Not part of the test suite; talks to the real hosted MCP over Streamable HTTP.
import { readFileSync } from 'fs';
import { projectRootFrom, runCompileCheck } from '../src/compile-check.js';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const t0 = Date.now();
// Same root rule as the server tool: paths[] resolve against UEFN_PROJECT_PATH.
const out = await runCompileCheck(input, { projectRoot: projectRootFrom(process.env.UEFN_PROJECT_PATH) });
const brief = {
  ok: out.ok,
  passed: out.passed,
  numErrors: out.numErrors,
  errors: (out.errors || []).map((e) => `${e.code} ${e.file}:${e.line}:${e.col} ${String(e.message || '').slice(0, 60)}`),
  files: out.files,
  kind: out.kind,
  job_id: out.job_id,
  elapsed_ms: out.elapsed_ms,
  tier: out.tier,
  usage: out.usage,
  error: out.error,
  hint: out.hint,
  wall_ms: Date.now() - t0,
};
console.log(JSON.stringify(brief, null, 1));
process.exit(out.ok ? 0 : 1);

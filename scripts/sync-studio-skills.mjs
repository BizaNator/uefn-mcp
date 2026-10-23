#!/usr/bin/env node
// Pull this account's studio + project skills into the Claude Code / Codex skill folders.
//   npm run sync:studio-skills            (writes)
//   npm run sync:studio-skills -- --dry-run
//   UEFNMCP_STUDIO_SKILL_TARGETS=claude|codex|<path>[,...]|none
import { callHostedMcp } from '../src/hosted-mcp-client.js';
import { syncStudioSkills } from '../src/studio-skill-sync.js';

const args = process.argv.slice(2);
const orgIdx = args.indexOf('--org');
const result = await syncStudioSkills({
  callHosted: (tool, a) => callHostedMcp(tool, a, { timeoutMs: 30_000 }),
  dryRun: args.includes('--dry-run'),
  orgId: orgIdx >= 0 ? args[orgIdx + 1] : undefined,
});
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
if (!result.ok) process.exit(1);

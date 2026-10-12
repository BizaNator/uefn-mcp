import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildPerformanceAudit, performanceAuditCommand } from '../src/performance-audit.js';


test('performance audit command is shell-free and dry-run by default', () => {
  const source = 'C:\\evidence\\$(do-not-execute)';
  const output = 'C:\\report\\new';
  const command = performanceAuditCommand(
    { sourcePath: source, outputPath: output, historyPaths: ['C:\\old\\normalized_run.json'] },
    { UEFN_MCP_PYTHON: 'python' },
    'win32',
  );
  assert.equal(command.executable, 'python');
  assert.ok(command.args.includes(source));
  assert.ok(command.args.includes(output));
  assert.ok(command.args.includes('--history'));
  assert.ok(command.args.includes('--dry-run'));
});

test('performance audit command forwards cohort include patterns as argv', () => {
  const command = performanceAuditCommand(
    { sourcePath: 'C:\\evidence', outputPath: 'C:\\report', includePatterns: ['after_v2129_*', 'after_terminal_log.txt'] },
    { UEFN_MCP_PYTHON: 'python' },
    'win32',
  );
  assert.equal(command.args.filter((x) => x === '--include').length, 2);
  assert.ok(command.args.includes('after_v2129_*'));
});

test('performance audit builds normalized history, HTML, and no-network upload plan', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uefn-audit-tool-'));
  try {
    const source = join(root, 'evidence');
    const output = join(root, 'report');
    mkdirSync(source);
    writeFileSync(
      join(source, 'MemoryTestResults-TopResourcesBySize-2026.10.11.csv'),
      'Resource,Type,# Actor Refs,# Package Refs,Size\nAssets,Verse,3,35,95168\n',
    );
    writeFileSync(
      join(source, 'UnrealEditorFortnite.log'),
      'Calling UpdateContent ModuleVersion(2129)\nMemoryTestResults: Highest Memory Usage: 222,222 / 100,000\n',
    );
    const result = await buildPerformanceAudit(
      {
        sourcePath: source,
        outputPath: output,
        runId: 'v2129',
        project: 'fixture',
        dryRun: false,
        timeoutMs: 60_000,
      },
      { env: { ...process.env, UEFN_MCP_PYTHON: process.env.UEFN_MCP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3') }, platform: process.platform },
    );
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.network_performed, false);
    const normalized = JSON.parse(readFileSync(join(output, 'normalized_run.json'), 'utf8'));
    assert.equal(normalized.schema, 'uefn.performance-audit.run.v1');
    assert.equal(normalized.measurements.publish_memory.highest_units, 222222);
    const plan = JSON.parse(readFileSync(join(output, 'upload-plan.json'), 'utf8'));
    assert.equal(plan.network_performed, false);
    assert.equal(plan.authentication, 'required_by_future_hosted_adapter');
    assert.match(readFileSync(join(output, 'report.html'), 'utf8'), /Raw evidence and hashes/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

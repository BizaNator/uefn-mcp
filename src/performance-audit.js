// UEFN-462 — local performance evidence normalizer/report boundary.
//
// This wrapper only invokes the checked Python stdlib script. It does not
// control UEFN, mutate island content, upload evidence, or use credentials.
// The generated upload-plan.json is the future hosted adapter seam.

import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PERFORMANCE_AUDIT_SCRIPT = join(
  ROOT,
  'skills',
  'uefn-performance-audit',
  'scripts',
  'build_performance_history.py',
);

export function performanceAuditCommand(options = {}, env = process.env, platform = process.platform) {
  const sourcePath = String(options.sourcePath || '').trim();
  const outputPath = String(options.outputPath || '').trim();
  if (!sourcePath) throw new Error('sourcePath is required');
  if (!outputPath) throw new Error('outputPath is required');
  if (!existsSync(PERFORMANCE_AUDIT_SCRIPT)) {
    throw new Error(`performance audit script is missing: ${PERFORMANCE_AUDIT_SCRIPT}`);
  }

  const configured = String(env.UEFN_MCP_PYTHON || '').trim();
  const executable = configured || (platform === 'win32' ? 'py' : 'python3');
  const prefix = configured || platform !== 'win32' ? [] : ['-3'];
  const args = [
    ...prefix,
    PERFORMANCE_AUDIT_SCRIPT,
    'build',
    '--source',
    sourcePath,
    '--output',
    outputPath,
  ];
  for (const [key, flag] of [
    ['runId', '--run-id'],
    ['project', '--project'],
    ['moduleVersion', '--module-version'],
    ['sourceRevision', '--source-revision'],
    ['engineBuild', '--engine-build'],
    ['platform', '--platform'],
    ['scenario', '--scenario'],
    ['capturedUtc', '--captured-utc'],
  ]) {
    if (options[key] != null && String(options[key]).trim()) {
      args.push(flag, String(options[key]).trim());
    }
  }
  for (const path of options.historyPaths || []) {
    if (String(path || '').trim()) args.push('--history', String(path).trim());
  }
  for (const pattern of options.includePatterns || []) {
    if (String(pattern || '').trim()) args.push('--include', String(pattern).trim());
  }
  for (const pattern of options.excludePatterns || []) {
    if (String(pattern || '').trim()) args.push('--exclude', String(pattern).trim());
  }
  if (options.dryRun !== false) args.push('--dry-run');
  return { executable, args };
}

export async function buildPerformanceAudit(options = {}, deps = {}) {
  const command = performanceAuditCommand(options, deps.env || process.env, deps.platform || process.platform);
  const spawnFn = deps.spawn || spawn;
  const timeoutMs = Number(options.timeoutMs || 120_000);
  return await new Promise((resolve) => {
    const child = spawnFn(command.executable, command.args, {
      cwd: ROOT,
      windowsHide: true,
      shell: false,
      env: deps.env || process.env,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      resolve({ ok: false, error: `performance audit timed out after ${timeoutMs} ms`, command: { executable: command.executable, args: command.args } });
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, error: error.message, stderr, command: { executable: command.executable, args: command.args } });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      let payload = null;
      try {
        payload = JSON.parse(stdout.trim());
      } catch {
        // Preserve exact diagnostics without treating arbitrary stdout as JSON.
      }
      if (code !== 0 || !payload?.ok) {
        resolve({ ok: false, exitCode: code, error: payload?.error || stderr.trim() || stdout.trim() || 'performance audit failed', stderr: stderr.trim(), command: { executable: command.executable, args: command.args } });
        return;
      }
      resolve({ ...payload, command: { executable: command.executable, args: command.args }, stderr: stderr.trim() || undefined });
    });
  });
}

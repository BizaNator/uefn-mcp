// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// Bounded evidence collection only. No build, sync, login, editor control or writes.
import * as nativeFs from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, relative, extname, isAbsolute, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { boundPreflightPath } from './editor-instance-binding.js';
import { scanExperimentalRelease } from './experimental-release-warnings.js';
import { lowFreeRamPreflight } from './low-free-ram.js';

const execute = promisify(execFile);
const extensions = new Set(['.verse', '.uasset', '.umap', '.uefnproject', '.uplugin']);
const secret = /(?:^|[\/._-])(env|secret|secrets|token|tokens|credential|credentials|password|privatekey)(?:[\/._-]|$)/i;
const defaultCommand = (exe, args, options) => execute(exe, args, { ...options, windowsHide: true, shell: false });

function scopedFile(root, path) {
  if (typeof path !== 'string' || !path || path.length > 1024 || isAbsolute(path)
      || /[\0\r\n*?\[\]#@%]/.test(path) || secret.test(path)
      || path.split(/[\\/]/).some(p => p === '..' || p.startsWith('.'))
      || !extensions.has(extname(path).toLowerCase())) throw new Error('File path is outside the supported project scope or may contain secrets');
  const absolute = resolve(root, path);
  const local = relative(root, absolute);
  if (local.startsWith(`..${sep}`) || isAbsolute(local)) throw new Error('File path escapes project scope');
  return { path: local.split(sep).join('/'), absolute };
}

async function inspectFile(file, root, fs) {
  try {
    const stat = await fs.lstat(file.absolute);
    if (stat.isSymbolicLink() || !stat.isFile()) return { path: file.path, state: 'refused', reason: 'not_regular_file' };
    const real = await fs.realpath(file.absolute);
    if (real !== file.absolute || relative(root, real).startsWith(`..${sep}`)) return { path: file.path, state: 'refused', reason: 'symlink_or_escape' };
    if (stat.size > 64 * 1024 * 1024) return { path: file.path, state: 'unavailable', reason: 'file_over_64MiB' };
    const handle = await fs.open(file.absolute, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const before = await handle.stat();
      if (before.ino !== stat.ino || before.size !== stat.size) return { path: file.path, state: 'unavailable', reason: 'changed_during_read' };
      const bytes = await handle.readFile();
      const after = await handle.stat();
      if (after.mtimeMs !== before.mtimeMs || after.size !== before.size) return { path: file.path, state: 'unavailable', reason: 'changed_during_read' };
      return { path: file.path, state: 'present', bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    } finally { await handle.close(); }
  } catch (error) {
    return { path: file.path, state: error.code === 'ENOENT' ? 'missing' : 'unavailable', ...(error.code === 'ENOENT' ? {} : { reason: 'file_read_failed' }) };
  }
}

function parseP4(text, files, expected) {
  const records = [];
  let row;
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^\.\.\. (clientFile|headRev|haveRev|headAction|action) (.*)$/.exec(line);
    if (!match) continue;
    if (match[1] === 'clientFile') { row = { clientFile: match[2] }; records.push(row); }
    else if (row) row[match[1]] = match[2];
  }
  return files.map(file => {
    const record = records.find(r => resolve(r.clientFile) === file.absolute);
    if (!record) return { path: file.path, state: 'unavailable' };
    const headRev = Number(record.headRev) || null;
    const haveRev = Number(record.haveRev) || null;
    return { path: file.path, state: 'observed', headRev, haveRev, headAction: record.headAction || null,
      action: record.action || null, atHead: headRev !== null && haveRev === headRev,
      deletedAtHead: /^(?:move\/)?delete$/.test(record.headAction || ''),
      expectedMatch: Object.hasOwn(expected, file.path) ? headRev === Number(expected[file.path]) : null };
  });
}

/** Inline buildEvidence is caller-supplied, not a live build verdict. */
export async function projectPreflight(
  { projectPath, files = [], expectedRevisions = {}, references = [], buildEvidence = [] } = {},
  { fs = nativeFs, runCommand = defaultCommand, nativeReferenceProbe, editorBinding, now = () => new Date().toISOString(), readFreeRam } = {},
) {
  if (editorBinding) projectPath = boundPreflightPath(projectPath, editorBinding);
  if (typeof projectPath !== 'string' || !projectPath || /[\0\r\n]/.test(projectPath)) throw new Error('projectPath is required');
  if (!Array.isArray(files) || files.length > 128 || !Array.isArray(references) || references.length > 256
      || !Array.isArray(buildEvidence) || buildEvidence.length > 32) throw new Error('Preflight scope exceeds limits');
  const requestedRoot = resolve(projectPath);
  const scoped = [...new Set(files)].map(path => scopedFile(requestedRoot, path));
  const dependencies = references.map(ref => ({ from: scopedFile(requestedRoot, ref.from), to: scopedFile(requestedRoot, ref.to) }));
  const queried = [...new Map([...scoped, ...dependencies.map(ref => ref.to)].map(file => [file.path, file])).values()];
  const root = await fs.realpath(requestedRoot);
  if (root !== requestedRoot) throw new Error('Project path must be canonical, not a symlink');
  const checkedAt = now();
  const fileResults = [];
  for (const file of scoped) {
    const result = await inspectFile(file, root, fs);
    const expected = expectedRevisions.files?.[file.path];
    fileResults.push({ ...result, expectedMatch: expected ? result.sha256 === expected : null });
  }
  const options = { cwd: root, timeout: 10_000, maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', P4ENVIRO: '' } };
  let git = { state: 'unavailable', reason: 'git_probe_failed' };
  try {
    const head = String((await runCommand('git', ['-c', 'core.fsmonitor=false', 'rev-parse', '--verify', 'HEAD'], options)).stdout).trim();
    // Only report explicitly scoped paths. Do not dump names of unrelated secret files.
    const status = scoped.length ? String((await runCommand('git', ['-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '-z', '--untracked-files=no', '--no-renames', '--', ...scoped.map(f => f.path)], options)).stdout) : '';
    const changes = status.split('\0').filter(Boolean).map(line => ({ status: line.slice(0, 2), path: line.slice(3) }))
      .filter(row => scoped.some(f => f.path === row.path));
    git = { state: 'observed', head, scope: 'explicit_files_only', changes,
      expectedMatch: expectedRevisions.gitHead ? head === expectedRevisions.gitHead : null };
  } catch { /* unavailable is not a clean tree */ }
  let p4 = { state: 'unavailable', reason: queried.length ? 'p4_probe_failed' : 'no_files_selected', files: [] };
  if (queried.length) {
    try {
      const output = await runCommand('p4', ['-ztag', 'fstat', '-T', 'clientFile,headRev,haveRev,headAction,action', ...queried.map(f => f.absolute)], options);
      p4 = { state: 'observed', files: parseP4(output.stdout, queried, expectedRevisions.p4 || {}) };
    } catch (error) {
      // fstat can return a nonzero exit with successful rows and an unmatched file.
      if (typeof error.code === 'number' && error.stdout) {
        p4 = { state: 'partial', files: parseP4(error.stdout, queried, expectedRevisions.p4 || {}), reason: 'some_fstat_paths_failed' };
      }
      // No credential discovery, login or retry. Never return command stderr.
    }
  }
  const referenceResults = [];
  for (const ref of dependencies) {
    const found = fileResults.find(f => f.path === ref.to.path) || await inspectFile(ref.to, root, fs);
    referenceResults.push({ from: ref.from.path, to: ref.to.path, state: found.state,
      deletedAtHead: p4.files.find(f => f.path === ref.to.path)?.deletedAtHead ?? null, basis: 'caller_supplied_reference' });
  }
  let nativeReferences = { state: 'unavailable', reason: 'no_native_reference_probe', scope: 'native_asset_dependencies' };
  if (nativeReferenceProbe) {
    try { nativeReferences = await nativeReferenceProbe({ projectPath: root, files: scoped.map(f => f.path) }); }
    catch { nativeReferences = { state: 'unavailable', reason: 'native_reference_probe_failed' }; }
  }
  const evidence = buildEvidence.map(receipt => {
    const projectMatch = typeof receipt.projectPath === 'string' && resolve(receipt.projectPath) === root;
    const revisionMatch = !!receipt.sourceRevision && git.state === 'observed' && receipt.sourceRevision === git.head;
    const suppliedHashes = receipt.sourceHashes && typeof receipt.sourceHashes === 'object' ? receipt.sourceHashes : {};
    const allHashes = fileResults.length > 0 && fileResults.every(f => f.sha256 && suppliedHashes[f.path] === f.sha256);
    const knownMismatch = (receipt.projectPath && !projectMatch) || (receipt.sourceRevision && git.state === 'observed' && !revisionMatch)
      || fileResults.some(f => suppliedHashes[f.path] && suppliedHashes[f.path] !== f.sha256);
    return { kind: String(receipt.kind || 'unknown').slice(0, 80), status: ['passed', 'failed', 'unknown'].includes(receipt.status) ? receipt.status : 'unknown',
      capturedAt: receipt.capturedAt || null, source: 'caller_supplied', projectMatch,
      binding: knownMismatch ? 'stale' : projectMatch && allHashes ? 'matches_selected_files' : revisionMatch ? 'revision_only' : 'unbound',
      liveVerified: false };
  });
  const mismatches = fileResults.some(f => f.expectedMatch === false || ['missing', 'refused'].includes(f.state))
    || git.expectedMatch === false || p4.files.some(f => f.expectedMatch === false || f.deletedAtHead)
    || referenceResults.some(r => r.state === 'missing' || r.deletedAtHead);
  let experimental = { ok: true, blocks: false, warnings: [], filesScanned: 0, truncated: false };
  try {
    experimental = await scanExperimentalRelease(root);
  } catch {
    experimental = { ok: true, blocks: false, warnings: [], filesScanned: 0, truncated: false, skipped: 'scan_failed' };
  }
  let ramWarnings = [];
  try {
    ramWarnings = lowFreeRamPreflight(readFreeRam ? { readFree: readFreeRam } : {}).warnings;
  } catch {
    ramWarnings = [];
  }
  return { schemaVersion: 'uefn.project-preflight.v1', ok: !mismatches, checkedAt, projectPath: root,
    warnings: [...experimental.warnings, ...ramWarnings], experimentalRelease: { blocks: false, filesScanned: experimental.filesScanned, truncated: experimental.truncated, ...(experimental.skipped ? { skipped: experimental.skipped } : {}) },
    scope: 'explicit_files_and_supplied_references', files: fileResults, git, p4, references: referenceResults,
    nativeReferences, buildEvidence: evidence, nativeBuild: 'not_run', runtimeAcceptance: 'not_witnessed',
    note: 'ok means no observed mismatch in the requested scope. Unavailable checks and caller-supplied build receipts do not establish native build, validation or runtime acceptance. warnings do not change ok.' };
}

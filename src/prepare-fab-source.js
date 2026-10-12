// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// CLIENT Fab UEFN Source prep — scan + scrub + zip. Epic has no in-editor
// export; listings are a hand-rolled unprotected .zip of one complete island.
// Docs: https://dev.epicgames.com/documentation/fab/en-us/upload-unreal-editor-for-fortnite-source-to-fab
//
// VicMCP owns this client path. ViC owns hosted skills/validators
// (verify_verse_calls, uefn_version). The zip hard-gate is ON by
// default (FAB_ZIP_HARD_GATE.wired). Opt out for emergencies with
// UEFN_FAB_ZIP_HARD_GATE=0 / false / off / no.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { basename, dirname, extname, join, resolve, sep } from 'path';
import { deflateRawSync } from 'zlib';
import { callHostedMcp } from './hosted-mcp-client.js';
import { resolveProjectFile } from './launch-editor.js';

export const FAB_SOURCE_DOCS =
  'https://dev.epicgames.com/documentation/fab/en-us/upload-unreal-editor-for-fortnite-source-to-fab';

export const FAB_SOURCE_FORUM =
  'https://forums.unrealengine.com/t/uefn-source-assets-are-coming-to-fab-upload-yours-today/2833019';

export const FAB_MAX_ASSET_PATH = 140;

export const FAB_MODES = Object.freeze(['scan', 'scrub', 'zip']);

/** Directory names Epic says to drop from the archive (buyer does not need them). */
export const FAB_EXCLUDE_DIRS = Object.freeze(['saved', 'intermediate']);

/**
 * Extra junk never shipped in a Fab Source zip. Not Epic blockers; skipped
 * so .git / editor MCP json / Python cache do not land in the archive.
 */
export const FAB_JUNK_DIRS = Object.freeze([
  '.git',
  '.cursor',
  '.vs',
  '.idea',
  '__pycache__',
  'node_modules',
  'binaries',
  'deriveddatacache',
]);

export const FAB_JUNK_FILES = Object.freeze([
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  '.mcp.json',
]);

/** Epic examples: do not ship vague names such as Assets or NewFolder. */
export const FAB_VAGUE_NAMES = Object.freeze([
  'assets',
  'newfolder',
  'new_folder',
  'untitled',
  'newasset',
  'new_asset',
  'misc',
  'temp',
  'tmp',
  'folder',
]);

/** Runtime opt-out for the hosted zip hard-gate. Default ON (unset). */
export const FAB_ZIP_HARD_GATE_ENV = 'UEFN_FAB_ZIP_HARD_GATE';

/**
 * Hosted hard-gate that ViC owns. Default ON now that hosted
 * `verify_verse_calls` is live (VISL-473 / uefnmcp-worker). Zip mode
 * calls it unless `UEFN_FAB_ZIP_HARD_GATE` is an explicit opt-out
 * (`0` / `false` / `off` / `no`).
 *
 * Hosted contract (VISL-473; unit tests mock this):
 *   verify_verse_calls({
 *     uefn_version,                 // REQUIRED — unknown versions are a hard error
 *     files: [{ path, source }],    // project Verse sources
 *     mode: 'verify',
 *   }) -> { digest_version, results: [{ status, action, ... }] }
 */
export const FAB_ZIP_HARD_GATE = Object.freeze({
  wired: true,
  tool: 'verify_verse_calls',
  stamp: 'uefn_version',
  env: FAB_ZIP_HARD_GATE_ENV,
  owner: 'ViC (hosted skills/validators)',
  clientOwner: 'VicMCP (scan / scrub / zip)',
  contract: 'VISL-473 / VerseIsland#1070',
});

const GATE_TRUE = new Set(['1', 'true', 'on', 'yes']);
const GATE_FALSE = new Set(['0', 'false', 'off', 'no']);
const BLOCKING_VERIFY_STATUS = new Set(['unknown', 'misuse']);
const BLOCKING_VERIFY_ACTION = new Set(['suggest', 'retry', 'escalate']);

const SEGMENT_RE = /^[A-Za-z0-9_]+$/;

function trim(value) {
  return value == null ? '' : String(value).trim();
}

export function asPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

function finding({ code, severity, path, message, blocks_zip = false }) {
  return { code, severity, path, message, blocks_zip };
}

export function isFabExcludeDir(name) {
  return FAB_EXCLUDE_DIRS.includes(String(name || '').toLowerCase());
}

export function isFabJunkDir(name) {
  return FAB_JUNK_DIRS.includes(String(name || '').toLowerCase());
}

export function isPythonFile(name) {
  return String(name || '').toLowerCase().endsWith('.py');
}

export function isVagueFabName(name) {
  const raw = String(name || '').trim();
  if (!raw) return false;
  const noExt = raw.includes('.') ? raw.slice(0, raw.indexOf('.')) : raw;
  const key = noExt.toLowerCase().replace(/[\s-]+/g, '_');
  return FAB_VAGUE_NAMES.includes(key) || FAB_VAGUE_NAMES.includes(raw.toLowerCase());
}

/** Folder segment: A-Z a-z 0-9 _. File: same, plus dot-separated extension parts. */
export function isValidFabPathSegment(segment, { isFile = false } = {}) {
  const name = String(segment || '');
  if (!name || name === '.' || name === '..') return false;
  if (isFile) {
    const parts = name.split('.');
    if (!parts.length || parts.some((p) => !SEGMENT_RE.test(p))) return false;
    return true;
  }
  return SEGMENT_RE.test(name);
}

/**
 * Rel path as it will appear in the zip, including the top-level project folder.
 * Epic's 140-char rule counts that folder name.
 */
export function fabArchivePath(projectName, relPosix) {
  const rel = asPosix(relPosix).replace(/^\/+/, '');
  const top = String(projectName || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!rel) return top;
  return top ? `${top}/${rel}` : rel;
}

export function shouldExcludeFromZip(relPosix, { fileName } = {}) {
  const rel = asPosix(relPosix).replace(/^\/+/, '');
  const parts = rel.split('/').filter(Boolean);
  const name = fileName != null ? String(fileName) : parts[parts.length - 1] || '';
  if (isPythonFile(name)) return { exclude: true, reason: 'python_file' };
  if (FAB_JUNK_FILES.includes(name.toLowerCase())) return { exclude: true, reason: 'junk_file' };
  for (const part of parts) {
    if (isFabExcludeDir(part)) {
      return {
        exclude: true,
        reason: part.toLowerCase() === 'saved' ? 'saved_folder' : 'intermediate_folder',
      };
    }
    if (isFabJunkDir(part)) return { exclude: true, reason: 'junk_dir' };
  }
  return { exclude: false, reason: '' };
}

/**
 * Parse UEFN_FAB_ZIP_HARD_GATE. Explicit on/off only; unset / empty /
 * unrecognized returns null so the compile-time default (`wired`) wins.
 */
export function parseFabZipHardGateFlag(value) {
  if (value == null || String(value).trim() === '') return null;
  const v = String(value).trim().toLowerCase();
  if (GATE_FALSE.has(v)) return false;
  if (GATE_TRUE.has(v)) return true;
  return null;
}

/**
 * Enabled by default (`FAB_ZIP_HARD_GATE.wired`). Explicit env
 * `0` / `false` / `off` / `no` opts out. `1` / `true` / `on` / `yes`
 * force on. `opts.hardGate` / `opts.wired` are test overrides.
 */
export function isFabZipHardGateEnabled({ env = process.env, opts = {}, wired } = {}) {
  if (opts.hardGate === true || opts.wired === true) return true;
  if (opts.hardGate === false || opts.wired === false) return false;
  const flag = parseFabZipHardGateFlag(env[FAB_ZIP_HARD_GATE_ENV]);
  if (flag === true) return true;
  if (flag === false) return false;
  if (wired === true) return true;
  if (wired === false) return false;
  return FAB_ZIP_HARD_GATE.wired === true;
}

export function resolveFabUefnVersion(opts = {}) {
  const env = opts.env || process.env;
  return (
    trim(opts.uefnVersion)
    || trim(opts.uefn_version)
    || trim(env.UEFN_VERSION)
    || trim(env.UEFN_FAB_UEFN_VERSION)
  );
}

export function collectFabVerseFiles(scan, io = {}) {
  const readFile = io.readFileSync || readFileSync;
  const files = [];
  for (const file of scan?.files || []) {
    const name = file.name || basename(file.rel || file.full || '');
    if (!String(name).toLowerCase().endsWith('.verse')) continue;
    let source = '';
    try {
      const raw = readFile(file.full, 'utf8');
      source = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw ?? '');
    } catch {
      continue;
    }
    files.push({ path: asPosix(file.rel || name), source });
  }
  return files;
}

function parseJsonMaybe(text) {
  const raw = trim(text);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function looksLikeVerifyPayload(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  // Do not treat callHostedMcp { ok, result } envelopes as the verdict.
  return (
    value.digest_version != null
    || value.digestVersion != null
    || Array.isArray(value.results)
    || (value.error != null && value.result == null && !Array.isArray(value.content))
  );
}

/** Unwrap callHostedMcp / MCP text envelopes into the VISL-473 payload. */
export function unwrapVerifyVerseCallsPayload(remote) {
  if (!remote || typeof remote !== 'object') return null;
  if (looksLikeVerifyPayload(remote) && !remote.result && !remote.content) return remote;
  const fromResult = unwrapVerifyVerseCallsPayloadFromResult(remote.result);
  if (fromResult) return fromResult;
  const fromSelf = unwrapVerifyVerseCallsPayloadFromResult(remote);
  if (fromSelf) return fromSelf;
  return looksLikeVerifyPayload(remote) ? remote : null;
}

function unwrapVerifyVerseCallsPayloadFromResult(result) {
  if (result == null) return null;
  if (typeof result === 'string') {
    const parsed = parseJsonMaybe(result);
    return parsed ? unwrapVerifyVerseCallsPayload(parsed) : null;
  }
  if (typeof result !== 'object' || Array.isArray(result)) return null;
  if (looksLikeVerifyPayload(result) && !Array.isArray(result.content)) return result;
  const parts = Array.isArray(result.content) ? result.content : [];
  for (const part of parts) {
    const text = typeof part === 'string' ? part : part?.text;
    if (typeof text !== 'string') continue;
    const parsed = parseJsonMaybe(text);
    if (!parsed) continue;
    const inner = unwrapVerifyVerseCallsPayload(parsed);
    if (inner) return inner;
  }
  return looksLikeVerifyPayload(result) ? result : null;
}

export function verifierRejects(payload, remote) {
  if (!remote || remote.ok === false) {
    return {
      reject: true,
      reason: remote?.error || 'hosted verify_verse_calls failed',
    };
  }
  if (!payload) {
    return { reject: true, reason: 'hosted verify_verse_calls returned no payload' };
  }
  const err = payload.error || payload.message;
  if (payload.ok === false || err) {
    return { reject: true, reason: String(err || 'hosted verify_verse_calls rejected this project') };
  }
  const results = Array.isArray(payload.results) ? payload.results : [];
  const blocked = results.filter((row) => {
    const status = String(row?.status || '').toLowerCase();
    const action = String(row?.action || '').toLowerCase();
    return BLOCKING_VERIFY_STATUS.has(status) || BLOCKING_VERIFY_ACTION.has(action);
  });
  if (blocked.length) {
    return {
      reject: true,
      reason:
        `hosted verify_verse_calls refused ${blocked.length} call site(s) ` +
        '(unknown / misuse / suggest / retry / escalate). Zip was not written.',
    };
  }
  return { reject: false };
}

function hardGateBase(enabled) {
  return {
    tool: FAB_ZIP_HARD_GATE.tool,
    stamp: FAB_ZIP_HARD_GATE.stamp,
    owner: FAB_ZIP_HARD_GATE.owner,
    wired: enabled,
    enabled,
  };
}

/**
 * Hosted verify_verse_calls gate (VISL-473). ON by default. Opt out with
 * UEFN_FAB_ZIP_HARD_GATE=0 / false / off / no. When enabled, fail-closed:
 * no zip on reject, missing uefn_version, unknown version, or hosted error.
 */
export async function runFabZipHardGate(ctx = {}) {
  const opts = ctx.opts || {};
  const env = opts.env || ctx.env || process.env;
  const enabled = isFabZipHardGateEnabled({ env, opts, wired: ctx.wired });
  const base = hardGateBase(enabled);

  if (!enabled) {
    return {
      ok: true,
      skipped: true,
      blocked: false,
      ...base,
      reason:
        'hosted verify_verse_calls / uefn_version hard-gate is off ' +
        '(UEFN_FAB_ZIP_HARD_GATE=0 / false / off / no). ' +
        'Zip proceeds on client scan+scrub only.',
    };
  }

  if (ctx.scan && ctx.scan.ok === false) {
    return {
      ok: true,
      skipped: true,
      blocked: false,
      ...base,
      reason: 'scan failed; hosted verify_verse_calls was not called.',
    };
  }

  const uefnVersion = resolveFabUefnVersion({ ...opts, env });
  if (!uefnVersion) {
    return {
      ok: false,
      skipped: false,
      blocked: true,
      ...base,
      reason:
        'hosted verify_verse_calls hard-gate is enabled but uefn_version is missing (required). ' +
        'Pass uefnVersion or set UEFN_VERSION. Unknown versions are refused; zip was not written.',
    };
  }

  const scan = ctx.scan || {};
  const files = Array.isArray(opts.files) && opts.files.length
    ? opts.files
    : collectFabVerseFiles(scan, opts.io || ctx.io || {});
  const args = {
    uefn_version: uefnVersion,
    files,
    mode: trim(opts.verifyMode) || 'verify',
  };

  const call = ctx.callHostedMcp || opts.callHostedMcp || callHostedMcp;
  let remote;
  try {
    remote = await call(FAB_ZIP_HARD_GATE.tool, args, opts.hosted || ctx.hosted || {});
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      blocked: true,
      ...base,
      uefn_version: uefnVersion,
      files: files.length,
      reason: `hosted verify_verse_calls threw: ${err.message || err}. Zip was not written.`,
    };
  }

  const payload = unwrapVerifyVerseCallsPayload(remote);
  const verdict = verifierRejects(payload, remote);
  const digestVersion = payload?.digest_version || payload?.digestVersion || null;
  if (verdict.reject) {
    return {
      ok: false,
      skipped: false,
      blocked: true,
      ...base,
      uefn_version: uefnVersion,
      digest_version: digestVersion,
      files: files.length,
      remote,
      payload,
      reason: verdict.reason || 'hosted verify_verse_calls refused this zip',
    };
  }

  return {
    ok: true,
    skipped: false,
    blocked: false,
    ...base,
    uefn_version: uefnVersion,
    digest_version: digestVersion,
    files: files.length,
    remote,
    payload,
    reason: digestVersion
      ? `hosted verify_verse_calls passed (digest_version=${digestVersion}).`
      : 'hosted verify_verse_calls passed.',
  };
}

export function resolveFabProject(opts = {}) {
  const env = opts.env || process.env;
  const raw = trim(opts.projectPath) || trim(env.UEFN_PROJECT_PATH);
  if (!raw) {
    return {
      ok: false,
      error: 'projectPath is required (or set UEFN_PROJECT_PATH)',
    };
  }
  try {
    const projectFile = resolveProjectFile(raw, opts.io);
    const projectDir = dirname(projectFile);
    return {
      ok: true,
      projectFile,
      projectDir,
      projectName: basename(projectFile, extname(projectFile)),
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function listDir(dir, io) {
  const readdir = io.readdirSync || readdirSync;
  try {
    return readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function findPluginFile(projectDir, io) {
  const exists = io.existsSync || existsSync;
  const rootHits = listDir(projectDir, io)
    .filter((e) => e.isFile() && String(e.name).toLowerCase().endsWith('.uplugin'))
    .map((e) => join(projectDir, e.name));
  if (rootHits.length) return rootHits[0];

  const stack = [projectDir];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of listDir(dir, io)) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (isFabExcludeDir(entry.name) || isFabJunkDir(entry.name)) continue;
        stack.push(full);
        continue;
      }
      if (entry.isFile() && String(entry.name).toLowerCase().endsWith('.uplugin')) {
        return full;
      }
    }
  }
  return exists(join(projectDir, `${basename(projectDir)}.uplugin`))
    ? join(projectDir, `${basename(projectDir)}.uplugin`)
    : '';
}

function walkProjectFiles(projectDir, io, visit) {
  const stat = io.statSync || statSync;
  const stack = [{ dir: projectDir, rel: '' }];
  while (stack.length) {
    const { dir, rel } = stack.pop();
    for (const entry of listDir(dir, io)) {
      const full = join(dir, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (!isDir && !isFile) {
        try {
          const st = stat(full);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue;
        }
      }
      const stop = visit({
        name: entry.name,
        full,
        rel: childRel,
        isDirectory: isDir,
        isFile,
      });
      if (stop === 'skip') continue;
      if (isDir) stack.push({ dir: full, rel: childRel });
    }
  }
}

export function scanFabSource(opts = {}) {
  const io = opts.io || {};
  const exists = io.existsSync || existsSync;
  const resolved = resolveFabProject(opts);
  if (!resolved.ok) {
    return {
      ok: false,
      mode: 'scan',
      error: resolved.error,
      findings: [
        finding({
          code: 'missing_project',
          severity: 'error',
          path: trim(opts.projectPath),
          message: resolved.error,
          blocks_zip: true,
        }),
      ],
      docs: FAB_SOURCE_DOCS,
    };
  }

  const { projectDir, projectFile, projectName } = resolved;
  const findings = [];
  const seenExclude = new Set();
  const files = [];
  const dirs = [];

  if (!isValidFabPathSegment(projectName, { isFile: false })) {
    findings.push(
      finding({
        code: 'invalid_path_segment',
        severity: 'error',
        path: projectName,
        message: `Top-level folder/project name "${projectName}" must be English alphanumeric + underscore only.`,
        blocks_zip: true,
      }),
    );
  }
  if (isVagueFabName(projectName)) {
    findings.push(
      finding({
        code: 'vague_name',
        severity: 'warn',
        path: projectName,
        message: `Vague project name "${projectName}". Epic: do not ship names such as Assets or NewFolder.`,
      }),
    );
  }

  const contentDir = join(projectDir, 'Content');
  if (!exists(contentDir)) {
    findings.push(
      finding({
        code: 'missing_content',
        severity: 'error',
        path: 'Content',
        message: 'Archive must include the complete project Content folder.',
        blocks_zip: true,
      }),
    );
  }

  const pluginFile = findPluginFile(projectDir, io);
  if (!pluginFile) {
    findings.push(
      finding({
        code: 'missing_plugin',
        severity: 'error',
        path: '',
        message: 'Archive must include the project plugin file (*.uplugin).',
        blocks_zip: true,
      }),
    );
  }

  walkProjectFiles(projectDir, io, ({ name, full, rel, isDirectory, isFile }) => {
    const posixRel = asPosix(rel);
    const archivePath = fabArchivePath(projectName, posixRel);

    if (isDirectory) {
      if (isFabExcludeDir(name)) {
        const key = name.toLowerCase();
        if (!seenExclude.has(`${key}:${posixRel}`)) {
          seenExclude.add(`${key}:${posixRel}`);
          findings.push(
            finding({
              code: key === 'saved' ? 'saved_folder' : 'intermediate_folder',
              severity: 'info',
              path: posixRel,
              message: `${name}/ is a local build folder. Exclude it from the Fab zip (do not ship).`,
            }),
          );
        }
        return 'skip';
      }
      if (isFabJunkDir(name)) return 'skip';
      dirs.push({ rel: posixRel, full, archivePath });
      if (!isValidFabPathSegment(name, { isFile: false })) {
        findings.push(
          finding({
            code: 'invalid_path_segment',
            severity: 'error',
            path: posixRel,
            message: `Folder name "${name}" is not English alphanumeric + underscore.`,
            blocks_zip: true,
          }),
        );
      }
      if (isVagueFabName(name)) {
        findings.push(
          finding({
            code: 'vague_name',
            severity: 'warn',
            path: posixRel,
            message: `Vague folder name "${name}". Epic: do not ship names such as Assets or NewFolder.`,
          }),
        );
      }
      return undefined;
    }

    if (!isFile) return undefined;

    if (isPythonFile(name)) {
      findings.push(
        finding({
          code: 'python_file',
          severity: 'error',
          path: posixRel,
          message:
            'Python scripts must not ship in a UEFN Source archive. Zip excludes *.py; mode=scrub deletes them from the island.',
          blocks_zip: false,
        }),
      );
      return undefined;
    }

    const skip = shouldExcludeFromZip(posixRel, { fileName: name });
    if (skip.exclude) return undefined;

    files.push({ rel: posixRel, full, archivePath, name });

    if (!isValidFabPathSegment(name, { isFile: true })) {
      findings.push(
        finding({
          code: 'invalid_path_segment',
          severity: 'error',
          path: posixRel,
          message: `File name "${name}" is not English alphanumeric + underscore (dot extensions allowed).`,
          blocks_zip: true,
        }),
      );
    }
    if (isVagueFabName(name)) {
      findings.push(
        finding({
          code: 'vague_name',
          severity: 'warn',
          path: posixRel,
          message: `Vague file name "${name}". Epic: do not ship names such as Assets or NewFolder.`,
        }),
      );
    }
    if (archivePath.length > FAB_MAX_ASSET_PATH) {
      findings.push(
        finding({
          code: 'path_too_long',
          severity: 'error',
          path: posixRel,
          message: `Asset path is ${archivePath.length} characters (max ${FAB_MAX_ASSET_PATH}), including top-level folder "${projectName}".`,
          blocks_zip: true,
        }),
      );
    }
    return undefined;
  });

  const errors = findings.filter((f) => f.severity === 'error');
  const warnings = findings.filter((f) => f.severity === 'warn');
  const blockers = findings.filter((f) => f.blocks_zip);

  return {
    ok: true,
    mode: 'scan',
    project_path: projectDir,
    project_file: projectFile,
    plugin_file: pluginFile || '',
    project_name: projectName,
    content_dir: contentDir,
    findings,
    errors,
    warnings,
    blockers,
    file_count: files.length,
    files,
    dirs,
    docs: FAB_SOURCE_DOCS,
    forum: FAB_SOURCE_FORUM,
    note:
      'Fab UEFN Source: one unprotected .zip of one complete island (project file + plugin + Content). Epic has no in-editor export.',
  };
}

export function scrubFabSource(opts = {}) {
  const io = opts.io || {};
  const unlink = io.unlinkSync || unlinkSync;
  const dryRun = opts.dryRun === true;
  const deletePython = opts.deletePython !== false;
  const scan = scanFabSource(opts);
  if (!scan.ok) return { ...scan, mode: 'scrub', scrubbed: [] };

  const python = scan.findings.filter((f) => f.code === 'python_file');
  const scrubbed = [];
  if (deletePython) {
    for (const item of python) {
      const dest = join(scan.project_path, item.path.split('/').join(sep));
      const exists = (io.existsSync || existsSync)(dest);
      if (!exists) continue;
      if (!dryRun) unlink(dest);
      scrubbed.push({
        path: item.path,
        dest,
        action: dryRun ? 'would_delete' : 'deleted',
        reason: 'python_file',
      });
    }
  }

  const relay = scrubbed.filter((s) => /(^|\/)Content\/Python\//i.test(s.path));
  return {
    ...scan,
    mode: 'scrub',
    ok: true,
    dry_run: dryRun,
    delete_python: deletePython,
    scrubbed,
    note: deletePython
      ? dryRun
        ? `dry-run: would delete ${scrubbed.length} .py file(s). Saved/ and Intermediate/ stay on disk and are zip-excluded.`
        : `deleted ${scrubbed.length} .py file(s). Saved/ and Intermediate/ stay on disk and are zip-excluded.${
            relay.length
              ? ' Content/Python was the MCP relay — re-arm with client/setup.ps1 before the next editor launch.'
              : ''
          }`
      : 'deletePython=false: .py files left on disk; zip will still exclude them.',
  };
}

export function defaultFabZipPath(projectDir, projectName) {
  return join(dirname(projectDir), `${projectName}_fab_source.zip`);
}

export async function prepareFabSource(opts = {}) {
  const mode = FAB_MODES.includes(opts.mode) ? opts.mode : 'scan';
  if (mode === 'scan') return scanFabSource(opts);
  if (mode === 'scrub') return scrubFabSource(opts);
  return zipFabSource(opts);
}

export async function zipFabSource(opts = {}) {
  const io = opts.io || {};
  const writeFile = io.writeFileSync || writeFileSync;
  const mkdir = io.mkdirSync || mkdirSync;
  const readFile = io.readFileSync || readFileSync;
  const dryRun = opts.dryRun === true;
  const scan = scanFabSource(opts);
  const hardGate = await runFabZipHardGate({ scan, opts });

  if (!scan.ok) {
    return {
      ...scan,
      mode: 'zip',
      ok: false,
      zip: null,
      hard_gate: hardGate,
    };
  }

  // Fail-closed: do not write a zip when the hosted gate is enabled and rejects.
  if (!hardGate.ok) {
    return {
      ...scan,
      mode: 'zip',
      ok: false,
      error: hardGate.reason || 'hosted verify_verse_calls hard-gate refused this zip',
      zip: null,
      hard_gate: hardGate,
    };
  }

  if (scan.blockers.length) {
    return {
      ...scan,
      mode: 'zip',
      ok: false,
      error:
        `Fab zip refused: ${scan.blockers.length} path/project blocker(s). ` +
        'Fix invalid or >140-character paths (no silent rename). .py / Saved / Intermediate are excluded, not blockers.',
      zip: null,
      hard_gate: hardGate,
    };
  }

  const entries = [];
  entries.push({ name: `${scan.project_name}/`, data: Buffer.alloc(0), directory: true });
  for (const dir of scan.dirs) {
    entries.push({ name: `${dir.archivePath}/`, data: Buffer.alloc(0), directory: true });
  }
  for (const file of scan.files) {
    entries.push({
      name: file.archivePath,
      data: dryRun ? Buffer.alloc(0) : readFile(file.full),
      directory: false,
      source: file.full,
    });
  }

  const outPath = resolve(trim(opts.outPath) || defaultFabZipPath(scan.project_path, scan.project_name));
  if (outPath === scan.project_path || outPath.startsWith(scan.project_path + sep)) {
    return {
      ...scan,
      mode: 'zip',
      ok: false,
      error: 'outPath must be outside the project folder so the zip is not included in itself',
      zip: null,
      hard_gate: hardGate,
    };
  }

  let bytes = 0;
  if (!dryRun) {
    const archive = buildUnprotectedZip(entries);
    mkdir(dirname(outPath), { recursive: true });
    writeFile(outPath, archive);
    bytes = archive.length;
  }

  return {
    ...scan,
    mode: 'zip',
    ok: true,
    dry_run: dryRun,
    zip: {
      path: outPath,
      bytes: dryRun ? 0 : bytes,
      entries: entries.filter((e) => !e.directory).length,
      directories: entries.filter((e) => e.directory).length,
      encrypted: false,
      contains_one_project: true,
    },
    excluded: scan.findings
      .filter((f) => ['python_file', 'saved_folder', 'intermediate_folder'].includes(f.code))
      .map((f) => ({ path: f.path, reason: f.code })),
    hard_gate: hardGate,
    docs: FAB_SOURCE_DOCS,
    note: dryRun
      ? `dry-run: would write unprotected zip with ${entries.filter((e) => !e.directory).length} file(s). Saved/ Intermediate/ *.py excluded.`
      : `wrote unprotected Fab UEFN Source zip (${entries.filter((e) => !e.directory).length} files). Import into a clean UEFN project before publishing.${
          hardGate.skipped
            ? ' Hosted verify_verse_calls hard-gate is opted out (UEFN_FAB_ZIP_HARD_GATE=0).'
            : hardGate.digest_version
              ? ` Hosted verify_verse_calls passed (digest_version=${hardGate.digest_version}).`
              : ' Hosted verify_verse_calls passed.'
        }`,
  };
}

// ── Minimal unprotected ZIP (STORE dirs, DEFLATE files). No extra deps. ──

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const SIG_LOCAL = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const SIG_CENTRAL = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
const SIG_EOCD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

function u16(n) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n >>> 0, 0);
  return b;
}

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}

function dosDateTime(date = new Date()) {
  const dosTime =
    (date.getHours() << 11) | (date.getMinutes() << 5) | (Math.floor(date.getSeconds() / 2) & 31);
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { dosTime, dosDate };
}

/** Build a single-project, non-encrypted zip buffer. */
export function buildUnprotectedZip(entries, { date } = {}) {
  const { dosTime, dosDate } = dosDateTime(date);
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(asPosix(entry.name), 'utf8');
    const directory = Boolean(entry.directory) || asPosix(entry.name).endsWith('/');
    const raw = directory ? Buffer.alloc(0) : Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '');
    const method = directory || raw.length === 0 ? 0 : 8;
    const compressed = method === 8 ? deflateRawSync(raw) : raw;
    const crc = directory ? 0 : crc32(raw);
    // bit 11 = UTF-8 names; no encryption bits
    const flags = 0x0800;
    const local = Buffer.concat([
      SIG_LOCAL,
      u16(20),
      u16(flags),
      u16(method),
      u16(dosTime),
      u16(dosDate),
      u32(crc),
      u32(compressed.length),
      u32(raw.length),
      u16(name.length),
      u16(0),
      name,
      compressed,
    ]);
    locals.push(local);
    const central = Buffer.concat([
      SIG_CENTRAL,
      u16(20),
      u16(20),
      u16(flags),
      u16(method),
      u16(dosTime),
      u16(dosDate),
      u32(crc),
      u32(compressed.length),
      u32(raw.length),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(directory ? 0x10 : 0),
      u32(offset),
      name,
    ]);
    centrals.push(central);
    offset += local.length;
  }

  const central = Buffer.concat(centrals);
  const eocd = Buffer.concat([
    SIG_EOCD,
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(central.length),
    u32(offset),
    u16(0),
  ]);
  return Buffer.concat([...locals, central, eocd]);
}

/** Read central-directory names from a zip we produced (tests + verify). */
export function readZipEntryNames(zipBuf) {
  const buf = Buffer.isBuffer(zipBuf) ? zipBuf : Buffer.from(zipBuf);
  if (buf.length < 22) return [];
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  const cdOff = buf.readUInt32LE(eocd + 16);
  const names = [];
  let i = cdOff;
  for (let n = 0; n < count && i + 46 <= buf.length; n += 1) {
    if (buf.readUInt32LE(i) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(i + 28);
    const extraLen = buf.readUInt16LE(i + 30);
    const commentLen = buf.readUInt16LE(i + 32);
    names.push(buf.subarray(i + 46, i + 46 + nameLen).toString('utf8'));
    i += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

export function zipContainsEncryption(zipBuf) {
  const buf = Buffer.isBuffer(zipBuf) ? zipBuf : Buffer.from(zipBuf);
  if (buf.length < 22) return false;
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return false;
  const count = buf.readUInt16LE(eocd + 10);
  const cdOff = buf.readUInt32LE(eocd + 16);
  let i = cdOff;
  for (let n = 0; n < count && i + 46 <= buf.length; n += 1) {
    if (buf.readUInt32LE(i) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(i + 8);
    if (flags & 0x0001) return true;
    const nameLen = buf.readUInt16LE(i + 28);
    const extraLen = buf.readUInt16LE(i + 30);
    const commentLen = buf.readUInt16LE(i + 32);
    i += 46 + nameLen + extraLen + commentLen;
  }
  return false;
}

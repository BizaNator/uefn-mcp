// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// compile_check (VISL-484) — the hosted compiler front end, usable with NO
// editor on this machine. The hosted uefnmcp.com server submits the source to
// the compile broker, which runs Epic's verse-lsp against the current Fortnite
// digests in a container (VISL-480), and the verdict comes back in about ten
// seconds. Metered on the caller's uefnmcp account like every hosted tool.
//
// Not a build: no asset reflection, no device bindings, no island cook. Use
// compile_project (editor :1962) for that. This never sends the full-build tag.

import { readFile } from 'fs/promises';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'path';
import { callHostedMcp } from './hosted-mcp-client.js';

export const HOSTED_COMPILE_CHECK_TOOL = 'compile_check';
export const COMPILE_CHECK_KINDS = Object.freeze(['snippet', 'module', 'lesson', 'forge', 'mcp-generation']);
/** Compiler timeout (max 120 s) plus the broker's cold-start grace, plus slack. */
export const COMPILE_CHECK_TIMEOUT_MS = 180_000;
export const MAX_COMPILE_CHECK_PATHS = 24;

/** UEFN_PROJECT_PATH may be the island folder or the .uefnproject file. */
export function projectRootFrom(projectPath) {
  const p = String(projectPath || '').trim();
  if (!p) return '';
  return extname(p).toLowerCase() === '.uefnproject' ? dirname(p) : p;
}

function normalizeKind(kind) {
  if (kind == null || kind === '') return undefined;
  const k = String(kind).trim().toLowerCase().replace(/_/g, '-');
  if (!COMPILE_CHECK_KINDS.includes(k)) {
    throw new Error(`kind '${kind}' is not one of ${COMPILE_CHECK_KINDS.join(', ')} (a full island build is compile_project)`);
  }
  return k;
}

/**
 * Shape the tool input into the hosted compile_check arguments.
 * paths[] are read here (relative to projectRoot or absolute) so an agent can
 * check the files it just edited without pasting them.
 */
/** Shown in sent.files for a one-file source check that gave no name (hosted default). */
export const UNNAMED_COMPILE_CHECK_FILE = 'snippet.verse';

/** The caller's file name for inline source: name, or its aliases filename / file. */
export function compileCheckName({ name, filename, file } = {}) {
  for (const v of [name, filename, file]) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/** Mirror the hosted name rules for display: forward slashes, drop ./, add .verse. */
export function displayCompileCheckName(raw) {
  let n = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!n) return UNNAMED_COMPILE_CHECK_FILE;
  if (!n.toLowerCase().endsWith('.verse')) n = n + '.verse';
  return n;
}

export async function buildCompileCheckArgs(
  { source, files, paths, kind, timeout, name, filename, file } = {},
  { projectRoot = '', readFileImpl = (p) => readFile(p, 'utf8') } = {},
) {
  const list = [];
  if (Array.isArray(files)) {
    for (const f of files) {
      if (!f || typeof f !== 'object') continue;
      const text = typeof f.source === 'string' ? f.source : typeof f.content === 'string' ? f.content : '';
      if (!text.trim()) throw new Error(`files[]: '${f.path || '?'}' has no source`);
      list.push({ path: String(f.path || `file_${list.length + 1}.verse`), source: text });
    }
  }
  if (Array.isArray(paths) && paths.length) {
    if (paths.length > MAX_COMPILE_CHECK_PATHS) {
      throw new Error(`paths[]: ${paths.length} files; the limit is ${MAX_COMPILE_CHECK_PATHS}`);
    }
    const root = projectRoot ? resolve(projectRoot) : '';
    for (const raw of paths) {
      const p = String(raw || '').trim();
      if (!p) continue;
      const abs = isAbsolute(p) ? resolve(p) : root ? resolve(root, p) : resolve(p);
      if (extname(abs).toLowerCase() !== '.verse') throw new Error(`paths[]: '${p}' is not a .verse file`);
      const text = String(await readFileImpl(abs));
      let rel = root ? relative(root, abs) : basename(abs);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) rel = basename(abs);
      list.push({ path: rel.split(sep).join('/'), source: text });
    }
  }
  const single = typeof source === 'string' ? source : '';
  if (!list.length && !single.trim()) {
    throw new Error('compile_check needs source, files[{path,source}], or paths[] of .verse files');
  }
  const args = {};
  if (list.length) args.files = list;
  else {
    args.source = single;
    const n = compileCheckName({ name, filename, file });
    if (n) args.name = n;
  }
  const k = normalizeKind(kind);
  if (k) args.kind = k;
  if (timeout != null && Number.isFinite(Number(timeout))) args.timeout = Math.trunc(Number(timeout));
  return args;
}

function firstText(result) {
  const content = result && Array.isArray(result.content) ? result.content : [];
  for (const item of content) {
    if (item && item.type === 'text' && typeof item.text === 'string') return item.text;
  }
  return '';
}

/** True when `detail` is the same text, or the JSON error object already unpacked into `error`. */
function detailAlreadyUnpacked(error, detail) {
  if (!detail || detail === error) return true;
  try {
    const parsed = JSON.parse(detail);
    const err = parsed && typeof parsed.error === 'object' && parsed.error && !Array.isArray(parsed.error)
      ? parsed.error
      : null;
    const message = err && typeof err.message === 'string' ? err.message.trim() : '';
    return message !== '' && message === error;
  } catch {
    return false;
  }
}

/**
 * Unwrap callHostedMcp's envelope into the compile verdict.
 * `ok` means a verdict (or a definite hosted error) came back; `passed` is the
 * compiler's answer. A failing compile is ok:true, passed:false.
 */
export function summarizeCompileCheck(hosted) {
  if (!hosted || typeof hosted !== 'object') return { ok: false, remote: true, error: 'no hosted response' };
  if (!hosted.ok) {
    // An MCP isError carries its reason in the content (e.g. zod rejecting a
    // timeout under 30 s); surface it instead of the bare envelope label.
    // callHostedMcp already unpacks `{error:{message,code}}` text into error/code,
    // so do not append that JSON again.
    const detail = firstText(hosted.result);
    const base = hosted.error || 'hosted compile_check failed';
    return {
      ok: false,
      remote: true,
      error: detail && !detailAlreadyUnpacked(base, detail)
        ? `${base}: ${detail.slice(0, 400)}`
        : base,
      ...(hosted.code !== undefined ? { code: hosted.code } : {}),
      hint: hosted.hint,
      url: hosted.url,
      result: hosted.result,
    };
  }
  const text = firstText(hosted.result);
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!payload || typeof payload !== 'object') {
    return {
      ok: false,
      remote: true,
      error: 'hosted compile_check returned no JSON verdict',
      raw: text ? text.slice(0, 400) : null,
    };
  }
  if (payload.error) {
    const err = payload.error;
    return {
      ok: false,
      remote: true,
      error: typeof err === 'string' ? err : err.message || 'hosted compile_check error',
      code: err && typeof err === 'object' ? err.code : undefined,
      usage: payload.usage,
    };
  }
  const verdict = payload.result && typeof payload.result === 'object' ? payload.result : {};
  return {
    ok: true,
    remote: true,
    passed: verdict.passed === true,
    numErrors: Number(verdict.numErrors || 0),
    numWarnings: Number(verdict.numWarnings || 0),
    errors: Array.isArray(verdict.errors) ? verdict.errors : [],
    message: verdict.message || '',
    files: verdict.files,
    kind: verdict.kind,
    job_id: verdict.job_id,
    elapsed_ms: verdict.elapsed_ms,
    source: 'verse-lsp',
    frontEndOnly: true,
    guidance: verdict.guidance,
    tier: payload.tier,
    usage: payload.usage,
  };
}

/** Build the args, call the hosted tool, and return the summarized verdict. */
export async function runCompileCheck(input = {}, opts = {}) {
  const args = await buildCompileCheckArgs(input, opts);
  const call = opts.callHosted || callHostedMcp;
  const hosted = await call(HOSTED_COMPILE_CHECK_TOOL, args, { timeoutMs: COMPILE_CHECK_TIMEOUT_MS });
  const out = summarizeCompileCheck(hosted);
  out.sent = {
    files: args.files
      ? args.files.map((f) => f.path)
      : [args.name ? displayCompileCheckName(args.name) : UNNAMED_COMPILE_CHECK_FILE],
    kind: args.kind || (args.files && args.files.length > 1 ? 'module' : 'snippet'),
  };
  return out;
}

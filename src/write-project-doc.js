// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// VISL-453 — persist a hosted write_design_doc markdown pack under
// Content/Docs/<slug>/. Hosted MCP never writes the island. This tool
// creates dirs and writes only .md files; paths cannot escape the Docs
// slug folder.

import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { isAbsolute, join, resolve, sep } from 'path';

export const DOCS_DIR = 'Docs';
export const SUGGESTED_ROOT = 'Content/Docs';

const MD_RE = /\.md$/i;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/i;

function trim(value) {
  return value == null ? '' : String(value).trim();
}

function asPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

/** Epic authored root: UEFN_CONTENT_ROOT, else <island>/Content. */
export function resolveContentRoot({
  contentRoot,
  projectPath,
  env = process.env,
} = {}) {
  const explicit = trim(contentRoot) || trim(env.UEFN_CONTENT_ROOT);
  if (explicit) return resolve(explicit);
  const island = trim(projectPath) || trim(env.UEFN_PROJECT_PATH);
  if (island) return resolve(join(island, 'Content'));
  return '';
}

export function isInsideDir(root, target) {
  const r = resolve(root);
  const t = resolve(target);
  if (t === r) return true;
  const prefix = r.endsWith(sep) ? r : r + sep;
  return t.startsWith(prefix);
}

export function sanitizeDocSlug(raw) {
  const slug = trim(raw).replace(/['"]/g, '');
  if (!slug || slug === '.' || slug === '..') return '';
  if (slug.includes('/') || slug.includes('\\') || slug.includes('\0')) return '';
  if (!SLUG_RE.test(slug)) return '';
  return slug.slice(0, 64);
}

export function inferSlugFromFiles(files) {
  for (const file of files || []) {
    const p = asPosix(file.path || file.name || file.file || '');
    const m = p.match(/(?:^|\/)(?:Content\/)?Docs\/([^/]+)\/[^/]+\.md$/i);
    if (m) {
      const slug = sanitizeDocSlug(m[1]);
      if (slug) return slug;
    }
  }
  return '';
}

function looksLikePack(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Array.isArray(value.files) || (value.files && typeof value.files === 'object')) return true;
  if (trim(value.slug) || trim(value.pack_markdown)) return true;
  return false;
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

function unwrapMcpTextResult(result) {
  if (!result || typeof result !== 'object') return null;
  if (looksLikePack(result)) return result;
  const parts = Array.isArray(result.content) ? result.content : [];
  for (const part of parts) {
    const text = typeof part === 'string' ? part : part?.text;
    if (typeof text !== 'string') continue;
    const parsed = parseJsonMaybe(text);
    if (!parsed) continue;
    const inner = unwrapDesignDocPack(parsed);
    if (inner && looksLikePack(inner)) return inner;
  }
  return null;
}

/** Accept a write_design_doc pack, or a call_hosted_mcp / MCP text envelope. */
export function unwrapDesignDocPack(raw) {
  let value = raw;
  if (typeof value === 'string') {
    const parsed = parseJsonMaybe(value);
    if (!parsed) {
      throw new Error('pack must be a write_design_doc object or JSON string');
    }
    value = parsed;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('pack must be a write_design_doc object or JSON string');
  }
  if (value.pack && typeof value.pack === 'object' && looksLikePack(value.pack)) {
    return value.pack;
  }
  if (value.result != null) {
    const fromResult = unwrapMcpTextResult(value.result);
    if (fromResult) return fromResult;
    if (typeof value.result === 'string') {
      const parsed = parseJsonMaybe(value.result);
      if (parsed) return unwrapDesignDocPack(parsed);
    }
  }
  const fromSelf = unwrapMcpTextResult(value);
  if (fromSelf) return fromSelf;
  if (looksLikePack(value)) return value;
  throw new Error('pack has no files / slug from write_design_doc');
}

export function normalizePackFiles(pack) {
  const files = pack?.files;
  if (Array.isArray(files)) {
    return files.map((file, i) => {
      if (typeof file === 'string') {
        return { path: `doc-${i + 1}.md`, markdown: file };
      }
      const path = file?.path || file?.name || file?.file || file?.rel || '';
      const markdown = file?.markdown ?? file?.content ?? file?.body ?? file?.text ?? '';
      return { path, markdown, kind: file?.kind };
    });
  }
  if (files && typeof files === 'object') {
    return Object.entries(files).map(([path, body]) => {
      if (typeof body === 'string') return { path, markdown: body };
      return {
        path: body?.path || path,
        markdown: body?.markdown ?? body?.content ?? body?.body ?? body?.text ?? '',
        kind: body?.kind,
      };
    });
  }
  return [];
}

/**
 * Map a pack path onto a relative .md file under Docs/<slug>/.
 * Hosted paths look like Content/Docs/<slug>/GDD.md.
 */
export function safeDocRelPath(filePath, slug) {
  const raw = asPosix(filePath).replace(/\0/g, '');
  if (!raw) return { ok: false, error: 'empty path' };
  if (isAbsolute(raw) || /^[a-zA-Z]:/.test(raw) || raw.startsWith('//')) {
    return { ok: false, error: 'absolute path is not allowed' };
  }
  let rel = raw.replace(/^(\.\/)+/, '');
  const prefixes = [
    `${SUGGESTED_ROOT}/${slug}/`,
    `Docs/${slug}/`,
    `${slug}/`,
    `${SUGGESTED_ROOT}/`,
    'Docs/',
    'Content/',
  ];
  for (const prefix of prefixes) {
    if (rel.toLowerCase().startsWith(prefix.toLowerCase())) {
      rel = rel.slice(prefix.length);
      break;
    }
  }
  rel = rel.replace(/^(\.\/)+/, '');
  if (!rel) return { ok: false, error: 'empty path after stripping Content/Docs' };
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '.' || p === '..')) {
    return { ok: false, error: 'path escape' };
  }
  const name = parts[parts.length - 1];
  if (!MD_RE.test(name)) return { ok: false, error: 'only .md files are written' };
  if (parts.some((p) => /[<>:"|?*]/.test(p))) {
    return { ok: false, error: 'illegal path character' };
  }
  return { ok: true, rel: parts.join('/') };
}

export function writeProjectDoc(opts = {}) {
  const env = opts.env || process.env;
  const io = opts.io || {};
  const mkdir = io.mkdirSync || mkdirSync;
  const writeFile = io.writeFileSync || writeFileSync;
  const exists = io.existsSync || existsSync;
  const dryRun = opts.dryRun === true;

  let pack;
  try {
    pack = unwrapDesignDocPack(opts.pack);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  const files = normalizePackFiles(pack);
  const slug = sanitizeDocSlug(opts.slug || pack.slug) || inferSlugFromFiles(files);
  if (!slug) {
    return {
      ok: false,
      error: 'slug is required (pack.slug or a Content/Docs/<slug>/*.md path)',
    };
  }

  const contentRoot = resolveContentRoot({
    contentRoot: opts.contentRoot,
    projectPath: opts.projectPath,
    env,
  });
  if (!contentRoot) {
    return {
      ok: false,
      error:
        'UEFN_CONTENT_ROOT (or UEFN_PROJECT_PATH/Content) is required to write Content/Docs/<slug>/',
    };
  }

  const docsRoot = resolve(contentRoot, DOCS_DIR);
  const destDir = resolve(docsRoot, slug);
  if (!isInsideDir(docsRoot, destDir) || destDir === docsRoot) {
    return { ok: false, error: 'slug escaped Docs/' };
  }

  const planned = [];
  const skipped = [];
  const seen = new Set();

  for (const file of files) {
    const safe = safeDocRelPath(file.path, slug);
    if (!safe.ok) {
      skipped.push({ path: String(file.path || ''), reason: safe.error });
      continue;
    }
    if (typeof file.markdown !== 'string') {
      skipped.push({ path: safe.rel, reason: 'markdown must be a string' });
      continue;
    }
    if (seen.has(safe.rel.toLowerCase())) {
      skipped.push({ path: safe.rel, reason: 'duplicate path in pack' });
      continue;
    }
    seen.add(safe.rel.toLowerCase());
    const dest = resolve(destDir, safe.rel);
    if (!isInsideDir(destDir, dest)) {
      skipped.push({ path: safe.rel, reason: 'path escape' });
      continue;
    }
    planned.push({
      path: safe.rel,
      dest,
      bytes: Buffer.byteLength(file.markdown, 'utf8'),
      existed: exists(dest),
      markdown: file.markdown,
    });
  }

  if (!planned.length) {
    return {
      ok: false,
      dry_run: dryRun,
      content_root: contentRoot,
      docs_root: docsRoot,
      slug,
      dest: destDir,
      written: [],
      skipped,
      error: 'pack has no .md files to write under Content/Docs/<slug>/',
    };
  }

  const written = [];
  for (const item of planned) {
    if (!dryRun) {
      mkdir(destDir, { recursive: true });
      const parent = resolve(item.dest, '..');
      if (isInsideDir(destDir, parent) || parent === destDir) {
        mkdir(parent, { recursive: true });
      }
      writeFile(item.dest, item.markdown, 'utf8');
    }
    written.push({
      path: item.path,
      dest: item.dest,
      bytes: item.bytes,
      existed: item.existed,
      action: dryRun ? 'would_write' : 'wrote',
    });
  }

  return {
    ok: true,
    dry_run: dryRun,
    content_root: contentRoot,
    docs_root: docsRoot,
    slug,
    dest: destDir,
    count: written.length,
    written,
    skipped,
    note: dryRun
      ? 'dry-run: no files written. Pass dryRun=false to persist under Content/Docs/<slug>/.'
      : `wrote ${written.length} markdown file(s) under Content/Docs/${slug}/`,
  };
}

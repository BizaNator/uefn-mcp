// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Local graph storage + indexer. One SQLite file per indexed root, stored next
// to the digest DB: %LOCALAPPDATA%/uefn-mcp/verse-graph/<name>-<hash>.sqlite
// (UEFN_VERSE_GRAPH_DIR overrides). Uses node:sqlite (Node 22.13+). On older
// Node the same tables are written as a .json file and storage says so.
// Nothing is uploaded. Source text is never stored, only parse results.

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { basename, join, relative, resolve, sep } from 'path';
import { createRequire } from 'module';
import { parseVerse, PARSER_VERSION } from './parser.js';
import { buildGraph, finalize, graphStats, CAVEAT } from './graph.js';

const require = createRequire(import.meta.url);
const SCHEMA_VERSION = 1;
const SKIP_DIRS = new Set(['.git', '.svn', 'node_modules', 'Intermediate', 'Saved', 'Binaries', 'DerivedDataCache', '__ExternalActors__', '__ExternalObjects__', '.vs', '.idea']);
const MAX_FILES = Number(process.env.UEFN_VERSE_GRAPH_MAX_FILES || 5000);
const MAX_FILE_BYTES = 2 * 1024 * 1024;

let sqliteMod;
function sqlite() {
  if (sqliteMod !== undefined) return sqliteMod;
  try {
    const orig = process.emitWarning;
    process.emitWarning = (w, ...rest) => (String(w).includes('SQLite') ? undefined : orig.call(process, w, ...rest));
    try { sqliteMod = require('node:sqlite'); } finally { process.emitWarning = orig; }
  } catch { sqliteMod = null; }
  return sqliteMod;
}

export function graphDir(env = process.env) {
  if (env.UEFN_VERSE_GRAPH_DIR) return env.UEFN_VERSE_GRAPH_DIR;
  const base = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  return join(base, 'uefn-mcp', 'verse-graph');
}

export function defaultRoot(env = process.env) {
  const p = String(env.UEFN_PROJECT_PATH || '').trim();
  if (p) return p.toLowerCase().endsWith('.uefnproject') ? resolve(p, '..') : p;
  return String(env.UEFN_PROJECT_ROOT || '').trim();
}

export function dbPathFor(root, env = process.env) {
  const abs = resolve(root);
  const h = createHash('sha256').update(abs.toLowerCase()).digest('hex').slice(0, 10);
  const name = basename(abs).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'root';
  return join(graphDir(env), `${name}-${h}`);
}

async function walk(root) {
  const out = [];
  const skipped = [];
  async function rec(dir) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const full = join(dir, ent.name);
      if (ent.isSymbolicLink()) { skipped.push({ path: rel(root, full), reason: 'symlink' }); continue; }
      if (ent.isDirectory()) { if (!SKIP_DIRS.has(ent.name) && !ent.name.startsWith('.')) await rec(full); continue; }
      if (!ent.isFile() || !ent.name.endsWith('.verse')) continue;
      if (ent.name.endsWith('.digest.verse')) continue; // Epic API digests are search_digest's job
      if (out.length >= MAX_FILES) { skipped.push({ path: rel(root, full), reason: `over ${MAX_FILES} files` }); continue; }
      out.push(full);
    }
  }
  await rec(root);
  return { files: out, skipped };
}
function rel(root, p) { return relative(root, p).split(sep).join('/'); }

// ---------------------------------------------------------------- persistence

function openDb(path) {
  const m = sqlite();
  if (!m) return null;
  const db = new m.DatabaseSync(path + '.sqlite');
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, hash TEXT, size INTEGER, parse_json TEXT);
    CREATE TABLE IF NOT EXISTS nodes (id TEXT PRIMARY KEY, kind TEXT, name TEXT, file TEXT, line INTEGER, json TEXT);
    CREATE TABLE IF NOT EXISTS edges (src TEXT, dst TEXT, dst_name TEXT, relation TEXT, resolution TEXT, origin TEXT, file TEXT, line INTEGER, json TEXT);
    CREATE INDEX IF NOT EXISTS nodes_name ON nodes(name);
    CREATE INDEX IF NOT EXISTS edges_src ON edges(src);
    CREATE INDEX IF NOT EXISTS edges_dst ON edges(dst);
  `);
  return db;
}

async function loadState(path) {
  const db = openDb(path);
  if (db) {
    try {
      const meta = Object.fromEntries(db.prepare('SELECT key, value FROM meta').all().map((r) => [r.key, r.value]));
      const files = new Map(db.prepare('SELECT path, hash, size, parse_json FROM files').all().map((r) => [r.path, { hash: r.hash, size: r.size, parsed: JSON.parse(r.parse_json) }]));
      return { kind: 'sqlite', db, meta, files };
    } catch (err) { db.close(); throw err; }
  }
  try {
    const j = JSON.parse(await fs.readFile(path + '.json', 'utf8'));
    return { kind: 'json', meta: j.meta || {}, files: new Map(Object.entries(j.files || {})), json: j };
  } catch { return { kind: 'json', meta: {}, files: new Map(), json: null }; }
}

async function saveState(path, state, meta, files, graph) {
  if (state.kind === 'sqlite') {
    const db = state.db;
    db.exec('BEGIN');
    try {
      db.exec('DELETE FROM meta; DELETE FROM files; DELETE FROM nodes; DELETE FROM edges;');
      const m = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
      for (const [k, v] of Object.entries(meta)) m.run(k, String(v));
      const f = db.prepare('INSERT INTO files (path, hash, size, parse_json) VALUES (?, ?, ?, ?)');
      for (const [p, r] of files) f.run(p, r.hash, r.size, JSON.stringify(r.parsed));
      const n = db.prepare('INSERT INTO nodes (id, kind, name, file, line, json) VALUES (?, ?, ?, ?, ?, ?)');
      for (const x of graph.nodes) n.run(x.id, x.kind, x.name, x.file, x.line, JSON.stringify(x));
      const e = db.prepare('INSERT INTO edges (src, dst, dst_name, relation, resolution, origin, file, line, json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const x of graph.edges) e.run(x.src, x.dst, x.dst_name, x.relation, x.resolution, x.origin, x.file, x.line, JSON.stringify(x));
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    return path + '.sqlite';
  }
  const body = { meta, files: Object.fromEntries(files), nodes: graph.nodes, edges: graph.edges };
  await fs.writeFile(path + '.json', JSON.stringify(body));
  return path + '.json';
}

function closeState(state) { try { state.db?.close(); } catch { /* ignore */ } }

// ---------------------------------------------------------------- public API

/**
 * Build or refresh the graph for `root`. Content-hash incremental: unchanged
 * files reuse their stored parse; resolution is always redone for all files.
 */
export async function indexProject({ root, env = process.env, force = false } = {}) {
  const r = String(root || defaultRoot(env) || '').trim();
  if (!r) throw new Error('No project root. Pass root (the island folder or its Content/Plugins folder) or set UEFN_PROJECT_PATH.');
  const absRoot = resolve(r);
  const st = await fs.stat(absRoot).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`root is not a folder: ${absRoot}`);
  await fs.mkdir(graphDir(env), { recursive: true });
  const path = dbPathFor(absRoot, env);
  const state = await loadState(path);
  try {
    const sameParser = Number(state.meta.parser_version) === PARSER_VERSION;
    const { files: found, skipped } = await walk(absRoot);
    const files = new Map();
    let reparsed = 0; let reused = 0;
    for (const full of found) {
      const p = rel(absRoot, full);
      const buf = await fs.readFile(full);
      if (buf.length > MAX_FILE_BYTES) { skipped.push({ path: p, reason: 'over 2 MB' }); continue; }
      const hash = createHash('sha256').update(buf).digest('hex');
      const prev = state.files.get(p);
      if (!force && sameParser && prev && prev.hash === hash) { files.set(p, prev); reused++; continue; }
      files.set(p, { hash, size: buf.length, parsed: parseVerse(buf.toString('utf8'), p) });
      reparsed++;
    }
    const removed = [...state.files.keys()].filter((p) => !files.has(p)).length;
    const graph = buildGraph([...files.values()].map((f) => f.parsed));
    const stats = graphStats(graph);
    const meta = {
      schema_version: SCHEMA_VERSION, parser_version: PARSER_VERSION, root: absRoot,
      indexed_at: new Date().toISOString(), stats: JSON.stringify(stats),
    };
    const storedAt = await saveState(path, state, meta, files, graph);
    return {
      ok: true, root: absRoot, storage: state.kind, db: storedAt,
      files_indexed: files.size, reparsed, reused, removed, skipped,
      stats, caveat: CAVEAT,
      ...(state.kind === 'json' ? { storage_note: 'node:sqlite is not available in this Node; graph stored as JSON. Node 22.13+ uses SQLite.' } : {}),
    };
  } finally { closeState(state); }
}

const cache = new Map();

/** Load a previously indexed graph. Returns null when the root was never indexed. */
export async function loadGraph({ root, env = process.env } = {}) {
  const r = String(root || defaultRoot(env) || '').trim();
  if (!r) return null;
  const absRoot = resolve(r);
  const path = dbPathFor(absRoot, env);
  const m = sqlite();
  let meta; let nodes; let edges; let storage;
  if (m) {
    const exists = await fs.stat(path + '.sqlite').catch(() => null);
    if (!exists) return null;
    const key = `${path}|${exists.mtimeMs}`;
    if (cache.has(key)) return cache.get(key);
    const db = new m.DatabaseSync(path + '.sqlite', { readOnly: true });
    try {
      meta = Object.fromEntries(db.prepare('SELECT key, value FROM meta').all().map((x) => [x.key, x.value]));
      nodes = db.prepare('SELECT json FROM nodes ORDER BY rowid').all().map((x) => JSON.parse(x.json));
      edges = db.prepare('SELECT json FROM edges ORDER BY rowid').all().map((x) => JSON.parse(x.json));
    } finally { db.close(); }
    storage = 'sqlite';
    const g = { ...finalize({ nodes, edges }), meta, root: absRoot, storage };
    cache.clear(); cache.set(key, g);
    return g;
  }
  const raw = await fs.readFile(path + '.json', 'utf8').catch(() => null);
  if (!raw) return null;
  const j = JSON.parse(raw);
  return { ...finalize({ nodes: j.nodes, edges: j.edges }), meta: j.meta, root: absRoot, storage: 'json' };
}

/** Read a few lines of one symbol's source. Only called when the user opens a symbol. */
export async function readSymbolSource(graph, node, { context = 40 } = {}) {
  if (!node?.file) return null;
  const full = resolve(graph.root, node.file);
  if (full !== graph.root && !full.startsWith(graph.root.endsWith(sep) ? graph.root : graph.root + sep)) return null; // stay inside the indexed root
  const text = await fs.readFile(full, 'utf8').catch(() => null);
  if (text == null) return null;
  const lines = text.split(/\r?\n/);
  const start = Math.max(0, (node.line || 1) - 1);
  const indent = (lines[start] || '').length - (lines[start] || '').trimStart().length;
  let end = start + 1;
  while (end < lines.length && end - start < context) {
    const l = lines[end];
    if (l.trim() && l.length - l.trimStart().length <= indent) break;
    end++;
  }
  return { file: node.file, start_line: start + 1, end_line: end, text: lines.slice(start, end).join('\n') };
}

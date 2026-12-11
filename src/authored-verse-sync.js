// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { authoredGraphSnapshot } from './authored-verse-graph.js';
import { isAuthoredVersePath, LEGACY_VERSE_FILE_BYTES, MAX_VERSE_FILE_BYTES, scanAuthoredVerse } from './authored-verse-files.js';

const MANIFEST = 'studio_project_verse_manifest';
const SYNC = 'studio_project_verse_sync';
const SHARE_GRAPH = 'studio_verse_graph_share';
const MAX_FILES = 1_000;
const MAX_PROJECT_BYTES = 8 * 1024 * 1024;
const MAX_CHANGES = 8;
const MAX_BYTES = 96 * 1024;
const RETRY_MS = 5 * 60_000;
const VERSION = 1;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fileHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;
const payloadLimit = error => error?.hosted?.code === 'payload_too_large' || error?.message === 'hosted_http_413';

function parseLocalRecords(rows) {
  if (!Array.isArray(rows) || rows.length > MAX_FILES) return new Map();
  return new Map(rows.filter(row => Array.isArray(row) && row.length === 3
    && isAuthoredVersePath(row[0]) && fileHash(row[1]) && typeof row[2] === 'boolean')
    .map(([path, sha256, owned]) => [path, { sha256, owned }]));
}

function mutations(draft) {
  if (!Array.isArray(draft) || draft.length > MAX_CHANGES) return [];
  return draft.filter(row => row && isAuthoredVersePath(row.path) && fileHash(row.sha256));
}

async function loadState(file) {
  if (file) {
    try {
      const info = await fs.lstat(file);
      if (info.isFile() && !info.isSymbolicLink() && info.size < 512 * 1024) {
        const state = JSON.parse(await fs.readFile(file, 'utf8'));
        if (state.schema === VERSION) return { seen: parseLocalRecords(state.seen),
          upserts: mutations(state.upserts), deletes: mutations(state.deletes) };
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }
  return { seen: new Map(), upserts: [], deletes: [] };
}

async function saveState(dir, file, state) {
  if (!file) return;
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, randomUUID()+'.tmp');
  try {
    await fs.writeFile(tmp, JSON.stringify({ schema: VERSION,
      seen: [...state.seen].map(([path, row]) => [path, row.sha256, row.owned]),
      upserts: state.upserts, deletes: state.deletes,
    }), { mode: 0o600, flag: 'wx', flush: true });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

function readManifest(result) {
  if (result?.schema_version !== VERSION || !revision(result.revision)
      || !Array.isArray(result.files) || result.files.length > MAX_FILES) return null;
  const contents = new Map();
  for (const file of result.files) {
    if (!isAuthoredVersePath(file?.path) || !fileHash(file?.sha256) || contents.has(file.path)) return null;
    contents.set(file.path, file.sha256);
  }
  const maxBytes = result.max_file_bytes ?? LEGACY_VERSE_FILE_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) return null;
  const graph = fileHash(result.manifest_sha256) && revision(result.graph_revision)
    ? { revision: result.graph_revision, current: result.graph_authored_manifest }
    : null;
  return { revision: result.revision, contents, maxFileBytes: Math.min(MAX_VERSE_FILE_BYTES, maxBytes),
    manifestHash: result.manifest_sha256, graph };
}

function reconcile(state, contents) {
  for (const { path, sha256 } of state.upserts) {
    if (contents.get(path) === sha256) state.seen.set(path, { sha256, owned: true });
  }
  for (const { path, sha256 } of state.deletes) {
    if (contents.get(path) !== sha256) state.seen.delete(path);
  }
  state.upserts = [];
  state.deletes = [];
}

function selectBatch(state, contents, scan) {
  const upserts = [];
  const deletes = [];
  let bytes = 0;
  let remainder = false;
  for (const [path, previous] of state.seen) {
    if (!scan.complete || scan.observed.has(path) || [...scan.skippedPaths].some(prefix => path === prefix || path.startsWith(prefix+'/'))) continue;
    if (!previous.owned || contents.get(path) !== previous.sha256) state.seen.delete(path);
    else if (deletes.length < MAX_CHANGES) deletes.push({ path, sha256: previous.sha256 });
    else remainder = true;
  }
  for (const [path, row] of scan.files) {
    const remote = contents.get(path);
    const previous = state.seen.get(path);
    if (remote === row.sha256) {
      // Matching source from another checkout is an edit baseline, not permission to remove it.
      if (previous?.sha256 !== row.sha256) state.seen.set(path, { sha256: row.sha256, owned: false });
      continue;
    }
    if ((remote && previous?.sha256 !== remote) || previous?.sha256 === row.sha256) continue;
    const size = Buffer.byteLength(row.text, 'utf8');
    if (deletes.length + upserts.length >= MAX_CHANGES || bytes + size > MAX_BYTES) remainder = true;
    else {
      upserts.push(row);
      bytes += size;
    }
  }
  return { upserts, deletes, remainder };
}

/** One sync lane per live relay registration. Queue only this checkout's verified changes. */
export function createAuthoredVerseSync({ binding, hosted, verify, cacheDir, now = Date.now, scan = scanAuthoredVerse, onStatus = () => {} }) {
  const { projectPath, org_id, project_id, machine_id, session_nonce, actor_uid } = binding;
  const scope = { org_id, project_id, machine_id, session_nonce };
  const namespace = String(hosted.url || '');
  // In-memory content is private to this registered actor, project and relay session.
  const cache = {};
  let quotaSignature;
  let suppressedGraph;
  let busy = false;
  let idleSignature;
  let retryAt = 0;
  let established = false;
  let unavailable = false;
  let maxFileBytes = LEGACY_VERSE_FILE_BYTES;
  async function manifest() {
    const result = await hosted.call(MANIFEST, scope);
    const parsed = readManifest(result);
    if (parsed) maxFileBytes = parsed.maxFileBytes;
    else { unavailable = true; onStatus({ state: 'unavailable' }); }
    return parsed;
  }

  async function shareGraph(local, authored, graph) {
    if (!graph || !fileHash(authored.manifestHash) || !local.complete || local.files.size !== local.observed.size) return true;
    const localHash = digest([...local.files.values()].map(({ path, sha256 }) => [path, sha256]).sort());
    if (localHash !== authored.manifestHash || suppressedGraph === localHash) return true;
    if (graph.current?.revision === authored.revision && graph.current?.sha256 === localHash) return true;
    const snapshot = authoredGraphSnapshot(local.files, localHash, now());
    if (String(hosted.url || '') !== namespace || !await verify()) return false;
    try {
      const receipt = await hosted.call(SHARE_GRAPH, {
        ...scope,
        request_id: digest([org_id, project_id, authored.revision, localHash, graph.revision]),
        expected_revision: graph.revision,
        authored_manifest: { revision: authored.revision, sha256: localHash },
        snapshot,
      });
      if (receipt?.revision !== graph.revision + 1) throw new Error('invalid_verse_graph_receipt');
    } catch (error) {
      if (!payloadLimit(error)) throw error;
      suppressedGraph = localHash;
    }
    return true;
  }

  return async function tick() {
    if (busy || unavailable || now() < retryAt) return;
    busy = true;
    try {
      if (String(hosted.url || '') !== namespace || !await verify()) return;
      // Check the connected server understands this protocol before reading source files.
      let remote = established ? null : await manifest();
      if (!established && !remote) return;
      established = true;
      const scanLimit = maxFileBytes;
      const local = await scan(projectPath, { maxFileBytes: scanLimit, cache, now: now() });
      if (!local) return;
      // The receipt survives a new relay nonce, but never authorizes a different account or checkout.
      const file = cacheDir && namespace && local.rootIdentity ? join(cacheDir,
        digest([namespace, org_id, project_id, machine_id, actor_uid, local.rootIdentity])+'.json') : null;
      const status = { eligible_files: local.files.size, oversized_files: local.oversizedFiles,
        skipped_files: local.observed.size - local.files.size, complete: local.complete, max_file_bytes: scanLimit,
        project_bytes: local.projectBytes, max_project_bytes: MAX_PROJECT_BYTES,
        files_statted: local.stattedFiles, cache_hits: local.cacheHits, bytes_read: local.bytesRead };
      const signature = digest([local.rootIdentity, scanLimit, local.complete, [...local.observed].sort(), [...local.skippedPaths].sort(),
        [...local.files.values()].map(file => [file.path, file.sha256]).sort()]);
      if (local.projectBytes > MAX_PROJECT_BYTES || signature === quotaSignature) {
        onStatus({ ...status, state: 'quota_blocked', complete: false });
        return;
      }
      const complete = local.complete && status.skipped_files === 0;
      onStatus({ ...status, complete, state: complete ? 'ready' : 'partial' });
      if (signature === idleSignature) return;
      if (String(hosted.url || '') !== namespace || !await verify()) return;
      remote ??= await manifest();
      if (!remote || scanLimit !== remote.maxFileBytes) return;
      const state = await loadState(file);
      reconcile(state, remote.contents);
      const { upserts, deletes, remainder } = selectBatch(state, remote.contents, local);
      if (!upserts.length && !deletes.length) {
        await saveState(cacheDir, file, state);
        if (await shareGraph(local, remote, remote.graph)) idleSignature = signature;
        return;
      }
      state.upserts = upserts.map(({ path, sha256 }) => ({ path, sha256 }));
      state.deletes = deletes;
      await saveState(cacheDir, file, state);
      if (String(hosted.url || '') !== namespace || !await verify()) return;
      let result;
      try {
        result = await hosted.call(SYNC, { ...scope, expected_revision: remote.revision, upserts, deletes });
      } catch (error) {
        if (!payloadLimit(error)) throw error;
        // The hosted batch is atomic. Stay idle on this rejected source set until an edit or reconnect.
        quotaSignature = signature;
        onStatus({ ...status, state: 'quota_blocked', complete: false });
        // A deterministic refusal did not publish any part of the journaled batch.
        state.upserts = [];
        state.deletes = [];
        await saveState(cacheDir, file, state);
        return;
      }
      if (result?.schema_version !== VERSION || !revision(result.revision) || result.revision < remote.revision) {
        throw new Error('invalid_verse_sync_receipt');
      }
      for (const { path, sha256 } of upserts) state.seen.set(path, { sha256, owned: true });
      for (const { path } of deletes) state.seen.delete(path);
      state.upserts = [];
      state.deletes = [];
      await saveState(cacheDir, file, state);
      const finalManifest = { revision: result.revision, manifestHash: result.manifest_sha256 };
      if (!remainder && await shareGraph(local, finalManifest, remote.graph)) idleSignature = signature;
    } catch (error) {
      const issue = error?.hosted;
      if (issue?.code === 'forbidden' || (!established && (issue?.code === 'not_found'
          || /(?:tool .*not found|unknown tool)/i.test(String(error?.message || ''))))) {
        unavailable = true;
        onStatus({ state: 'unavailable' });
      }
      else if (issue?.code !== 'conflict') retryAt = now() + RETRY_MS;
    } finally {
      busy = false;
    }
  };
}

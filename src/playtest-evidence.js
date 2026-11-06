// Bounded run-specific log collection; old log bytes never become a fresh witness.
import { open, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolveNewestMeta, PLAYTEST_LOG_SOURCES, CLOUD_SERVER_LOG_NOTE } from './config.js';
import { redactEvidence, uploadPlaytestEvidence } from './playtest-hosted.js';
import { projectPreflight } from './project-preflight.js';

export async function startLogCollection(enabled = true, deps = {}) {
  if (!enabled) return null;
  const starts = {};
  for (const source of PLAYTEST_LOG_SOURCES) {
    const item = (deps.resolve || resolveNewestMeta)(source);
    const meta = item ? await stat(item.path).catch(() => null) : null;
    starts[source] = meta ? { path: item.path, size: meta.size, ino: meta.ino } : null;
  }
  return { started_at: new Date().toISOString(), sources: starts };
}

export async function collectRunLogs(start, deps = {}) {
  if (!start) return [];
  const results = [];
  for (const source of PLAYTEST_LOG_SOURCES) {
    const item = (deps.resolve || resolveNewestMeta)(source);
    if (!item) {
      results.push({ source, status: 'NOT_WITNESSED', reason: source === 'server' ? CLOUD_SERVER_LOG_NOTE : 'No matching local log.' });
      continue;
    }
    try {
      const handle = await open(item.path, 'r');
      try {
        const meta = await handle.stat(), before = start.sources[source];
        const same = before && before.path === item.path && before.ino === meta.ino && before.size <= meta.size;
        if (!same) {
          results.push({ source, status: 'NOT_WITNESSED', path: item.path, reason: 'Log appeared or rotated during the run; no trusted start offset.' });
          continue;
        }
        const offset = Math.max(before.size, meta.size - 128 * 1024);
        const bytes = Buffer.alloc(Math.min(128 * 1024, meta.size - offset));
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
        const raw = bytes.subarray(0, bytesRead);
        results.push({ source, status: raw.length ? 'COLLECTED' : 'NOT_WITNESSED', path: item.path, start_offset: offset, end_offset: offset + raw.length, truncated: offset > before.size, source_sha256: createHash('sha256').update(raw).digest('hex'), started_at: start.started_at, collected_at: new Date().toISOString(), text: redactEvidence(raw.toString('utf8')), proof: 'Local appended bytes only; concurrent editor activity may belong to another task.' });
      } finally { await handle.close(); }
    } catch { results.push({ source, status: 'NOT_WITNESSED', reason: 'Log could not be read.' }); }
  }
  return results;
}

export async function collectPlaytestEvidence(args, start, scope, hosted, onReceipt = () => {}, deps = {}) {
  const manifest = [];
  const uploadJson = async (filename, kind, value) => {
    const receipt = await hosted.upload(scope, { filename, kind, contentType: 'application/json', bytes: Buffer.from(JSON.stringify(redactEvidence(value))) });
    onReceipt(receipt); return receipt.evidence || receipt;
  };
  for (const log of await collectRunLogs(start, deps)) {
    try { const item = await uploadJson(`${log.source}-run-log.json`, `${log.source}_log`, log); manifest.push({ source: log.source, status: log.status, evidence_id: item.id }); }
    catch (error) { manifest.push({ source: log.source, status: 'NOT_WITNESSED', reason: redactEvidence(error.message) }); }
  }
  if (args.preflight) {
    try { const report = await (deps.preflight || projectPreflight)(args.preflight); const item = await uploadJson('project-preflight.json', 'code', report); manifest.push({ source: 'preflight', status: 'COLLECTED', evidence_id: item.id }); }
    catch (error) { manifest.push({ source: 'preflight', status: 'NOT_WITNESSED', reason: redactEvidence(error.message) }); }
  }
  for (const attachment of args.attachments || []) {
    try { const receipt = await uploadPlaytestEvidence({ ...scope, path: attachment.path, kind: attachment.kind || 'other' }, { hosted }); onReceipt(receipt); manifest.push({ source: attachment.kind || 'other', status: 'COLLECTED', evidence_id: (receipt.evidence || receipt).id }); }
    catch (error) { manifest.push({ source: attachment.kind || 'other', status: 'NOT_WITNESSED', reason: redactEvidence(error.message) }); }
  }
  return manifest;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startLogCollection, collectRunLogs, collectPlaytestEvidence } from '../src/playtest-evidence.js';
import { redactEvidence } from '../src/playtest-hosted.js';

test('run logs include only new bounded bytes and redact secrets; missing server remains unwitnessed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'playtest-evidence-'));
  try {
    const path = join(dir, 'client.log'); await writeFile(path, 'OLD PASS\n');
    const deps = { resolve: source => source === 'client' ? { path } : null };
    const start = await startLogCollection(true, deps);
    await appendFile(path, 'new token=hidden-value\n');
    const results = await collectRunLogs(start, deps), client = results.find(x => x.source === 'client');
    assert.equal(client.status, 'COLLECTED'); assert.equal(client.start_offset, 9);
    assert.ok(!client.text.includes('OLD PASS')); assert.ok(!client.text.includes('hidden-value'));
    assert.equal(results.find(x => x.source === 'server').status, 'NOT_WITNESSED');
    await writeFile(path, 'reset');
    assert.equal((await collectRunLogs(start, deps)).find(x => x.source === 'client').status, 'NOT_WITNESSED');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('evidence collector carries upload receipts and does not turn missing logs into proof', async () => {
  const receipts = [], uploaded = [];
  const hosted = { upload: async (scope, item) => { uploaded.push({ scope, item }); return { revision: uploaded.length, evidence: { id: `e${uploaded.length}` } }; } };
  const start = { sources: {}, started_at: new Date().toISOString() };
  const manifest = await collectPlaytestEvidence({}, start, { run_id: 'run' }, hosted, r => receipts.push(r), { resolve: () => null });
  assert.equal(receipts.length, 3); assert.ok(manifest.every(x => x.status === 'NOT_WITNESSED'));
  assert.ok(uploaded.every(x => x.item.kind.endsWith('_log')));
  assert.equal(redactEvidence({ input_tokens: 42, api_key: 'hidden' }).input_tokens, 42);
});

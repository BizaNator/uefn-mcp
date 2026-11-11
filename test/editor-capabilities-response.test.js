import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { discoverEditorCapabilitiesResponse } from '../src/editor-capabilities-response.js';
import { runWithCaller } from '../src/request-context.js';

const source = { ok: true, schemaVersion: 'fixture', checkedAt: '2026-11-06T18:00:00Z', engine: 'uefn',
  identity: { instance: { processId: 123 } }, instructions: 'Retain these exact instructions.',
  catalog: { state: 'discovered', tools: [], availableToolsets: [{ name: 'A' }], toolsets: [{ name: 'A', described: true,
    tools: [1, 2, 3].map(i => ({ name: `Tool${i}`, description: 'A description', inputSchema: { type: 'object', properties: { value: { type: 'integer', minimum: i } } }, outputSchema: { type: 'boolean' } })) }] },
  workflows: [{ id: 'scene', state: 'catalog_match', tools: [{ name: 'Tool1' }] }], runtimeAcceptance: 'not_witnessed' };

test('compact pages omit schemas while retained detail reproduces the exact captured evidence', async () => {
  let calls = 0; const deps = { evidence: new Map(), discover: async () => { calls++; return source; } };
  const first = await discoverEditorCapabilitiesResponse({ limit: 1 }, deps);
  assert.equal(first.catalog.total, 3);
  assert.equal(first.catalog.next_offset, 1);
  assert.equal(first.catalog.tools[0].name, 'A.Tool1');
  assert.ok(!JSON.stringify(first).includes('inputSchema'));
  assert.ok(!JSON.stringify(first).includes(source.instructions));
  const next = await discoverEditorCapabilitiesResponse({ evidence_id: first.evidence.id, offset: 1, limit: 1, detail: 'schemas' }, deps);
  assert.deepEqual(next.catalog.tools[0].inputSchema, source.catalog.toolsets[0].tools[1].inputSchema);
  assert.deepEqual(next.catalog.tools[0].outputSchema, { type: 'boolean' });
  assert.equal(next.evidence.availability_rechecked, false);
  const full = await discoverEditorCapabilitiesResponse({ evidence_id: first.evidence.id, detail: 'full' }, deps);
  const { evidence, ...original } = full;
  assert.deepEqual(original, source);
  assert.equal(evidence.sha256, createHash('sha256').update(JSON.stringify(original)).digest('hex'));
  assert.equal(evidence.bytes, Buffer.byteLength(JSON.stringify(original)));
  assert.equal(calls, 1);
});

test('retained evidence is caller scoped and unavailable evidence never triggers a native retry', async () => {
  const deps = { evidence: new Map(), discover: async () => source };
  const first = await runWithCaller({ uid: 'a', token: 'inert' }, () => discoverEditorCapabilitiesResponse({}, deps));
  await assert.rejects(runWithCaller({ uid: 'b', token: 'inert' }, () => discoverEditorCapabilitiesResponse({ evidence_id: first.evidence.id }, deps)), /unavailable/);
  await assert.rejects(discoverEditorCapabilitiesResponse({ evidence_id: '0'.repeat(64) }, deps), /unavailable/);
});

test('failed discovery keeps its error, connectivity and absent runtime acceptance visible', async () => {
  const failed = await discoverEditorCapabilitiesResponse({}, { evidence: new Map(), discover: async () => ({ ok: false,
    error: 'editor_discovery_failed', connectivity: { state: 'unreachable' }, catalog: { state: 'unavailable' }, runtimeAcceptance: 'not_witnessed' }) });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'editor_discovery_failed');
  assert.equal(failed.connectivity.state, 'unreachable');
  assert.equal(failed.catalog.total, 0);
  assert.equal(failed.runtimeAcceptance, 'not_witnessed');
});

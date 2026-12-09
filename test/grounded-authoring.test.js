import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildSceneGraph } from '../src/grounded-authoring.js';
const state = mkdtempSync(join(tmpdir(), 'grounded-authoring-')); const prior = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = state;
after(() => { if (prior === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = prior; rmSync(state, { recursive: true, force: true }); });
const args = { project_id: 'city', intent: 'a test entity', uefn_version: '43.00', spec: { entities: [{ name: 'Bounded' }] }, files: [{ path: 'a.verse', source: 'a := class {}' }] };
const identity = { instance: { processId: 42, projectName: 'City' }, serverInfo: { name: 'Epic' } };
const epic = () => ({ ...identity, url: 'http://127.0.0.1:8010/mcp', connect: async () => {} });
const project = { found: true, org_id: 'personal_owner', project: { canonical_id: 'city' } };
const context = { status: 'ready', project_id: 'city', org_id: 'personal_owner' };
test('cloud compiler failure stops Scene Graph placement before mutation', async () => {
  let changed = false;
  const result = await buildSceneGraph(args, { epic: epic(), hosted: { call: async name => name === 'project_identify' ? project : name === 'prepare_authoring_context' ? context : name === 'verify_verse_calls' ? { results: [] } : { passed: false, frontEndOnly: true } }, discover: async () => ({ ok: true, identity }), author: async () => { changed = true; } });
  assert.equal(result.state, 'compile_failed'); assert.equal(changed, false);
});
test('grounded Scene Graph loop returns native receipt and preserves runtime boundary', async () => {
  const calls = [];
  const result = await buildSceneGraph(args, { hosted: { call: async name => { calls.push(name); return name === 'project_identify' ? project : name === 'prepare_authoring_context' ? context : name === 'verify_verse_calls' ? { results: [] } : { passed: true, frontEndOnly: true }; } }, discover: async () => ({ ok: true, identity }), epic: epic(), author: async () => ({ ok: true, entities: ['Bounded'] }) });
  assert.deepEqual(calls, ['project_identify','prepare_authoring_context','verify_verse_calls','compile_check']); assert.equal(result.ok, true); assert.equal(result.runtime, 'NOT_WITNESSED');
});
test('stable mutation request replays its receipt without recompiling or placing twice', async () => {
  let placed = 0, compiled = 0;
  const deps = { epic: epic(), discover: async () => ({ ok: true, identity }), hosted: { call: async name => { if (name === 'project_identify') return project; if (name === 'prepare_authoring_context') return context; if (name === 'verify_verse_calls') return { results: [] }; compiled++; return { passed: true, frontEndOnly: true }; } }, author: async () => { placed++; return { ok: true }; } };
  const input = { ...args, request_id: randomUUID() };
  assert.equal((await buildSceneGraph(input, deps)).ok, true);
  assert.equal((await buildSceneGraph(input, deps)).replayed, true);
  assert.equal(placed, 1); assert.equal(compiled, 1);
});
test('cross-transport prefab operations are refused before any hosted or editor call', async () => {
  const result = await buildSceneGraph({ ...args, spec: { ...args.spec, prefab: { name: 'unsafe' } } }, { hosted: { call: async () => { throw new Error('must not call'); } } });
  assert.equal(result.state, 'unsupported_cross_transport_operation'); assert.equal(result.editor_mutated, false);
});

test('a UEFN editor that names FortniteGame binds the island from UEFN_PROJECT_PATH or the editor log', async () => {
  const { islandFromEditorLogs, namesBaseGame } = await import('../src/editor-execution-guard.js');
  assert.equal(namesBaseGame({ projectFile: 'C:/Program Files/Epic Games/Fortnite/FortniteGame/FortniteGame.uproject', projectName: 'FortniteGame' }), true);
  assert.equal(namesBaseGame({ projectFile: 'C:/Islands/Coast/Coast.uefnproject', projectName: 'Coast' }), false);
  const logs = {
    'new.log': "[2026.12.09-19.28.33:541][485]LogValkyrie: Opening project 'C:/Islands/Old/Old.uefnproject'\n[2026.12.09-19.30.00:000][1]LogValkyrie: Opening project 'C:/Islands/Coast/Coast.uefnproject'\n",
    'old.log': "LogValkyrie: Opening project 'C:/Islands/Stale/Stale.uefnproject'\n",
  };
  const found = islandFromEditorLogs({ candidates: () => [{ path: 'none.log' }, { path: 'new.log' }, { path: 'old.log' }], read: path => { if (!logs[path]) throw new Error('missing'); return logs[path]; } });
  assert.equal(found, 'C:/Islands/Coast/Coast.uefnproject');
  assert.equal(islandFromEditorLogs({ candidates: () => [], read: () => '' }), '');
});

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

test('a UEFN editor that names FortniteGame binds the island its own log proves', async () => {
  const { islandFromEditorLogs, islandsFromEditorLogs, namesBaseGame, provenEditorIsland, bindEditorProject, readLogHead } = await import('../src/editor-execution-guard.js');
  assert.equal(namesBaseGame({ projectFile: 'C:/Program Files/Epic Games/Fortnite/FortniteGame/FortniteGame.uproject', projectName: 'FortniteGame' }), true);
  assert.equal(namesBaseGame({ projectFile: 'C:/Islands/Coast/Coast.uefnproject', projectName: 'Coast' }), false);
  const logs = {
    'new.log': "[2026.12.09-19.28.33:541][485]LogValkyrie: Opening project 'C:/Islands/Old/Old.uefnproject'\n[2026.12.09-19.30.00:000][1]LogValkyrie: Opening project 'C:/Islands/Coast/Coast.uefnproject'\n",
    'old.log': "LogValkyrie: Opening project 'C:/Islands/Stale/Stale.uefnproject'\n",
  };
  const read = async path => { if (!logs[path]) throw new Error('missing'); return logs[path]; };
  const candidates = () => [{ path: 'none.log', mtime: 3_000_000 }, { path: 'new.log', mtime: 2_000_000 }, { path: 'old.log', mtime: 1_000_000 }];
  assert.equal(await islandFromEditorLogs({ candidates, read }), 'C:/Islands/Coast/Coast.uefnproject');
  assert.equal(await islandFromEditorLogs({ candidates: () => [], read }), '');
  const found = await islandsFromEditorLogs({ candidates, read });
  assert.deepEqual(found.map(l => l.island), ['C:/Islands/Coast/Coast.uefnproject', 'C:/Islands/Stale/Stale.uefnproject']);

  const instance = { processId: 77, projectName: 'FortniteGame' };
  const islands = async () => found;
  // Only logs written since this editor started count, so the stale log from another day is not a rival.
  assert.equal(await provenEditorIsland(instance, { env: {}, islands, started: async () => 1_500_000 }), 'C:/Islands/Coast/Coast.uefnproject');
  // Two logs written since this editor started name different islands: two editors are open.
  await assert.rejects(() => provenEditorIsland(instance, { env: {}, islands, started: async () => 500_000 }), /live_editor_project_ambiguous/);
  // Windows did not say when the editor started: every live log counts.
  await assert.rejects(() => provenEditorIsland(instance, { env: {}, islands, started: async () => null }), /live_editor_project_ambiguous/);
  // No log proves an island, whatever UEFN_PROJECT_PATH says.
  await assert.rejects(() => provenEditorIsland(instance, { env: { UEFN_PROJECT_PATH: 'C:/Islands/Coast/Coast.uefnproject' }, islands: async () => [], started: async () => 1_500_000 }), /live_editor_project_identity_required/);
  // UEFN_PROJECT_PATH naming another island is refused, not trusted.
  await assert.rejects(() => provenEditorIsland(instance, { env: { UEFN_PROJECT_PATH: 'C:/Islands/Other/Other.uefnproject' }, islands, started: async () => 1_500_000 }), /selected_project_does_not_match_live_editor/);
  assert.equal(await provenEditorIsland(instance, { env: { UEFN_PROJECT_PATH: 'c:\\islands\\coast\\Coast.uefnproject' }, islands, started: async () => 1_500_000 }), 'C:/Islands/Coast/Coast.uefnproject');

  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'uefn-log-head-'));
  try {
    // Binding reads the proven island's own project file, as on a real machine.
    const projectFile = join(dir, 'Coast', 'Coast.uefnproject');
    await mkdir(join(dir, 'Coast'));
    await writeFile(projectFile, '{}');
    const onDisk = async () => [{ path: 'new.log', mtime: 2_000_000, island: projectFile }, { path: 'old.log', mtime: 1_000_000, island: 'C:/Islands/Stale/Stale.uefnproject' }];
    const identified = [];
    const hosted = { call: async (_tool, args) => { identified.push(args.project); return { found: true, org_id: 'org', project: { canonical_id: 'p-coast' } }; } };
    const client = { instance: { processId: 77, projectName: 'FortniteGame', projectFile: 'C:/Fortnite/FortniteGame/FortniteGame.uproject' } };
    assert.deepEqual(await bindEditorProject(client, hosted, { project_id: 'Coast' }, { env: {}, islands: onDisk, started: async () => 1_500_000 }), { project_id: 'p-coast', org_id: 'org' });
    assert.equal(identified[0].name, 'Coast');
    await assert.rejects(() => bindEditorProject(client, hosted, { project_id: 'Coast' }, { env: {}, islands: onDisk, started: async () => 500_000 }), /live_editor_project_ambiguous/);
    assert.equal(identified.length, 1, 'an ambiguous editor is refused before any hosted call');

    // The head of a log is read, not the whole file.
    const file = join(dir, 'big.log');
    await writeFile(file, 'a'.repeat(64) + 'b'.repeat(64));
    assert.equal(await readLogHead(file, 64), 'a'.repeat(64));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

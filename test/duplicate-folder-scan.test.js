import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { findDuplicateFolderNames, buildListContentFolders, scanDuplicateFolderNames } from '../src/duplicate-folder-scan.js';

describe('findDuplicateFolderNames', () => {
  const folders = [
    '/MyProject/VIP', '/MyProject/VIP/Textures', '/MyProject/RankSystem', '/MyProject/RankSystem/Textures',
    '/MyProject/UI', '/MyProject/HUD/ui', '/MyProject/Meshes', '/MyProject/__ExternalActors__/A',
    '/MyProject/__ExternalActors__/B/A', '/Other/Textures', '/MyProject/VIP/Textures/',
  ];

  it('groups exact leaf names under the root only', () => {
    const r = findDuplicateFolderNames(folders, { root: '/MyProject' });
    assert.equal(r.duplicate_count, 2);
    const tex = r.duplicates.find((d) => d.name === 'Textures');
    assert.deepEqual(tex.paths, ['/MyProject/RankSystem/Textures', '/MyProject/VIP/Textures']);
    assert.equal(r.risk, 'ambiguous_identifier_possible');
    assert.equal(r.read_only, true);
  });

  it('reports case-only clashes separately', () => {
    const r = findDuplicateFolderNames(folders, { root: '/MyProject' });
    assert.deepEqual(r.case_only[0].names, ['UI', 'ui']);
    assert.ok(!r.duplicates.some((d) => d.name === 'UI'));
  });

  it('ignore list and clean project', () => {
    const r = findDuplicateFolderNames(folders, { root: '/MyProject', ignore: ['Textures', 'A'] });
    assert.equal(r.duplicate_count, 0);
    assert.equal(r.risk, 'none_found');
  });

  it('limit truncates', () => {
    const r = findDuplicateFolderNames(folders, { root: '/MyProject', limit: 1 });
    assert.equal(r.duplicates.length, 1);
    assert.equal(r.truncated, true);
  });

  it('limit truncates case-only groups', () => {
    const r = findDuplicateFolderNames([
      '/ExampleProject/A/Foo', '/ExampleProject/B/foo',
      '/ExampleProject/A/Bar', '/ExampleProject/B/bar',
    ], { root: '/ExampleProject', limit: 1 });
    assert.equal(r.duplicate_count, 0);
    assert.equal(r.case_only.length, 1);
    assert.equal(r.truncated, true);
  });
});

describe('buildListContentFolders', () => {
  it('is read-only and rejects bad roots', () => {
    const src = buildListContentFolders({ root: '/MyProject/' });
    assert.ok(src.includes('_root = "/MyProject"'));
    assert.ok(src.includes('get_sub_paths'));
    for (const bad of ['save_', 'delete_', 'rename_', 'load_asset']) assert.ok(!src.includes(bad), bad);
    assert.throws(() => buildListContentFolders({ root: 'C:/x' }));
    assert.throws(() => buildListContentFolders({ root: '/a/../b' }));
    assert.throws(() => buildListContentFolders({ root: '/a"b' }));
  });

  it('is valid Python', (t) => {
    let py;
    try { execFileSync('python3', ['--version']); py = 'python3'; } catch { t.skip('no python3'); return; }
    execFileSync(py, ['-c', 'import ast,sys; ast.parse(sys.stdin.read())'], { input: buildListContentFolders({}) });
  });
});

describe('scanDuplicateFolderNames', () => {
  it('groups editor output', async () => {
    const run = async () => ({ ok: true, result: { root: '/P', folders: ['/P/a/X', '/P/b/X'], source: 'asset_registry.get_sub_paths' } });
    const r = await scanDuplicateFolderNames({}, { run });
    assert.equal(r.ok, true);
    assert.equal(r.duplicates[0].name, 'X');
  });
  it('fails cleanly without a root', async () => {
    const r = await scanDuplicateFolderNames({}, { run: async () => ({ ok: true, result: { root: null, folders: [] } }) });
    assert.equal(r.ok, false);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import {
  buildListMaterialFunctionInstances,
  reportMaterialFunctionInstances,
  scanMaterialFunctionInstances,
} from '../src/material-function-instance-scan.js';

describe('reportMaterialFunctionInstances', () => {
  const assets = [
    { path: '/MyProject/Materials/MFI_Rock', class: 'MaterialFunctionInstance' },
    { path: '/MyProject/Materials/MFI_Rock', class: 'MaterialFunctionInstance' },
    { path: '/MyProject/Materials/MF_Rock', class: 'MaterialFunction' },
    { path: '/MyProject/Materials/MI_Rock', class: 'MaterialInstanceConstant' },
    { path: '/MyProject/Materials/MFI_Like', class: 'MaterialFunctionMaterialLayerInstance' },
    { path: '/Other/MFI_X', class: 'MaterialFunctionInstance' },
  ];

  it('lists only exact MaterialFunctionInstance under the root', () => {
    const r = reportMaterialFunctionInstances(assets, { root: '/MyProject' });
    assert.equal(r.count, 1);
    assert.deepEqual(r.assets.map((a) => a.path), ['/MyProject/Materials/MFI_Rock']);
    assert.equal(r.ticket, 'FORT-954202');
    assert.equal(r.risk, 'validation_failure_expected');
    assert.equal(r.read_only, true);
  });

  it('negatives: function, instance constant and layer instance are not flagged', () => {
    const r = reportMaterialFunctionInstances(assets.filter((a) => a.class !== 'MaterialFunctionInstance'), { root: '/MyProject' });
    assert.equal(r.count, 0);
    assert.equal(r.risk, 'none_found');
  });

  it('limit truncates', () => {
    const r = reportMaterialFunctionInstances([
      { path: '/P/a', class: 'MaterialFunctionInstance' }, { path: '/P/b', class: 'MaterialFunctionInstance' },
    ], { root: '/P', limit: 1 });
    assert.equal(r.assets.length, 1);
    assert.equal(r.truncated, true);
  });
});

describe('buildListMaterialFunctionInstances', () => {
  it('is read-only and rejects bad roots', () => {
    const src = buildListMaterialFunctionInstances({ root: '/MyProject/' });
    assert.ok(src.includes('_root = "/MyProject"'));
    assert.ok(src.includes('MaterialFunctionInstance'));
    for (const bad of ['save_', 'delete_', 'rename_', 'load_asset', 'duplicate_']) assert.ok(!src.includes(bad), bad);
    assert.throws(() => buildListMaterialFunctionInstances({ root: 'C:/x' }));
    assert.throws(() => buildListMaterialFunctionInstances({ root: '/a/../b' }));
  });

  it('is valid Python', (t) => {
    try { execFileSync('python3', ['--version']); } catch { t.skip('no python3'); return; }
    execFileSync('python3', ['-c', 'import ast,sys; ast.parse(sys.stdin.read())'], { input: buildListMaterialFunctionInstances({}) });
  });
});

describe('scanMaterialFunctionInstances', () => {
  it('reports editor output', async () => {
    const run = async () => ({ ok: true, result: { root: '/P', assets: [{ path: '/P/MFI', class: 'MaterialFunctionInstance' }], source: 'x' } });
    const r = await scanMaterialFunctionInstances({}, { run });
    assert.equal(r.ok, true);
    assert.equal(r.count, 1);
  });

  it('fails cleanly with no root or editor error', async () => {
    assert.equal((await scanMaterialFunctionInstances({}, { run: async () => ({ ok: true, result: { root: null } }) })).ok, false);
    assert.equal((await scanMaterialFunctionInstances({}, { run: async () => ({ ok: false, error: 'no editor' }) })).ok, false);
  });
});

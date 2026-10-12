import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import {
  VCOL_MATERIAL_RECIPE,
  buildConvertMeshToVcol,
  vcolConvertConfig,
} from '../src/vcol-convert.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function parseText(result) {
  const text = result.content?.find((c) => c.type === 'text')?.text;
  assert.ok(text, 'tool result missing text');
  return text;
}

describe('convert_mesh_to_vcol payload', () => {
  it('requires meshPath and destDir (unless dryRun)', () => {
    assert.throws(() => buildConvertMeshToVcol({}), /meshPath/);
    assert.throws(
      () => buildConvertMeshToVcol({ meshPath: '/Game/SM_Box' }),
      /destDir/,
    );
    const dry = buildConvertMeshToVcol({ meshPath: '/Game/SM_Box', dryRun: true });
    assert.match(dry, /CONFIG = /);
  });

  it('requires templateProp when wrapping a CreativeProp', () => {
    assert.throws(
      () => buildConvertMeshToVcol({
        meshPath: '/Game/SM_Box',
        destDir: '/Game/Vcol',
        makeCreativeProp: true,
      }),
      /templateProp/,
    );
  });

  it('injects CONFIG and the convert / CreativeProp / CPD helpers', () => {
    const py = buildConvertMeshToVcol({
      meshPath: '/Game/Pack/SM_Prop_ToolBox_01',
      destDir: '/Game/CustomProps/Vcol',
      familyMi: '/Game/Materials/MI_Vcol_Family',
      master: '/Game/Materials/MM_Vcol',
      makeCreativeProp: true,
      templateProp: '/Game/CustomProps/Prop_WateringCan01',
      creativePropDir: '/Game/CustomProps/Decorations',
      decorationsMeshDir: '/Game/CustomProps/Decorations/Meshes',
      replacePlaced: true,
      stampColors: true,
    });
    assert.match(py, /CONFIG = json.loads\(/);
    assert.match(py, /SM_Prop_ToolBox_01/);
    assert.match(py, /makeCreativeProp/);
    assert.match(py, /Prop_WateringCan01/);
    assert.match(py, /def convert_one\(/);
    assert.match(py, /def bind_creative_prop\(/);
    assert.match(py, /def stamp_original_look\(/);
    assert.match(py, /def replace_world_with_prop\(/);
    assert.match(py, /CP_BaseColor/);
    assert.match(py, /editor_only_set_instance_material_vector_parameter/);
    assert.match(py, /UseChannelMasks/);
  });

  it('documents the material recipe used by the CreativeProp', () => {
    assert.equal(VCOL_MATERIAL_RECIPE.switches.UseAlbedoTexture, false);
    assert.equal(VCOL_MATERIAL_RECIPE.switches.UseChannelMasks, true);
    assert.equal(VCOL_MATERIAL_RECIPE.cpd['0-3'], 'CP_BaseColor');
    assert.equal(VCOL_MATERIAL_RECIPE.cpd['4-7'], 'CP_PrimaryColor');
    assert.equal(VCOL_MATERIAL_RECIPE.cpd['32-35'], 'CP_SecondaryColor');
    assert.match(VCOL_MATERIAL_RECIPE.creativeProp, /BuildingProp/);
    assert.match(VCOL_MATERIAL_RECIPE.creativeProp, /A=1/);
    const cfg = vcolConvertConfig({ meshPath: '/Game/SM', stampColors: false });
    assert.equal(cfg.stampColors, false);
    assert.deepEqual(cfg.skipLabels, ['handle', 'utility']);
    assert.equal(cfg.windOnLeaves, false);
    assert.equal(vcolConvertConfig({ meshPath: '/Game/SM', windOnLeaves: true }).windOnLeaves, true);
    assert.match(VCOL_MATERIAL_RECIPE.vcol, /wind/);
    assert.doesNotMatch(VCOL_MATERIAL_RECIPE.graph, /COB/);
    assert.doesNotMatch(VCOL_MATERIAL_RECIPE.defaults, /COB/);
  });

  it('passes windOnLeaves into the editor payload and keeps the wind painters', () => {
    const py = buildConvertMeshToVcol({
      meshPath: '/Game/SM_Leaf',
      destDir: '/Game/Vcol',
      dryRun: true,
      windOnLeaves: true,
    });
    assert.match(py, /windOnLeaves\\":true/);
    assert.match(py, /def vertex_positions\(/);
    assert.match(py, /def connected_vert_islands\(/);
    assert.match(py, /def apply_plant_wind_alpha\(/);
    assert.match(py, /def apply_reed_wind_alpha\(/);
    assert.match(py, /def apply_wind_alpha\(/);
    assert.match(py, /out, stats = apply_plant_wind_alpha/);
    assert.doesNotMatch(py, /CityOfBrains/);
  });

  it('wires windPainter to the reed painter', () => {
    assert.equal(vcolConvertConfig({ meshPath: '/Game/SM' }).windPainter, 'plant');
    assert.equal(vcolConvertConfig({ meshPath: '/Game/SM', windPainter: 'reed' }).windPainter, 'reed');
    assert.equal(vcolConvertConfig({ meshPath: '/Game/SM', windPainter: 'bogus' }).windPainter, 'plant');
    const script = `
import json, pathlib
text = pathlib.Path("client/vcol_convert.py").read_text()
ns = {"status": {}}
exec(text[text.index("def vertex_positions"):text.index("def decide_mode")], ns)
positions = [(0,0,0),(1,0,0),(0,1,40),(5,0,70),(6,0,90),(5,1,100)]
tris = [(0,1,2),(3,4,5)]
vm = [(0.2,0.2,0.2,0)]*3 + [(0.1,0.6,0.1,0)]*3
out = {}
for p in ("plant", "reed", "auto"):
    ns["WIND_PAINTER"] = p
    ns["apply_wind_alpha"](vm, tris, positions, None)
    out[p] = [ns["status"]["wind_alpha"]["painter"], ns["status"]["wind_alpha"]["method"]]
print(json.dumps(out))
`;
    const run = spawnSync('python3', ['-c', script], { encoding: 'utf8', cwd: ROOT });
    assert.equal(run.status, 0, run.stderr);
    const got = JSON.parse(run.stdout);
    assert.equal(got.plant[1], 'plant-ramp-fruit');
    assert.match(got.reed[1], /^reed-/);
    assert.equal(got.auto[0], 'auto');
  });

  it('keeps the plant and reed wind-alpha numbers from the source branch', () => {
    const script = `
import json, pathlib
text = pathlib.Path("client/vcol_convert.py").read_text()
start = text.index("def vertex_positions")
end = text.index("def decide_mode")
ns = {"status": {}}
exec(text[start:end], ns)
positions = [(0,0,0),(1,0,0),(0,1,40),(5,0,70),(6,0,90),(5,1,100)]
tris = [(0,1,2),(3,4,5)]
vert_mask = [(0.2,0.2,0.2,0),(0.2,0.2,0.2,0),(0.2,0.2,0.2,0),(0.1,0.6,0.1,0),(0.1,0.6,0.1,0),(0.1,0.6,0.1,0)]
atlas = [(0.15,0.12,0.10,1),(0.15,0.12,0.10,1),(0.15,0.12,0.10,1),(0.1,0.5,0.1,1),(0.1,0.5,0.1,1),(0.1,0.5,0.1,1)]
plant, plant_stats = ns["apply_plant_wind_alpha"](vert_mask, tris, positions, atlas)
reed, reed_stats = ns["apply_reed_wind_alpha"](vert_mask, positions)
single, single_stats = ns["apply_reed_wind_alpha"]([(0.2,0.5,0.1,0)]*6, positions)
none_pos = ns["apply_wind_alpha"](vert_mask, tris, None, atlas)
print(json.dumps({
  "plant": [c[3] for c in plant],
  "plant_method": plant_stats["method"],
  "plant_leaf_max": plant_stats["leaf_max"],
  "plant_trunk_max": plant_stats["trunk_max"],
  "reed": [c[3] for c in reed],
  "reed_method": reed_stats["method"],
  "single": [c[3] for c in single],
  "single_method": single_stats["method"],
  "dispatch": none_pos[0][3],
  "dispatch_method": ns["status"]["wind_alpha"]["method"],
}))
`;
    const run = spawnSync('python3', ['-c', script], { encoding: 'utf8', cwd: ROOT });
    assert.equal(run.status, 0, run.stderr);
    const got = JSON.parse(run.stdout);
    const near = (actual, expected) => {
      assert.equal(actual.length, expected.length);
      for (let i = 0; i < actual.length; i += 1) {
        assert.ok(Math.abs(actual[i] - expected[i]) < 1e-9, `${actual[i]} != ${expected[i]}`);
      }
    };
    near(got.plant, [0, 0, 0.064, 0.7, 0.81, 1]);
    assert.equal(got.plant_method, 'plant-ramp-fruit');
    assert.equal(got.plant_leaf_max, 0.05);
    assert.equal(got.plant_trunk_max, 0.4);
    near(got.reed, [0, 0, 0, 1, 1, 1]);
    assert.equal(got.reed_method, 'reed-blade0-stalk-ramp-cattail1');
    near(got.single, [0, 0, 0, 0.05 / 0.35, 0.25 / 0.35, 1]);
    assert.equal(got.single_method, 'reed-height-top');
    assert.equal(got.dispatch, 0);
    assert.equal(got.dispatch_method, 'no-positions');
  });

  it('ships client/vcol_convert.py next to the relay', () => {
    const src = readFileSync(join(ROOT, 'client', 'vcol_convert.py'), 'utf8');
    assert.match(src, /def bind_creative_prop\(/);
    assert.match(src, /def material_recipe\(/);
    assert.match(src, /MAKE_CREATIVE_PROP/);
  });
});

describe('convert_mesh_to_vcol toolset', () => {
  it('registers when toolsets=all and describes CreativeProp + CPD', async () => {
    const server = createUeFnMcpServer({ toolsets: 'all' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'vcol-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'convert_mesh_to_vcol');
    assert.ok(tool, 'convert_mesh_to_vcol missing from all-tool dump');
    assert.match(tool.description, /CreativeProp/);
    assert.match(tool.description, /CP_\*/);
    assert.match(tool.description, /family MI/);
    assert.match(tool.description, /windOnLeaves/);
    const wind = tool.inputSchema?.properties?.windOnLeaves;
    assert.ok(wind, 'convert_mesh_to_vcol must accept windOnLeaves');
    assert.equal(wind.type, 'boolean');
  });
});

describe('optional flat texel-region plan', () => {
  it('keeps legacy callers unchanged and forwards an explicit plan', () => {
    assert.equal(vcolConvertConfig({}).flatRegionPlan, null);
    const plan = { lods: [], source_uv0: [] };
    assert.deepEqual(vcolConvertConfig({ flatRegionPlan: plan }).flatRegionPlan, plan);
    const payload = buildConvertMeshToVcol({ meshPath: '/Game/SM', dryRun: true, flatRegionPlan: plan });
    assert.match(payload, /def apply_flat_region_plan/);
    assert.match(payload, /source UV pin drift/);
  });
});

describe('flat-region planner input export', () => {
  it('exportFlatRegionInput is export-only and needs no destDir', () => {
    const cfg = vcolConvertConfig({ meshPath: '/Game/SM', exportFlatRegionInput: 'C:/tmp/flat' });
    assert.equal(cfg.dryRun, true);
    assert.equal(cfg.exportFlatRegionInput, 'C:/tmp/flat');
    const payload = buildConvertMeshToVcol({ meshPath: '/Game/SM', exportFlatRegionInput: 'C:/tmp/flat' });
    assert.match(payload, /def export_flat_region_input/);
    assert.match(payload, /TextureExporterPNG/);
    assert.equal(vcolConvertConfig({}).exportFlatRegionInput, '');
  });
  it('rejects export and plan in one call', () => {
    assert.throws(() => buildConvertMeshToVcol({ meshPath: '/Game/SM', exportFlatRegionInput: 'x', flatRegionPlan: {} }), /separate steps/);
  });
});

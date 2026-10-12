import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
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
      familyMi: '/Game/MaterialLibrary/MI_COB_Vcol_FarmTools',
      master: '/Game/MaterialLibrary/MM_COB_VcolCPD',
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

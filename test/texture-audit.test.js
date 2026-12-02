// audit_textures: rules run on mocked editor payloads. A Python mock of the
// unreal module executes the generated relay snippets. No live UEFN editor.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  FINDING_FIX,
  auditTextures,
  buildAuditTexturesFix,
  buildAuditTexturesRead,
  evaluateTextureAudit,
  planTextureFixes,
  textureAuditLimits,
} from '../src/texture-audit.js';

const COMPRESSION_CODES = [
  'ui_over_max',
  'cooked_over_max',
  'never_stream',
  'no_mipmaps',
  'wrong_compression',
  'uncompressed',
  'srgb_on_data',
];
const PACKING_CODES = [
  'source_over_4096',
  'not_power_of_two',
  'duplicate_size_name',
  'load_failed',
  'missing_dimensions',
];

function codes(asset) {
  return asset.findings.map((finding) => finding.code);
}

function asset(report, name) {
  const found = report.assets.find((row) => row.name === name);
  assert.ok(found, `missing ${name}`);
  return found;
}

function tex(overrides = {}) {
  return {
    name: 'T_Color',
    path: '/Project/T_Color',
    class: 'Texture2D',
    width: 1024,
    height: 1024,
    lod_bias: 0,
    max_texture_size: 0,
    power_of_two_mode: 'NONE',
    never_stream: false,
    virtual_texture_streaming: false,
    srgb: true,
    compression_settings: 'TC_Default',
    mip_gen_settings: 'TMGS_FromTextureGroup',
    lod_group: 'TEXTUREGROUP_World',
    ...overrides,
  };
}

function runPython(code, { world = '/Project/Maps/Main.Main', assets = [] } = {}) {
  const packed = JSON.stringify(assets);
  const mock = `
import sys, types, json
u = types.ModuleType("unreal")
u.Object = type("Object", (), {})
u.Vector = type("Vector", (), {})
u.Rotator = type("Rotator", (), {})
u.Name = str
u.Text = str
u.Array = list
u.Actor = type("Actor", (), {})
u.ActorComponent = type("ActorComponent", (), {})
u.EditorActorSubsystem = type("EditorActorSubsystem", (), {})
u.GameplayStatics = types.SimpleNamespace(get_all_actors_of_class=lambda *a, **k: [])
class _World:
    def get_path_name(self):
        return ${JSON.stringify(world || '')}
    def get_name(self):
        return "Main"
u.EditorLevelLibrary = types.SimpleNamespace(
    get_editor_world=lambda: ${world ? '_World()' : 'None'},
)
u.get_editor_subsystem = lambda cls: types.SimpleNamespace(get_all_level_actors=lambda: [])
ASSETS = json.loads(${JSON.stringify(packed)})
class _AD:
    def __init__(self, row):
        self.asset_name = row["name"]
        self.package_name = row["path"]
        self.asset_class_path = types.SimpleNamespace(asset_name=row["class"])
        self.row = row
    def get_tag_value(self, tag):
        return self.row.get("dimensions") if tag == "Dimensions" else None
class _Tex:
    def __init__(self, row):
        self.row = row
        self.sets = []
    def blueprint_get_size_x(self):
        return self.row.get("blueprint_w", 1)
    def blueprint_get_size_y(self):
        return self.row.get("blueprint_h", 1)
    def get_editor_property(self, name):
        props = self.row.get("props") or {}
        if name not in props:
            raise AttributeError(name)
        return props[name]
    def set_editor_property(self, name, value):
        if not isinstance(value, (bool, int, float, str)):
            value = str(value)
        self.sets.append([name, value])
        self.row.setdefault("props", {})[name] = value
TEX = {}
ADS = []
for row in ASSETS:
    ADS.append(_AD(row))
    TEX[row["path"]] = _Tex(row)
class _Reg:
    def get_assets_by_path(self, root, recursive=True):
        prefix = root.rstrip("/") + "/"
        return [ad for ad in ADS if str(ad.package_name).startswith(prefix) or str(ad.package_name) == root.rstrip("/")]
u.AssetRegistryHelpers = types.SimpleNamespace(get_asset_registry=lambda: _Reg())
SAVED = []
class _Lib:
    @staticmethod
    def load_asset(path):
        return TEX.get(str(path))
    @staticmethod
    def save_asset(path):
        SAVED.append(str(path))
        return True
u.EditorAssetLibrary = _Lib
class _Enum:
    TC_NORMALMAP = "TC_NORMALMAP"
    TC_MASKS = "TC_MASKS"
    TMGS_FROM_TEXTURE_GROUP = "TMGS_FROM_TEXTURE_GROUP"
    PAD_TO_POWER_OF_TWO = "PAD_TO_POWER_OF_TWO"
u.TextureCompressionSettings = _Enum
u.TextureMipGenSettings = _Enum
u.TexturePowerOfTwoSetting = _Enum
class _Tx:
    def __init__(self, name):
        self.name = name
    def __enter__(self):
        return self
    def __exit__(self, *args):
        return False
u.ScopedEditorTransaction = _Tx
u.ARFilter = lambda **kwargs: kwargs
sys.modules["unreal"] = u
`;
  const executed = spawnSync('python3', ['-c', 'import sys; exec(sys.stdin.read())'], {
    input: `${mock}\n${code}\nimport json\nprint("RESULT:"+json.dumps(RESULT))\nprint("SAVED:"+json.dumps(SAVED))\nprint("SETS:"+json.dumps({path: tex.sets for path, tex in TEX.items()}))\n`,
    encoding: 'utf8',
  });
  assert.equal(executed.status, 0, `${executed.stderr}\n${executed.stdout}`);
  const lines = executed.stdout.trim().split('\n');
  const read = (prefix) => JSON.parse(lines.find((line) => line.startsWith(prefix)).slice(prefix.length));
  return { result: read('RESULT:'), saved: read('SAVED:'), sets: read('SETS:') };
}

describe('texture audit rules', () => {
  it('uses the hosted skill thresholds, with a configurable cooked max', () => {
    assert.deepEqual(textureAuditLimits(undefined), {
      maxSize: 2048,
      cubeMaxSize: 1024,
      sourceMax: 4096,
      autoPassTexels: 1024 * 1024,
    });
    assert.equal(textureAuditLimits(512).cubeMaxSize, 512);
    assert.equal(textureAuditLimits(4096).maxSize, 4096);
    assert.equal(textureAuditLimits(4096).cubeMaxSize, 1024);
    assert.equal(textureAuditLimits(9000).maxSize, 8192);
  });

  it('flags Epic size, power-of-two, streaming, and mip problems and skips the automatic pass', () => {
    const report = evaluateTextureAudit({
      path: '/Project/',
      textures: [
        tex({ name: 'T_Huge', path: '/Project/T_Huge', width: 8192, height: 8192 }),
        tex({ name: 'T_Source', path: '/Project/T_Source', width: 8192, height: 8192, lod_bias: 2 }),
        tex({ name: 'T_Odd', path: '/Project/T_Odd', width: 1536, height: 1024 }),
        tex({
          name: 'T_Padded',
          path: '/Project/T_Padded',
          width: 1536,
          height: 1024,
          power_of_two_mode: 'PadToPowerOfTwo',
        }),
        tex({ name: 'T_Stuck', path: '/Project/T_Stuck', never_stream: true, mip_gen_settings: 'TMGS_NoMipmaps' }),
        tex({
          name: 'T_Small',
          path: '/Project/T_Small',
          width: 300,
          height: 200,
          never_stream: true,
          mip_gen_settings: 'TMGS_NoMipmaps',
        }),
        tex({ name: 'T_JustUnder', path: '/Project/T_JustUnder', width: 1024, height: 1023, never_stream: true }),
        tex({
          name: 'T_UI',
          path: '/Project/T_UI',
          width: 4096,
          height: 128,
          lod_group: 'TEXTUREGROUP_UI',
          never_stream: true,
          mip_gen_settings: 'TMGS_NoMipmaps',
        }),
        tex({ name: 'T_Cube', path: '/Project/T_Cube', class: 'TextureCube', width: 2048, height: 2048, srgb: false }),
        tex({ name: 'T_Ok', path: '/Project/T_Ok', width: 1024, height: 1024 }),
      ],
    });

    assert.deepEqual(codes(asset(report, 'T_Huge')), ['source_over_4096', 'cooked_over_max']);
    assert.equal(asset(report, 'T_Huge').findings[1].message, 'cooked ~8192x8192 > 2048');
    assert.deepEqual(codes(asset(report, 'T_Source')), ['source_over_4096']);
    assert.equal(asset(report, 'T_Source').cooked_width, 2048);
    assert.deepEqual(codes(asset(report, 'T_Odd')), ['not_power_of_two']);
    assert.equal(asset(report, 'T_Odd').findings[0].message, 'not power of two');
    assert.equal(asset(report, 'T_Odd').power_of_two, false);
    assert.deepEqual(codes(asset(report, 'T_Padded')), []);
    assert.equal(asset(report, 'T_Padded').padded_to_power_of_two, true);
    assert.deepEqual(codes(asset(report, 'T_Stuck')), ['never_stream', 'no_mipmaps']);
    assert.equal(asset(report, 'T_Stuck').findings[0].message, 'Never Stream on');
    assert.equal(asset(report, 'T_Stuck').findings[1].message, 'NoMipmaps');
    assert.deepEqual(codes(asset(report, 'T_Small')), []);
    assert.deepEqual(codes(asset(report, 'T_JustUnder')), []);
    assert.deepEqual(codes(asset(report, 'T_UI')), ['ui_over_max']);
    assert.equal(asset(report, 'T_UI').findings[0].message, 'UI > 2048');
    assert.deepEqual(codes(asset(report, 'T_Cube')), ['cooked_over_max']);
    assert.equal(asset(report, 'T_Cube').findings[0].message, 'cooked ~2048x2048 > 1024');
    assert.deepEqual(codes(asset(report, 'T_Ok')), []);
    assert.equal(report.passed, false);
    assert.equal(report.summary.passed, false);
    assert.equal(report.read_only, true);
    assert.equal(report.fix, false);
  });

  it('honors maxSize for 2D and UI, and keeps the cubemap cap at 1024', () => {
    const loose = evaluateTextureAudit({
      textures: [
        tex({ name: 'T_2D', width: 2048, height: 2048 }),
        tex({ name: 'T_Cube', class: 'TextureCube', width: 2048, height: 2048, srgb: false }),
      ],
    }, { maxSize: 4096 });
    assert.deepEqual(codes(asset(loose, 'T_2D')), []);
    assert.deepEqual(codes(asset(loose, 'T_Cube')), ['cooked_over_max']);

    const tight = evaluateTextureAudit({
      textures: [tex({ name: 'T_UI', width: 1024, height: 1024, lod_group: 'TEXTUREGROUP_UI' })],
    }, { maxSize: 512 });
    assert.equal(asset(tight, 'T_UI').findings[0].message, 'UI > 512');
  });

  it('flags normal-map and mask compression, sRGB on data textures, and reports virtual textures', () => {
    const report = evaluateTextureAudit({
      textures: [
        tex({
          name: 'T_Rock_N',
          path: '/Project/T_Rock_N',
          width: 512,
          height: 512,
          srgb: true,
          compression_settings: 'TC_Default',
          virtual_texture_streaming: true,
        }),
        tex({
          name: 'T_Rock_M',
          path: '/Project/T_Rock_M',
          width: 512,
          height: 512,
          srgb: true,
          compression_settings: 'TC_HDR',
        }),
        tex({
          name: 'T_Rock_ORM',
          path: '/Project/T_Rock_ORM',
          width: 512,
          height: 512,
          srgb: false,
          compression_settings: 'TC_Masks',
        }),
        tex({
          name: 'T_Color_HDR',
          path: '/Project/T_Color_HDR',
          width: 512,
          height: 512,
          srgb: false,
          compression_settings: 'TC_HDR',
        }),
        tex({
          name: 'T_Data',
          path: '/Project/T_Data',
          width: 256,
          height: 256,
          srgb: true,
          compression_settings: 'TC_Grayscale',
        }),
      ],
    });

    const normal = asset(report, 'T_Rock_N');
    assert.deepEqual(codes(normal), ['wrong_compression', 'srgb_on_data']);
    assert.equal(normal.virtual_texture_streaming, true);
    assert.equal(normal.role, 'normal');
    assert.equal(normal.compression_kind, 'default');
    assert.match(normal.findings[0].message, /Normalmap/);
    assert.equal(normal.findings[1].message, 'sRGB on a data texture');

    const mask = asset(report, 'T_Rock_M');
    assert.deepEqual(codes(mask), ['wrong_compression', 'uncompressed', 'srgb_on_data']);
    assert.equal(mask.role, 'mask');
    assert.deepEqual(codes(asset(report, 'T_Rock_ORM')), []);
    assert.deepEqual(codes(asset(report, 'T_Color_HDR')), []);
    assert.deepEqual(codes(asset(report, 'T_Data')), ['srgb_on_data']);
  });

  it('estimates resident memory and sums non-streaming textures', () => {
    const report = evaluateTextureAudit({
      textures: [
        tex({ name: 'T_Stream', width: 2048, height: 2048, never_stream: false }),
        tex({ name: 'T_Resident', width: 1024, height: 1024, never_stream: true, compression_settings: 'TC_Grayscale', srgb: false }),
      ],
    });
    const stream = asset(report, 'T_Stream');
    assert.equal(stream.approx_resource_bytes, Math.round(2048 * 2048 * 4 / 3));
    assert.equal(stream.approx_resident_bytes, 2048 * 2048);
    const resident = asset(report, 'T_Resident');
    const top = (1024 * 1024) / 2;
    assert.equal(resident.approx_resource_bytes, Math.round(top * 4 / 3));
    assert.equal(resident.approx_resident_bytes, resident.approx_resource_bytes);
    assert.equal(report.summary.non_streaming_bytes, resident.approx_resource_bytes);
  });

  it('duplicates match on name and size together', () => {
    const report = evaluateTextureAudit({
      textures: [
        tex({ name: 'T_Rock_D', path: '/Project/A', width: 512, height: 512 }),
        tex({ name: 't_rock_d', path: '/Project/B', width: 512, height: 512 }),
        tex({ name: 'T_Rock_D', path: '/Project/C', width: 256, height: 256 }),
        tex({ name: 'T_Other', path: '/Project/D', width: 512, height: 512 }),
      ],
    });
    assert.equal(report.summary.duplicate_groups, 1);
    assert.deepEqual(codes(asset(report, 'T_Other')), []);
    const dup = report.assets.filter((row) => codes(row).includes('duplicate_size_name'));
    assert.equal(dup.length, 2);
    assert.deepEqual(dup[0].findings[0].matches, ['/Project/B']);
    assert.equal(dup[0].findings[0].message, 'duplicate name and size');
    assert.equal(report.assets.find((row) => row.path === '/Project/C').findings.length, 0);
  });

  it('maps every finding code to the hosted fix skill', () => {
    assert.deepEqual(
      Object.keys(FINDING_FIX).sort(),
      [...COMPRESSION_CODES, ...PACKING_CODES].sort(),
    );
    for (const code of COMPRESSION_CODES) {
      assert.equal(FINDING_FIX[code].fix_skill, 'uefn-texture-compression');
      assert.match(FINDING_FIX[code].hint, /get_skill\('uefn-texture-compression'\)/);
      assert.match(FINDING_FIX[code].hint, new RegExp(code));
    }
    for (const code of PACKING_CODES) {
      assert.equal(FINDING_FIX[code].fix_skill, 'uefn-texture-channel-packing');
      assert.match(FINDING_FIX[code].hint, /get_skill\('uefn-texture-channel-packing'\)/);
      assert.match(FINDING_FIX[code].hint, new RegExp(code));
    }
    const report = evaluateTextureAudit({
      textures: [
        tex({
          name: 'T_Rock_N',
          path: '/Project/T_Rock_N',
          width: 8192,
          height: 1536,
          srgb: true,
          compression_settings: 'TC_HDR',
          never_stream: true,
          mip_gen_settings: 'TMGS_NoMipmaps',
        }),
        tex({
          name: 'T_UI',
          path: '/Project/T_UI',
          width: 4096,
          height: 4096,
          lod_group: 'TEXTUREGROUP_UI',
        }),
        tex({ name: 'T_Dup', path: '/Project/DupA', width: 128, height: 128 }),
        tex({ name: 'T_Dup', path: '/Project/DupB', width: 128, height: 128 }),
        tex({ name: 'T_Missing', path: '/Project/T_Missing', width: 0, height: 0, srgb: false }),
        { name: 'T_Load', path: '/Project/T_Load', class: 'Texture2D', error: 'load failed' },
      ],
    });
    const seen = new Map();
    for (const row of report.assets) {
      for (const item of row.findings) {
        seen.set(item.code, item);
        assert.equal(item.code in FINDING_FIX, true);
        assert.equal(item.fix_skill, FINDING_FIX[item.code].fix_skill);
        assert.equal(item.hint, FINDING_FIX[item.code].hint);
        assert.doesNotMatch(`${item.hint} ${item.message}`, /ask the user|tell the user|wait for the user/i);
      }
    }
    for (const code of Object.keys(FINDING_FIX)) assert.equal(seen.has(code), true, code);
    assert.equal(seen.get('wrong_compression').message, 'normal map compression should be Normalmap');
    assert.equal(seen.get('not_power_of_two').message, 'not power of two');
    assert.equal(seen.get('source_over_4096').message, 'source > 4096');
  });

  it('points the tool and the stub at the three hosted skills', () => {
    const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
    const toolAt = server.indexOf("server.tool(\n  'audit_textures'");
    const tool = server.slice(toolAt, toolAt + 2200);
    const stub = readFileSync(new URL('../skills/uefn-asset-validation/SKILL.md', import.meta.url), 'utf8');
    const plugin = readFileSync(new URL('../plugins/uefnmcp/skills/uefn-asset-validation/SKILL.md', import.meta.url), 'utf8');
    assert.equal(plugin, stub);
    for (const text of [tool, stub]) {
      assert.match(text, /uefn-asset-validation/);
      assert.match(text, /uefn-texture-compression/);
      assert.match(text, /uefn-texture-channel-packing/);
      assert.match(text, /BC7/);
      assert.match(text, /BC4/);
      assert.match(text, /BC5/);
      assert.match(text, /channel packing/i);
      assert.match(text, /alpha/i);
      assert.match(text, /single channel/i);
      assert.match(text, /atlas/);
      assert.match(text, /image edits/i);
      assert.doesNotMatch(text, /ask the user|tell the user|wait for the user/i);
    }
    assert.match(stub, /get_skill\('uefn-asset-validation'\)/);
    assert.match(stub, /get_skill\('uefn-texture-compression'\)/);
    assert.match(stub, /get_skill\('uefn-texture-channel-packing'\)/);
    assert.match(stub, /audit_textures/);
    assert.match(stub, /audit-textures/);
    assert.ok(stub.split('\n').length < 30);
  });

  it('plans settings fixes only, and leaves source size and duplicates alone', () => {
    const report = evaluateTextureAudit({
      textures: [
        tex({ name: 'T_SourceOnly', path: '/Project/Source', width: 5000, height: 100 }),
        tex({ name: 'T_Big', path: '/Project/Big', width: 8192, height: 8192 }),
        tex({ name: 'T_UI', path: '/Project/UI', width: 4096, height: 4096, lod_group: 'TEXTUREGROUP_UI' }),
        tex({
          name: 'T_Rock_N',
          path: '/Project/N',
          width: 1024,
          height: 1536,
          srgb: true,
          compression_settings: 'TC_Default',
          never_stream: true,
          mip_gen_settings: 'TMGS_NoMipmaps',
        }),
        tex({ name: 'T_Dup', path: '/Project/DupA', width: 512, height: 512 }),
        tex({ name: 'T_Dup', path: '/Project/DupB', width: 512, height: 512 }),
      ],
    });
    const edits = planTextureFixes(report.assets);
    const byPath = Object.fromEntries(edits.map((edit) => [edit.path, edit]));
    assert.equal(byPath['/Project/Source'], undefined);
    assert.equal(byPath['/Project/Big'].changes.lod_bias, 2);
    assert.equal(byPath['/Project/Big'].changes.max_texture_size, undefined);
    assert.deepEqual(byPath['/Project/UI'].changes, { max_texture_size: 2048 });
    assert.equal(byPath['/Project/DupA'], undefined);
    assert.deepEqual(byPath['/Project/N'].changes, {
      never_stream: false,
      mip_gen_settings: 'TMGS_FromTextureGroup',
      power_of_two_mode: 'PadToPowerOfTwo',
      srgb: false,
      compression_settings: 'TC_Normalmap',
    });
    const blob = JSON.stringify(edits);
    assert.doesNotMatch(blob, /delete|resize|reimport/i);
  });
});

describe('audit_textures editor snippets', () => {
  const rows = [
    {
      name: 'T_Rock_N',
      path: '/Project/T_Rock_N',
      class: 'Texture2D',
      dimensions: '2048x1024',
      blueprint_w: 4,
      blueprint_h: 4,
      props: {
        lod_bias: 0,
        max_texture_size: 0,
        power_of_two_mode: 'NONE',
        never_stream: true,
        virtual_texture_streaming: false,
        srgb: true,
        compression_settings: 'TC_Default',
        mip_gen_settings: 'TMGS_NoMipmaps',
        lod_group: 'TEXTUREGROUP_World',
      },
    },
    {
      name: 'T_Mesh',
      path: '/Project/T_Mesh',
      class: 'StaticMesh',
      props: {},
    },
    {
      name: 'T_Other',
      path: '/Fortnite/T_Other',
      class: 'Texture2D',
      dimensions: '64x64',
      props: {
        lod_bias: 0,
        max_texture_size: 0,
        power_of_two_mode: 'NONE',
        never_stream: false,
        virtual_texture_streaming: false,
        srgb: true,
        compression_settings: 'TC_Default',
        mip_gen_settings: 'TMGS_FromTextureGroup',
        lod_group: 'TEXTUREGROUP_World',
      },
    },
    {
      name: 'T_UI',
      path: '/Project/T_UI',
      class: 'Texture2D',
      dimensions: '32x32',
      props: {
        lod_bias: 0,
        max_texture_size: 0,
        power_of_two_mode: 'NONE',
        never_stream: false,
        virtual_texture_streaming: true,
        srgb: true,
        compression_settings: 'TC_Default',
        mip_gen_settings: 'TMGS_FromTextureGroup',
        lod_group: 'TEXTUREGROUP_UI',
      },
    },
  ];

  it('reads project textures from a mocked editor and does not write', () => {
    const code = buildAuditTexturesRead({ path: '', limit: 50 });
    assert.doesNotMatch(code, /set_editor_property|save_asset|delete_asset/);
    assert.match(code, /Texture2D/);
    assert.match(code, /TextureCube/);
    assert.match(code, /virtual_texture_streaming/);
    assert.match(code, /compression_settings/);
    const ran = runPython(code, { assets: rows });
    assert.equal(ran.result.path, '/Project/');
    assert.equal(ran.result.truncated, false);
    assert.deepEqual(ran.result.textures.map((row) => row.name), ['T_Rock_N', 'T_UI']);
    const rock = ran.result.textures[0];
    assert.equal(rock.width, 2048);
    assert.equal(rock.height, 1024);
    assert.equal(rock.never_stream, true);
    assert.equal(rock.srgb, true);
    assert.equal(rock.virtual_texture_streaming, false);
    assert.equal(ran.saved.length, 0);
    const report = evaluateTextureAudit(ran.result);
    assert.ok(codes(asset(report, 'T_Rock_N')).includes('never_stream'));
    assert.ok(codes(asset(report, 'T_Rock_N')).includes('no_mipmaps'));
    assert.ok(codes(asset(report, 'T_Rock_N')).includes('srgb_on_data'));
    assert.deepEqual(codes(asset(report, 'T_UI')), []);
  });

  it('stops at the texture limit and quotes the package path', () => {
    const many = [1, 2, 3].map((n) => ({
      name: `T_${n}`,
      path: `/Project/T_${n}`,
      class: 'Texture2D',
      dimensions: '64x64',
      props: {
        lod_bias: 0,
        max_texture_size: 0,
        power_of_two_mode: 'NONE',
        never_stream: false,
        virtual_texture_streaming: false,
        srgb: true,
        compression_settings: 'TC_Default',
        mip_gen_settings: 'TMGS_FromTextureGroup',
        lod_group: 'TEXTUREGROUP_World',
      },
    }));
    const limited = runPython(buildAuditTexturesRead({ path: '/Project', limit: 2 }), { assets: many });
    assert.equal(limited.result.scanned, 2);
    assert.equal(limited.result.truncated, true);

    const hostile = '"); raise SystemExit("injected")';
    const quoted = runPython(buildAuditTexturesRead({ path: hostile }), { assets: many, world: '' });
    assert.equal(quoted.result.path, `/${hostile}`);
    assert.equal(quoted.result.textures.length, 0);
  });

  it('returns an error when no project content root can be read', () => {
    const ran = runPython(buildAuditTexturesRead({ path: '' }), { world: '', assets: [] });
    assert.match(ran.result.error, /No content path/);
    assert.equal(ran.saved.length, 0);
  });

  it('applies an explicit fix on the mock and leaves the read path unchanged', () => {
    const fix = buildAuditTexturesFix([{
      path: '/Project/T_Rock_N',
      reasons: ['never_stream', 'srgb_on_data', 'wrong_compression', 'no_mipmaps', 'not_power_of_two'],
      changes: {
        never_stream: false,
        srgb: false,
        compression_settings: 'TC_Normalmap',
        mip_gen_settings: 'TMGS_FromTextureGroup',
        power_of_two_mode: 'PadToPowerOfTwo',
        lod_bias: 1,
        ignored: 'nope',
      },
    }]);
    assert.match(fix, /set_editor_property/);
    assert.match(fix, /ScopedEditorTransaction/);
    assert.doesNotMatch(fix, /delete_asset|resize/);
    const ran = runPython(fix, { assets: rows });
    assert.equal(ran.result.ok, true);
    assert.deepEqual(ran.saved, ['/Project/T_Rock_N']);
    const sets = Object.fromEntries(ran.sets['/Project/T_Rock_N']);
    assert.equal(sets.never_stream, false);
    assert.equal(sets.srgb, false);
    assert.equal(sets.compression_settings, 'TC_NORMALMAP');
    assert.equal(sets.mip_gen_settings, 'TMGS_FROM_TEXTURE_GROUP');
    assert.equal(sets.power_of_two_mode, 'PAD_TO_POWER_OF_TWO');
    assert.equal(sets.lod_bias, 1);
    assert.equal(sets.ignored, undefined);
    assert.equal(ran.sets['/Project/T_UI'].length, 0);
  });
});

describe('auditTextures handler', () => {
  const payload = {
    ok: true,
    path: '/Project/',
    scanned: 1,
    truncated: false,
    limit: 2000,
    textures: [tex({
      name: 'T_Rock_N',
      path: '/Project/T_Rock_N',
      width: 1024,
      height: 1024,
      srgb: true,
      compression_settings: 'TC_Default',
      never_stream: true,
    })],
  };

  it('stays read-only unless fix is exactly true', async () => {
    const calls = [];
    const run = async (code) => {
      calls.push(code);
      return { ok: true, result: payload };
    };
    const report = await auditTextures({ path: '/Project' }, { runEditorPython: run });
    assert.equal(calls.length, 1);
    assert.doesNotMatch(calls[0], /set_editor_property/);
    assert.equal(report.read_only, true);
    assert.equal(report.fix, false);
    assert.equal(report.passed, false);
    assert.ok(codes(asset(report, 'T_Rock_N')).includes('srgb_on_data'));

    const still = await auditTextures({ fix: 'true' }, { runEditorPython: run });
    assert.equal(still.fix, false);
    assert.equal(calls.length, 2);
  });

  it('sends a settings fix only when fix is true', async () => {
    const calls = [];
    const run = async (code) => {
      calls.push(code);
      if (code.includes('set_editor_property')) {
        return {
          ok: true,
          result: {
            ok: true,
            fixes: [{ path: '/Project/T_Rock_N', applied: { never_stream: false }, saved: true }],
            failed: [],
          },
        };
      }
      return { ok: true, result: payload };
    };
    const report = await auditTextures({ fix: true }, { runEditorPython: run });
    assert.equal(calls.length, 2);
    assert.match(calls[1], /set_editor_property/);
    assert.equal(report.read_only, false);
    assert.equal(report.fix, true);
    assert.equal(report.fixes[0].saved, true);
    assert.equal(report.fixes[0].before.never_stream, true);
    assert.doesNotMatch(calls[1], /delete_asset/);
  });

  it('reports an editor failure without asking for a path', async () => {
    const report = await auditTextures({}, {
      runEditorPython: async () => ({ ok: true, result: { error: 'No content path. Pass path, or open a level so the project content root can be read.', path: '' } }),
    });
    assert.equal(report.ok, false);
    assert.match(report.error, /No content path/);
    assert.equal(report.fix, false);
  });
});

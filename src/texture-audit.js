// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// audit_textures — CLIENT read of Texture2D / TextureCube settings in the
// live editor. check_validation only walks level actors.
//
// Thresholds match the hosted skill uefn-asset-validation (Epic Textures
// Best Practices): source max 4096, cooked max 2048, cubemap face 1024,
// and power-of-two / Never Stream / mip checks once cooked texels reach
// 1024x1024. UI skips those three. Cooked size is an LOD-bias estimate.
// The playbook stays hosted: get_skill('uefn-asset-validation').

import { withAssetPrelude } from './editor-prelude.js';
import { runEditorPython } from './editor-python-client.js';

export const SOURCE_MAX = 4096;
export const DEFAULT_MAX_SIZE = 2048;
export const CUBE_MAX_SIZE = 1024;
export const AUTO_PASS_TEXELS = 1024 * 1024;
export const DEFAULT_TEXTURE_LIMIT = 2000;
export const MAX_TEXTURE_LIMIT = 5000;

const NORMAL_NAME = /(?:^|[_\-.])(?:normalmap|normal|norm|nrm|nm|n)$/i;
const MASK_NAME = /(?:^|[_\-.])(?:masks|mask|orma|orm|roughness|rough|occlusion|metallic|metal|height|opacity|linear|data|ao|m)$/i;

const UNCOMPRESSED = new Set([
  'vector_displacement',
  'hdr',
  'hdr_f32',
  'single_float',
  'half_float',
  'editor_icon',
]);

const MASK_COMPRESSION = new Set(['masks', 'grayscale', 'alpha', 'displacement']);

const BITS_PER_PIXEL = {
  default: 8,
  normalmap: 8,
  masks: 8,
  displacement: 8,
  bc7: 8,
  hdr_compressed: 8,
  distance_field: 8,
  other: 8,
  unknown: 8,
  grayscale: 4,
  alpha: 4,
  low_quality: 4,
  editor_icon: 32,
  single_float: 32,
  vector_displacement: 64,
  hdr: 64,
  half_float: 64,
  hdr_f32: 128,
};

const FIXABLE = new Set([
  'ui_over_max',
  'cooked_over_max',
  'not_power_of_two',
  'never_stream',
  'no_mipmaps',
  'srgb_on_data',
  'wrong_compression',
  'uncompressed',
]);

// Codes stay these names. The recipe for each code is hosted.
const COMPRESSION_SKILL = 'uefn-texture-compression';
const PACKING_SKILL = 'uefn-texture-channel-packing';

export const FINDING_FIX = Object.freeze({
  ui_over_max: {
    fix_skill: COMPRESSION_SKILL,
    hint: "Set max_texture_size. Recipe ui_over_max is get_skill('uefn-texture-compression').",
  },
  cooked_over_max: {
    fix_skill: COMPRESSION_SKILL,
    hint: "Raise lod_bias. Recipe cooked_over_max is get_skill('uefn-texture-compression').",
  },
  never_stream: {
    fix_skill: COMPRESSION_SKILL,
    hint: "Set never_stream false. Recipe never_stream is get_skill('uefn-texture-compression').",
  },
  no_mipmaps: {
    fix_skill: COMPRESSION_SKILL,
    hint: "Set mip generation to From Texture Group. Recipe no_mipmaps is get_skill('uefn-texture-compression').",
  },
  wrong_compression: {
    fix_skill: COMPRESSION_SKILL,
    hint: "Use TC_Normalmap or TC_Masks. BC7, BC4, and BC5 choices are get_skill('uefn-texture-compression') recipe wrong_compression.",
  },
  uncompressed: {
    fix_skill: COMPRESSION_SKILL,
    hint: "Same settings write as wrong_compression. Recipe uncompressed is get_skill('uefn-texture-compression').",
  },
  srgb_on_data: {
    fix_skill: COMPRESSION_SKILL,
    hint: "Set srgb false. Recipe srgb_on_data is get_skill('uefn-texture-compression').",
  },
  source_over_4096: {
    fix_skill: PACKING_SKILL,
    hint: "Resize the source image. Recipe source_over_4096 is get_skill('uefn-texture-channel-packing').",
  },
  not_power_of_two: {
    fix_skill: PACKING_SKILL,
    hint: "Resize to a power of two. Recipe not_power_of_two is get_skill('uefn-texture-channel-packing').",
  },
  duplicate_size_name: {
    fix_skill: PACKING_SKILL,
    hint: "Resolve the duplicate in the source. Recipe duplicate_size_name is get_skill('uefn-texture-channel-packing').",
  },
  load_failed: {
    fix_skill: PACKING_SKILL,
    hint: "The package did not load. Recipe load_failed is get_skill('uefn-texture-channel-packing').",
  },
  missing_dimensions: {
    fix_skill: PACKING_SKILL,
    hint: "Width or height is missing. Recipe missing_dimensions is get_skill('uefn-texture-channel-packing').",
  },
});

function finding(code, fields = {}) {
  const route = FINDING_FIX[code];
  return {
    code,
    fix_skill: route.fix_skill,
    hint: route.hint,
    ...fields,
  };
}

export function clampTextureLimit(limit) {
  const n = Number(limit);
  if (!Number.isFinite(n)) return DEFAULT_TEXTURE_LIMIT;
  return Math.max(1, Math.min(MAX_TEXTURE_LIMIT, Math.floor(n)));
}

export function textureAuditLimits(maxSize) {
  let max = Number(maxSize);
  if (!Number.isFinite(max) || max <= 0) max = DEFAULT_MAX_SIZE;
  max = Math.max(1, Math.min(8192, Math.floor(max)));
  return {
    maxSize: max,
    cubeMaxSize: Math.min(CUBE_MAX_SIZE, max),
    sourceMax: SOURCE_MAX,
    autoPassTexels: AUTO_PASS_TEXELS,
  };
}

export function normEnum(value) {
  return String(value ?? '')
    .split('.')
    .pop()
    .split(':')[0]
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();
}

export function compressionKind(value) {
  const n = normEnum(value);
  if (!n) return 'unknown';
  if (n.includes('VECTORDISPLACEMENT')) return 'vector_displacement';
  if (n.includes('HDRCOMPRESSED') || n.includes('BC6')) return 'hdr_compressed';
  if (n.includes('HDRF32')) return 'hdr_f32';
  if (n.includes('SINGLEFLOAT')) return 'single_float';
  if (n.includes('HALFFLOAT')) return 'half_float';
  if (n.includes('EDITORICON')) return 'editor_icon';
  if (n.includes('NORMAL')) return 'normalmap';
  if (n.includes('GRAY')) return 'grayscale';
  if (n.includes('MASK')) return 'masks';
  if (n.includes('DISPLACEMENT')) return 'displacement';
  if (n.includes('ALPHA')) return 'alpha';
  if (n.includes('BC7')) return 'bc7';
  if (n.includes('DISTANCEFIELD')) return 'distance_field';
  if (n.includes('LOWQUALITY') || n.endsWith('LQ')) return 'low_quality';
  if (n.includes('DEFAULT')) return 'default';
  if (n === 'TCHDR' || n.endsWith('HDR')) return 'hdr';
  return 'other';
}

export function isPowerOfTwo(n) {
  const v = Number(n);
  return v > 0 && (v & (v - 1)) === 0;
}

export function cookedSize(width, height, lodBias, maxTextureSize) {
  const bias = Math.max(0, Math.floor(Number(lodBias) || 0));
  let w = Math.max(1, Math.floor(Number(width) || 0) >> bias);
  let h = Math.max(1, Math.floor(Number(height) || 0) >> bias);
  if (w < 1) w = 1;
  if (h < 1) h = 1;
  const cap = Math.floor(Number(maxTextureSize) || 0);
  if (cap > 0) {
    w = Math.min(w, cap);
    h = Math.min(h, cap);
  }
  return { width: w, height: h };
}

function isUiGroup(lodGroup) {
  const n = normEnum(lodGroup);
  return n === 'UI' || n.includes('TEXTUREGROUPUI');
}

function isNoMipmaps(mip) {
  return normEnum(mip).includes('NOMIPMAP');
}

function isPadded(mode) {
  const n = normEnum(mode);
  return n.length > 0 && n !== 'NONE';
}

function textureRole(name, lodGroup, kind) {
  const group = normEnum(lodGroup);
  const label = String(name || '');
  if (NORMAL_NAME.test(label) || group.includes('NORMAL')) return 'normal';
  if (MASK_NAME.test(label)) return 'mask';
  if (kind === 'normalmap') return 'normal';
  if (MASK_COMPRESSION.has(kind)) return 'mask';
  return 'color';
}

function memoryEstimate(cookedWidth, cookedHeight, kind, hasMips, neverStream) {
  const bpp = BITS_PER_PIXEL[kind] ?? 8;
  const top = Math.max(0, Math.round(cookedWidth * cookedHeight * bpp / 8));
  const resource = hasMips ? Math.round(top * 4 / 3) : top;
  const resident = neverStream || !hasMips ? resource : top;
  return { approx_resource_bytes: resource, approx_resident_bytes: resident };
}

function biasToFit(width, height, currentBias, limit) {
  let bias = Math.max(0, Math.floor(Number(currentBias) || 0));
  const w = Math.floor(Number(width) || 0);
  const h = Math.floor(Number(height) || 0);
  let guard = 0;
  while (guard < 16 && Math.max(w >> bias, h >> bias) > limit) {
    bias += 1;
    guard += 1;
  }
  return bias;
}

function classify(raw, limits) {
  const name = String(raw?.name || '');
  const width = Math.floor(Number(raw?.width) || 0);
  const height = Math.floor(Number(raw?.height) || 0);
  const lodBias = Math.max(0, Math.floor(Number(raw?.lod_bias) || 0));
  const maxTextureSize = Math.max(0, Math.floor(Number(raw?.max_texture_size) || 0));
  const kind = compressionKind(raw?.compression_settings);
  const ui = isUiGroup(raw?.lod_group);
  const role = textureRole(name, raw?.lod_group, kind);
  const padded = isPadded(raw?.power_of_two_mode);
  const noMips = isNoMipmaps(raw?.mip_gen_settings);
  const hasMips = raw?.mip_gen_settings == null || raw?.mip_gen_settings === '' ? true : !noMips;
  const neverStream = raw?.never_stream === true;
  const cooked = width > 0 && height > 0
    ? cookedSize(width, height, lodBias, maxTextureSize)
    : { width: 0, height: 0 };
  const cube = String(raw?.class || '') === 'TextureCube';
  const cookedLimit = cube ? limits.cubeMaxSize : limits.maxSize;
  const findings = [];

  if (raw?.error) {
    findings.push(finding('load_failed', { message: String(raw.error), fixable: false }));
  }

  if (width <= 0 || height <= 0) {
    if (!raw?.error) {
      findings.push(finding('missing_dimensions', { message: 'dimensions unavailable', fixable: false }));
    }
  } else {
    if (Math.max(width, height) > limits.sourceMax) {
      findings.push(finding('source_over_4096', { message: 'source > 4096', fixable: false }));
    }
    const area = cooked.width * cooked.height;
    if (ui) {
      if (Math.max(cooked.width, cooked.height) > limits.maxSize) {
        findings.push(finding('ui_over_max', {
          message: `UI > ${limits.maxSize}`,
          fixable: true,
        }));
      }
    } else if (area >= limits.autoPassTexels) {
      if (Math.max(cooked.width, cooked.height) > cookedLimit) {
        findings.push(finding('cooked_over_max', {
          message: `cooked ~${cooked.width}x${cooked.height} > ${cookedLimit}`,
          fixable: true,
        }));
      }
      if (!padded && !(isPowerOfTwo(cooked.width) && isPowerOfTwo(cooked.height))) {
        findings.push(finding('not_power_of_two', { message: 'not power of two', fixable: true }));
      }
      if (neverStream) {
        findings.push(finding('never_stream', { message: 'Never Stream on', fixable: true }));
      }
      if (noMips) {
        findings.push(finding('no_mipmaps', { message: 'NoMipmaps', fixable: true }));
      }
    }
  }

  if (role === 'normal' && kind !== 'normalmap' && kind !== 'unknown') {
    findings.push(finding('wrong_compression', {
      message: 'normal map compression should be Normalmap',
      fixable: true,
    }));
    if (UNCOMPRESSED.has(kind)) {
      findings.push(finding('uncompressed', { message: 'uncompressed compression', fixable: true }));
    }
  } else if (role === 'mask' && kind !== 'unknown' && !MASK_COMPRESSION.has(kind)) {
    findings.push(finding('wrong_compression', {
      message: 'mask compression should be Masks',
      fixable: true,
    }));
    if (UNCOMPRESSED.has(kind)) {
      findings.push(finding('uncompressed', { message: 'uncompressed compression', fixable: true }));
    }
  }

  if ((role === 'normal' || role === 'mask') && raw?.srgb === true) {
    findings.push(finding('srgb_on_data', { message: 'sRGB on a data texture', fixable: true }));
  }

  const memory = memoryEstimate(cooked.width, cooked.height, kind, hasMips, neverStream);
  return {
    name,
    path: String(raw?.path || ''),
    class: String(raw?.class || ''),
    width,
    height,
    cooked_width: cooked.width,
    cooked_height: cooked.height,
    power_of_two: isPowerOfTwo(width) && isPowerOfTwo(height),
    cooked_power_of_two: isPowerOfTwo(cooked.width) && isPowerOfTwo(cooked.height),
    padded_to_power_of_two: padded,
    compression: raw?.compression_settings == null ? null : String(raw.compression_settings),
    compression_kind: kind,
    srgb: raw?.srgb === true ? true : raw?.srgb === false ? false : null,
    mip_gen_settings: raw?.mip_gen_settings == null ? null : String(raw.mip_gen_settings),
    has_mips: hasMips,
    lod_group: raw?.lod_group == null ? null : String(raw.lod_group),
    lod_bias: lodBias,
    max_texture_size: maxTextureSize,
    never_stream: raw?.never_stream === true ? true : raw?.never_stream === false ? false : null,
    virtual_texture_streaming: raw?.virtual_texture_streaming === true
      ? true
      : raw?.virtual_texture_streaming === false
        ? false
        : null,
    ui,
    role,
    ...memory,
    findings,
  };
}

export function evaluateTextureAudit(payload, options = {}) {
  const limits = textureAuditLimits(options.maxSize);
  const textures = Array.isArray(payload?.textures) ? payload.textures : [];
  const assets = textures.map((raw) => classify(raw, limits));
  const groups = new Map();
  for (const asset of assets) {
    if (asset.width <= 0 || asset.height <= 0 || !asset.name) continue;
    const key = `${asset.name.toLowerCase()}|${asset.width}x${asset.height}`;
    const list = groups.get(key) || [];
    list.push(asset);
    groups.set(key, list);
  }
  let duplicateGroups = 0;
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    duplicateGroups += 1;
    const paths = list.map((asset) => asset.path);
    for (const asset of list) {
      asset.findings.push(finding('duplicate_size_name', {
        message: 'duplicate name and size',
        fixable: false,
        matches: paths.filter((p) => p !== asset.path),
      }));
    }
  }

  const findingCounts = {};
  let resident = 0;
  let resource = 0;
  let nonStreaming = 0;
  let withFindings = 0;
  for (const asset of assets) {
    if (asset.findings.length) withFindings += 1;
    resident += asset.approx_resident_bytes;
    resource += asset.approx_resource_bytes;
    if (asset.never_stream) nonStreaming += asset.approx_resource_bytes;
    for (const finding of asset.findings) {
      findingCounts[finding.code] = (findingCounts[finding.code] || 0) + 1;
    }
  }

  return {
    ok: true,
    read_only: true,
    fix: false,
    passed: withFindings === 0,
    path: payload?.path || null,
    scanned: Number.isFinite(payload?.scanned) ? payload.scanned : assets.length,
    truncated: payload?.truncated === true,
    limit: Number.isFinite(payload?.limit) ? payload.limit : null,
    rules: {
      source_max: limits.sourceMax,
      max_size: limits.maxSize,
      cube_max_size: limits.cubeMaxSize,
      auto_pass_texels: limits.autoPassTexels,
      skill: 'uefn-asset-validation',
    },
    summary: {
      texture_count: assets.length,
      with_findings: withFindings,
      passed: withFindings === 0,
      finding_counts: findingCounts,
      duplicate_groups: duplicateGroups,
      approx_resident_bytes: resident,
      approx_resource_bytes: resource,
      non_streaming_bytes: nonStreaming,
    },
    assets,
    note: 'Cooked size and resident bytes are estimates (LOD bias, max texture size, compression). Confirm with Project Validation. Playbook: get_skill(\'uefn-asset-validation\'). Each finding names fix_skill. Compression (BC7, BC4, BC5) is get_skill(\'uefn-texture-compression\'). Channel packing, alpha, single channel, atlas builders, and image edits are get_skill(\'uefn-texture-channel-packing\').',
  };
}

export function planTextureFixes(assets, options = {}) {
  const limits = textureAuditLimits(options.maxSize);
  const edits = [];
  for (const asset of assets || []) {
    if (!asset?.path) continue;
    const changes = {};
    const before = {};
    const reasons = [];
    const cookedLimit = asset.class === 'TextureCube' ? limits.cubeMaxSize : limits.maxSize;
    for (const finding of asset.findings || []) {
      if (!FIXABLE.has(finding.code)) continue;
      if (finding.code === 'never_stream' && asset.never_stream === true) {
        changes.never_stream = false;
        before.never_stream = true;
        reasons.push(finding.code);
      } else if (finding.code === 'no_mipmaps') {
        changes.mip_gen_settings = 'TMGS_FromTextureGroup';
        before.mip_gen_settings = asset.mip_gen_settings;
        reasons.push(finding.code);
      } else if (finding.code === 'ui_over_max') {
        changes.max_texture_size = limits.maxSize;
        before.max_texture_size = asset.max_texture_size;
        reasons.push(finding.code);
      } else if (finding.code === 'cooked_over_max') {
        const bias = biasToFit(asset.width, asset.height, asset.lod_bias, cookedLimit);
        if (bias > asset.lod_bias) {
          changes.lod_bias = bias;
          before.lod_bias = asset.lod_bias;
          reasons.push(finding.code);
        }
      } else if (finding.code === 'not_power_of_two') {
        changes.power_of_two_mode = 'PadToPowerOfTwo';
        before.power_of_two_mode = asset.padded_to_power_of_two ? 'padded' : 'NONE';
        reasons.push(finding.code);
      } else if (finding.code === 'srgb_on_data' && asset.srgb === true) {
        changes.srgb = false;
        before.srgb = true;
        reasons.push(finding.code);
      } else if (finding.code === 'wrong_compression' || finding.code === 'uncompressed') {
        if (asset.role === 'normal') {
          changes.compression_settings = 'TC_Normalmap';
          before.compression_settings = asset.compression;
          reasons.push(finding.code);
        } else if (asset.role === 'mask') {
          changes.compression_settings = 'TC_Masks';
          before.compression_settings = asset.compression;
          reasons.push(finding.code);
        }
      }
    }
    if (Object.keys(changes).length) {
      edits.push({
        path: asset.path,
        name: asset.name,
        changes,
        before,
        reasons: [...new Set(reasons)],
      });
    }
  }
  return edits;
}

function packagePath(path) {
  const text = String(path || '').trim();
  if (!text) return '';
  return text.startsWith('/') ? text : `/${text}`;
}

export function buildAuditTexturesRead({ path = '', limit = DEFAULT_TEXTURE_LIMIT } = {}) {
  const root = JSON.stringify(packagePath(path));
  const lim = clampTextureLimit(limit);
  return withAssetPrelude(`
_root = ${root}
_limit = ${lim}
if not _root:
    _w = None
    try:
        _w = unreal.EditorLevelLibrary.get_editor_world()
    except Exception:
        _w = None
    _wpath = _w.get_path_name() if _w else ""
    _parts = _wpath.split("/") if _wpath else []
    if len(_parts) >= 2 and _parts[1]:
        _root = "/" + _parts[1] + "/"
if not _root:
    RESULT = {"error": "No content path. Pass path, or open a level so the project content root can be read.", "path": ""}
else:
    _ads = None
    try:
        _ads = list(_AR.get_assets_by_path(_root, recursive=True))
    except Exception:
        try:
            _ads = list(_AR.get_assets(unreal.ARFilter(package_paths=[_root], recursive_paths=True)))
        except Exception as _e:
            RESULT = {"error": "asset registry failed: " + str(_e), "path": _root}
            _ads = None
    if _ads is not None:
        def _enum_name(_v):
            if _v is None:
                return None
            try:
                _n = getattr(_v, "name", None)
                if isinstance(_n, str) and _n:
                    return _n
            except Exception:
                pass
            _s = str(_v)
            if "." in _s:
                _s = _s.split(".")[-1]
            return _s.split(":")[0].strip(" <>'")
        def _class_name(_ad):
            try:
                return str(_ad.asset_class_path.asset_name)
            except Exception:
                return str(getattr(_ad, "asset_class", ""))
        def _prop(_tex, _names):
            for _n in _names:
                try:
                    return _tex.get_editor_property(_n)
                except Exception:
                    continue
            return None
        def _source_dims(_ad, _tex):
            _tag = ""
            try:
                _tag = str(_ad.get_tag_value("Dimensions") or "")
            except Exception:
                _tag = ""
            if "x" in _tag.lower():
                try:
                    _w, _h = _tag.lower().replace(" ", "").split("x")[:2]
                    return int(float(_w)), int(float(_h))
                except Exception:
                    pass
            try:
                return int(_tex.blueprint_get_size_x()), int(_tex.blueprint_get_size_y())
            except Exception:
                return 0, 0
        _rows = []
        _truncated = False
        for _ad in _ads:
            _cls = _class_name(_ad)
            if _cls not in ("Texture2D", "TextureCube"):
                continue
            if len(_rows) >= _limit:
                _truncated = True
                break
            _pkg = str(_ad.package_name)
            _name = str(_ad.asset_name)
            try:
                _tex = unreal.EditorAssetLibrary.load_asset(_pkg)
            except Exception as _e:
                _rows.append({"name": _name, "path": _pkg, "class": _cls, "error": "load failed: " + str(_e)})
                continue
            if _tex is None:
                _rows.append({"name": _name, "path": _pkg, "class": _cls, "error": "load failed"})
                continue
            try:
                _w, _h = _source_dims(_ad, _tex)
                _bias = _prop(_tex, ("lod_bias",))
                _cap = _prop(_tex, ("max_texture_size",))
                _ns = _prop(_tex, ("never_stream",))
                _vt = _prop(_tex, ("virtual_texture_streaming",))
                _srgb = _prop(_tex, ("srgb", "SRGB"))
                _rows.append({
                    "name": _name,
                    "path": _pkg,
                    "class": _cls,
                    "width": int(_w),
                    "height": int(_h),
                    "lod_bias": int(_bias or 0),
                    "max_texture_size": int(_cap or 0),
                    "power_of_two_mode": _enum_name(_prop(_tex, ("power_of_two_mode",))),
                    "never_stream": bool(_ns) if _ns is not None else None,
                    "virtual_texture_streaming": bool(_vt) if _vt is not None else None,
                    "srgb": bool(_srgb) if _srgb is not None else None,
                    "compression_settings": _enum_name(_prop(_tex, ("compression_settings",))),
                    "mip_gen_settings": _enum_name(_prop(_tex, ("mip_gen_settings",))),
                    "lod_group": _enum_name(_prop(_tex, ("lod_group",))),
                })
            except Exception as _e:
                _rows.append({"name": _name, "path": _pkg, "class": _cls, "error": "read failed: " + str(_e)})
        RESULT = {
            "ok": True,
            "path": _root,
            "scanned": len(_rows),
            "truncated": _truncated,
            "limit": _limit,
            "classes": ["Texture2D", "TextureCube"],
            "textures": _rows,
        }
`);
}

export function buildAuditTexturesFix(edits) {
  const packed = JSON.stringify((edits || []).map((edit) => ({
    path: edit.path,
    changes: edit.changes,
    reasons: edit.reasons || [],
  })));
  return withAssetPrelude(`
_edits = json.loads(${JSON.stringify(packed)})
def _enum_member(_cls, _name):
    _want = str(_name).replace(" ", "")
    if hasattr(_cls, _want):
        return getattr(_cls, _want)
    _folded = _want.replace("_", "").lower()
    for _attr in dir(_cls):
        if _attr.startswith("_"):
            continue
        if _attr.replace("_", "").lower() == _folded:
            return getattr(_cls, _attr)
    return None
_fixes = []
_failed = []
with unreal.ScopedEditorTransaction("audit_textures"):
    for _edit in _edits:
        _path = str(_edit.get("path") or "")
        _changes = _edit.get("changes") or {}
        try:
            _tex = unreal.EditorAssetLibrary.load_asset(_path)
        except Exception as _e:
            _failed.append({"path": _path, "error": "load failed: " + str(_e)})
            continue
        if _tex is None:
            _failed.append({"path": _path, "error": "load failed"})
            continue
        _applied = {}
        _errors = []
        for _key, _val in _changes.items():
            try:
                if _key in ("never_stream", "srgb"):
                    _tex.set_editor_property(_key, bool(_val))
                elif _key in ("lod_bias", "max_texture_size"):
                    _tex.set_editor_property(_key, int(_val))
                elif _key == "compression_settings":
                    _member = _enum_member(unreal.TextureCompressionSettings, _val)
                    if _member is None:
                        raise RuntimeError("unknown compression " + str(_val))
                    _tex.set_editor_property(_key, _member)
                elif _key == "mip_gen_settings":
                    _member = _enum_member(unreal.TextureMipGenSettings, _val)
                    if _member is None:
                        raise RuntimeError("unknown mip setting " + str(_val))
                    _tex.set_editor_property(_key, _member)
                elif _key == "power_of_two_mode":
                    _member = _enum_member(unreal.TexturePowerOfTwoSetting, _val)
                    if _member is None:
                        raise RuntimeError("unknown power-of-two mode " + str(_val))
                    _tex.set_editor_property(_key, _member)
                else:
                    continue
                _applied[_key] = _val
            except Exception as _e:
                _errors.append(_key + ": " + str(_e))
        _saved = False
        if _applied:
            try:
                _saved = bool(unreal.EditorAssetLibrary.save_asset(_path))
            except Exception as _e:
                _errors.append("save: " + str(_e))
        _row = {"path": _path, "applied": _applied, "saved": _saved, "reasons": _edit.get("reasons") or []}
        if _errors:
            _row["errors"] = _errors
            _failed.append(_row)
        if _applied or _errors:
            _fixes.append(_row)
RESULT = {"ok": len(_failed) == 0, "fixes": _fixes, "failed": _failed}
`);
}

function editorPayload(out) {
  if (!out || out.ok === false) return null;
  if (out.result && typeof out.result === 'object') return out.result;
  return out;
}

export async function auditTextures(args = {}, deps = {}) {
  const run = deps.runEditorPython || runEditorPython;
  const timeoutMs = deps.timeoutMs || 180_000;
  const fix = args.fix === true;
  const limits = textureAuditLimits(args.maxSize);
  const limit = clampTextureLimit(args.limit);
  const path = packagePath(args.path);
  let read;
  try {
    read = await run(buildAuditTexturesRead({ path, limit }), { timeoutMs });
  } catch (err) {
    return { ok: false, read_only: true, fix: false, error: err.message };
  }
  const payload = editorPayload(read);
  if (!payload) {
    return {
      ok: false,
      read_only: true,
      fix: false,
      error: read?.error || 'Editor texture read failed.',
      detail: read || null,
    };
  }
  if (payload.error) {
    return { ok: false, read_only: true, fix: false, error: String(payload.error), path: payload.path || path || null };
  }
  const report = evaluateTextureAudit(payload, { maxSize: limits.maxSize });
  if (!fix) return report;

  report.fix = true;
  report.read_only = false;
  const edits = planTextureFixes(report.assets, limits);
  if (!edits.length) {
    report.fixes = [];
    report.fix_note = 'fix was requested and no settings change applies. Source size and duplicates are not rewritten.';
    return report;
  }
  let applied;
  try {
    applied = await run(buildAuditTexturesFix(edits), { timeoutMs });
  } catch (err) {
    report.ok = false;
    report.fix_error = err.message;
    report.fixes = edits.map((edit) => ({ ...edit, applied: false }));
    return report;
  }
  const body = editorPayload(applied);
  if (!body) {
    report.ok = false;
    report.fix_error = applied?.error || 'Editor texture fix failed.';
    report.fixes = edits.map((edit) => ({ ...edit, applied: false }));
    return report;
  }
  const byPath = new Map(edits.map((edit) => [edit.path, edit]));
  report.fixes = (body.fixes || []).map((row) => {
    const planned = byPath.get(row.path) || {};
    return { ...row, name: planned.name, before: planned.before || null, changes: planned.changes || row.applied };
  });
  report.fix_failed = body.failed || [];
  if (body.ok === false) report.ok = false;
  report.fix_note = 'Findings are from before the settings change. Source art was not resized and duplicates were not deleted.';
  return report;
}

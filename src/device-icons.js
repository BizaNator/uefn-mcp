// Copyright BrainDead Guild.
//
// renderDeviceThumbnail — capture UEFN device (and character/outfit) content-
// drawer ICONS as alpha-preserved PNGs, straight from the live editor.
//
// WHY: the CUE4Parse pak extractor pulls ~18k icons but MISSES the classic
// "editor-rendered" creative devices (button, trigger, hud_message,
// score_manager, item_granter, …) because their content-drawer icon textures
// live under a different pak path (`T-Icon-PS-CP_Devices_<Name>`) than it scans.
// Those icons DO exist as Texture2D assets — the live editor can see all 2.38M
// mounted assets — so the clean path is a DIRECT texture export, not a 3D render.
//
// PRIMARY PATH (crisp, official 2D icon): find the device's content-drawer icon
// Texture2D and render it to a render target, then export PNG. Shipped Fortnite
// textures have their editor SOURCE art stripped, so TextureExporterPNG writes
// nothing; instead we draw the cooked texture through the engine
// Widget3DPassThrough materials. draw_material_to_render_target reliably writes
// RGB but NOT alpha, so we do three fast passes and reconstruct true 8-bit alpha
// host-side (see device_icon_combine.py): translucent-over-transparent (A),
// translucent-over-white (B), opaque (C) -> alpha = 1-(B-A), rgb = C.
//
// FALLBACK PATH (buildRenderDeviceSceneCapture): a SceneCapture2D render rig for
// a device BP that has NO icon texture — spawn the device far off in empty space,
// frame it, capture to a transparent render target, export. Used only when the
// texture path can't resolve an icon.
//
// Characters/outfits (class="character"): same 3-pass renderer, driven by an
// enumerator that walks each AthenaCharacterItemDefinition's asset dependencies
// to its content-drawer icon Texture2D (prefers the large `-L` variant). This
// COMPLEMENTS the pak-extracted character icons (fills gaps / exact drawer art).
//
// Output: alpha PNGs named `T-Icon-Device-<Name>.png` (devices) /
// `T-Icon-Character-<Name>.png` (characters) staged locally on HYDRA then copied
// OUTBOUND to the verseisland NAS drop zone the BRAINZ ingest normalizes
// (device-icons\ -> data/media/fn-icons/device, character-icons\ -> …/character).

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, rmSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { homedir } from 'os';
import { CONFIG } from './config.js';
import { runEditorPython } from './editor-python-client.js';
import { loadNasConfig, ensureNasMapped, copyToNas } from './nas.js';

const _HERE = dirname(fileURLToPath(import.meta.url));
const COMBINE_PY = join(_HERE, '..', 'device_icon_combine.py');
const PY_EXE = process.env.ICON_PYTHON ||
  join(homedir(), 'miniconda3', 'python.exe');

// Palette-category config. `device` uses the icon-texture-name scan; the rest are
// DEFINITION-driven (walk each placeable definition's dependencies to its icon
// Texture2D). All share the same 3-pass texture render + host alpha composite.
// Each: filePrefix (→ T-Icon-<Cat>-<Name>.png so the BRAINZ ingest normalizes),
// nasDir (assets\raw\<dir>\), and for def categories the def class + name/path
// scoping. NOTE: BR cosmetic outfits (AthenaCharacterItemDefinition) are a
// SEPARATE category from the UEFN-spawnable NPC `character` set (FortTandem-
// CharacterData) — they land in distinct dirs by owner request.
const CATEGORIES = {
  device: { mode: 'device-texture', filePrefix: 'T-Icon-Device-', nasDir: 'device-icons' },
  outfit: {
    mode: 'def', defClass: 'AthenaCharacterItemDefinition', namePrefixes: ['CID_', 'Character_'],
    filePrefix: 'T-Icon-Outfit-', nasDir: 'outfit-icons',
  },
  // UEFN content-drawer CHARACTER picker = CID_ AthenaCharacter (BR set). The exact
  // UEFN-usable subset (~1312) is a runtime allowlist, not a static registry flag
  // (no gameplay-tag/path/PID-wrapper distinguishes it — see manifest report), so
  // this enumerates the full BR CID set the picker draws from; icons are the
  // T-Soldier-HID textures (the pak extractor already has them).
  character: {
    mode: 'def', defClass: 'AthenaCharacterItemDefinition',
    pathFilter: '/BRCosmetics/Athena/Items/Cosmetics/Characters', namePrefixes: ['CID_'],
    filePrefix: 'T-Icon-Character-', nasDir: 'character-icons',
  },
  // NPC / character-spawner presets (the Guard/NPC-Spawner device roster).
  npc: {
    mode: 'def', defClass: 'FortTandemCharacterData', namePrefixes: ['NPCCharacterData_', 'TandemCharacterData_', 'Character'],
    filePrefix: 'T-Icon-Npc-', nasDir: 'npc-icons',
  },
  companion: {
    // Cosmetic companion pets ship clean UI icons under /CosmeticCompanions.
    mode: 'texture-path', pathFilter: '/CosmeticCompanions', nameContains: 'companion',
    filePrefix: 'T-Icon-Companion-', nasDir: 'companion-icons',
  },
};

function stageRootFor(cat) {
  return join(process.env.ICON_STAGE_ROOT || CONFIG.stageRoot, CATEGORIES[cat].nasDir);
}

// ---------------------------------------------------------------------------
// Python builders (run inside the live editor via the relay).
// ---------------------------------------------------------------------------

/** Enumerate device content-drawer icon textures from the asset registry. */
export function buildEnumerateDeviceIcons() {
  return `
import unreal
ar = unreal.AssetRegistryHelpers.get_asset_registry()
_f = unreal.ARFilter(class_names=["Texture2D"], recursive_classes=True)
_out = []
for _a in ar.get_assets(_f):
    _n = str(_a.asset_name); _ln = _n.lower()
    if ("devices_" in _ln or "devices-" in _ln) and "icon" in _ln:
        _out.append({"name": _n, "package": str(_a.package_name)})
RESULT = {"count": len(_out), "icons": _out}
`;
}

/** Enumerate icon Texture2D assets under a package path (name-contains filter). */
export function buildEnumerateTexturePath({ pathFilter, nameContains = '' }) {
  const pf = JSON.stringify(pathFilter);
  const nc = JSON.stringify((nameContains || '').toLowerCase());
  return `
import unreal
ar = unreal.AssetRegistryHelpers.get_asset_registry()
_nc = ${nc}
_assets = ar.get_assets(unreal.ARFilter(class_names=["Texture2D"], recursive_classes=True, package_paths=[${pf}], recursive_paths=True))
_out = []
for _a in _assets:
    _n = str(_a.asset_name); _ln = _n.lower()
    if "icon" not in _ln:
        continue
    if _nc and _nc not in _ln and _nc not in str(_a.package_name).lower():
        continue
    _out.append({"name": _n, "package": str(_a.package_name)})
RESULT = {"count": len(_out), "icons": _out}
`;
}

/**
 * Generalized definition-driven icon enumerator: walk each placeable definition's
 * asset dependencies to its content-drawer icon Texture2D (prefer the large "-L"
 * / icon-named variant). Drives every non-device category (outfit / character /
 * wildlife / companion). `defClass` is the placeable definition class; optional
 * `namePrefixes` and `pathFilter` scope the set; `filter` is a name substring.
 */
export function buildEnumerateDefIcons({ defClass, namePrefixes = [], pathFilter = '', filter = '', limit = 400 } = {}) {
  const dc = JSON.stringify(defClass);
  const pre = JSON.stringify(namePrefixes || []);
  const pf = JSON.stringify(pathFilter || '');
  const f = JSON.stringify((filter || '').toLowerCase());
  const lim = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 400;
  return `
import unreal
ar = unreal.AssetRegistryHelpers.get_asset_registry()
_opts = unreal.AssetRegistryDependencyOptions(include_hard_package_references=True, include_soft_package_references=True)
_pre = ${pre}
_pathf = ${pf}
_flt = ${f}
_arf = unreal.ARFilter(class_names=[${dc}], recursive_classes=True)
if _pathf:
    _arf = unreal.ARFilter(class_names=[${dc}], recursive_classes=True, package_paths=[_pathf], recursive_paths=True)
_defs = ar.get_assets(_arf)
def _icon_tex(pkg, key):
    _best = None; _score = -1
    for _d in ar.get_dependencies(pkg, _opts):
        _ds = str(_d)
        for _da in ar.get_assets_by_package_name(unreal.Name(_ds)):
            if str(_da.asset_class_path.asset_name) != "Texture2D":
                continue
            _leaf = _ds.split("/")[-1]; _ll = _leaf.lower()
            _s = 0
            if "icon" in _ll: _s += 5
            if key.lower() in _ll: _s += 3
            if "-hid-" in _ll or "preview" in _ll: _s += 2
            if _ll.startswith("t-") or _ll.startswith("t_"): _s += 1
            if _leaf.endswith("-L") or _leaf.endswith("_L"): _s += 2
            if _leaf.endswith("_SM") or _leaf.endswith("-SM") or _ll.endswith("_sm"): _s -= 3
            if _s > _score:
                _score = _s; _best = (_leaf, _ds)
    # require at least a weak icon signal so we don't grab a random material texture
    return _best if _score >= 1 else None
_out = []
for _a in _defs:
    _nm = str(_a.asset_name)
    if _pre and not any(_nm.startswith(p) for p in _pre):
        continue
    if _flt and _flt not in _nm.lower():
        continue
    _t = _icon_tex(str(_a.package_name), _nm)
    if _t:
        _out.append({"name": _nm, "package": _t[1], "tex": _t[0]})
    if len(_out) >= ${lim}:
        break
RESULT = {"count": len(_out), "icons": _out}
`;
}

/**
 * Three-pass icon render: draw the cooked texture through the engine
 * Widget3DPassThrough materials and export A/B/C so the host compositor can
 * reconstruct true alpha. Writes `_pass_A|B|C.png` into `stageTmp`.
 */
export function buildRenderIconTexture({ texPackage, stageTmp, resolution }) {
  const pkg = JSON.stringify(texPackage);
  const tmp = JSON.stringify(stageTmp.replace(/\\/g, '/'));
  const resExpr = resolution ? String(Math.max(16, Math.floor(resolution))) : 'None';
  return `
import unreal, os
world = unreal.UnrealEditorSubsystem().get_editor_world()
rl = unreal.RenderingLibrary
_stage = ${tmp}
os.makedirs(_stage, exist_ok=True)
_tex = unreal.load_asset(${pkg})
if _tex is None:
    RESULT = {"error": "load failed: " + ${pkg}}
else:
    _w = _tex.blueprint_get_size_x(); _h = _tex.blueprint_get_size_y()
    _req = ${resExpr}
    if _req:
        _w = _req; _h = _req
    if _w < 8: _w = 256
    if _h < 8: _h = 256
    _TR = "/Engine/EngineMaterials/Widget3DPassThrough_Translucent"
    _OP = "/Engine/EngineMaterials/Widget3DPassThrough_Opaque"
    def _mid(_p):
        _m = unreal.MaterialLibrary.create_dynamic_material_instance(world, unreal.load_asset(_p))
        _m.set_texture_parameter_value("SlateUI", _tex)
        try: _m.set_scalar_parameter_value("OpacityFromTexture", 1.0)
        except Exception: pass
        return _m
    def _draw(_p, _fn, _clear):
        _m = _mid(_p)
        _rt = rl.create_render_target2d(world, _w, _h, unreal.TextureRenderTargetFormat.RTF_RGBA8, _clear)
        rl.clear_render_target2d(world, _rt, _clear)
        rl.draw_material_to_render_target(world, _rt, _m)
        rl.export_render_target(world, _rt, _stage, _fn)
    _draw(_TR, "_pass_A.png", unreal.LinearColor(0.0, 0.0, 0.0, 0.0))
    _draw(_TR, "_pass_B.png", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))
    _draw(_OP, "_pass_C.png", unreal.LinearColor(0.0, 0.0, 0.0, 1.0))
    RESULT = {"ok": True, "w": _w, "h": _h}
`;
}

/**
 * FALLBACK — SceneCapture2D render rig for a device BP that has no icon texture.
 * Spawns the device far out in empty space, frames it with a SceneCaptureComponent2D
 * into a transparent render target, exports a single RGBA PNG, then destroys every
 * spawned actor. Best-effort transparency (show-only list when the build allows it,
 * else empty-space framing). NOTE: this is a 3D render of the device mesh, not the
 * 2D drawer icon — used only when no icon texture resolves.
 */
export function buildRenderDeviceSceneCapture({ loadPath, stageTmp, fileName, resolution = 512 }) {
  const lp = JSON.stringify(loadPath);
  const tmp = JSON.stringify(stageTmp.replace(/\\/g, '/'));
  const fn = JSON.stringify(fileName);
  const res = Math.max(64, Math.floor(resolution));
  return `
import unreal, os, math
EAS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
world = unreal.UnrealEditorSubsystem().get_editor_world()
rl = unreal.RenderingLibrary
_stage = ${tmp}
os.makedirs(_stage, exist_ok=True)
_cp = ${lp}
if "." not in _cp.rsplit("/", 1)[-1]:
    _obj = _cp.rsplit("/", 1)[-1]; _cp = _cp + "." + _obj + "_C"
_cls = None
try: _cls = unreal.load_class(None, _cp)
except Exception: _cls = None
if _cls is None:
    RESULT = {"error": "could not load class " + _cp}
else:
    _spawned = []
    try:
        _far = unreal.Vector(500000.0, 500000.0, 50000.0)
        _dev = EAS.spawn_actor_from_class(_cls, _far, unreal.Rotator(0, 0, 0))
        _spawned.append(_dev)
        _origin, _extent = _dev.get_actor_bounds(False)
        _radius = max(_extent.x, _extent.y, _extent.z)
        if _radius < 1.0: _radius = 60.0
        _fov = 40.0
        _dist = (_radius / math.tan(math.radians(_fov * 0.5))) * 1.25 + _radius
        _d = unreal.Vector(1.0, 1.0, 0.55); _len = math.sqrt(_d.x*_d.x + _d.y*_d.y + _d.z*_d.z)
        _d = unreal.Vector(_d.x/_len, _d.y/_len, _d.z/_len)
        _cam = unreal.Vector(_origin.x - _d.x*_dist, _origin.y - _d.y*_dist, _origin.z - _d.z*_dist)
        _look = unreal.MathLibrary.find_look_at_rotation(_cam, _origin)
        _rt = rl.create_render_target2d(world, ${res}, ${res}, unreal.TextureRenderTargetFormat.RTF_RGBA8, unreal.LinearColor(0,0,0,0))
        rl.clear_render_target2d(world, _rt, unreal.LinearColor(0,0,0,0))
        _cap = EAS.spawn_actor_from_class(unreal.SceneCapture2D, _cam, _look)
        _spawned.append(_cap)
        _comp = _cap.get_component_by_class(unreal.SceneCaptureComponent2D)
        _comp.set_editor_property("texture_target", _rt)
        _comp.set_editor_property("fov_angle", _fov)
        _comp.set_editor_property("capture_source", unreal.SceneCaptureSource.SCS_FINAL_COLOR_LDR)
        try:
            _comp.set_editor_property("primitive_render_mode", unreal.SceneCapturePrimitiveRenderMode.PRM_USE_SHOW_ONLY_LIST)
            _comp.set_editor_property("show_only_actors", [_dev])
        except Exception:
            _comp.set_editor_property("primitive_render_mode", unreal.SceneCapturePrimitiveRenderMode.PRM_RENDER_SCENE_PRIMITIVES)
        _lit = EAS.spawn_actor_from_class(unreal.DirectionalLight, unreal.Vector(_origin.x, _origin.y, _origin.z + _dist), unreal.Rotator(-40, 200, 0))
        _spawned.append(_lit)
        try: _lit.directional_light_component.set_intensity(6.0)
        except Exception: pass
        _comp.capture_scene(); _comp.capture_scene()
        rl.export_render_target(world, _rt, _stage, ${fn})
        RESULT = {"ok": True, "radius": round(_radius, 1)}
    finally:
        for _a in _spawned:
            try: EAS.destroy_actor(_a)
            except Exception: pass
`;
}

// ---------------------------------------------------------------------------
// JS helpers.
// ---------------------------------------------------------------------------

/** Derive a clean core name from a definition/icon asset name for a category. */
function iconCore(cat, assetName) {
  let core = assetName;
  if (cat === 'device') {
    const m = assetName.match(/[Dd]evices?[_-](.+)$/);
    core = m ? m[1] : assetName;
  } else if (cat === 'outfit' || cat === 'character') {
    core = assetName.replace(/^CID[_-]/i, '').replace(/^Character[_-]/i, '');
  } else if (cat === 'npc') {
    core = assetName.replace(/^NPCCharacterData[_-]/i, '').replace(/^TandemCharacterData[_-]/i, '').replace(/^Character[_-]/i, '');
  } else if (cat === 'companion') {
    core = assetName.replace(/^T[_-]UI[_-]Icon[_-]Companion[_-]Pet[_-]/i, '')
      .replace(/^T[_-]UI[_-]Icon[_-]Companion[_-]/i, '')
      .replace(/[_-]ui$/i, '').replace(/[_-]E$/i, '');
  } else {
    // wildlife + any future def category: use the definition name as-is.
    core = assetName.replace(/^PID[_-]/i, '').replace(/^CP[_-]/i, '');
  }
  core = core.replace(/[_-](SM|EA|Beta)$/i, '');
  core = core.replace(/[_-]?icon$/i, '');
  core = core.replace(/[_-](SM|L|S)$/i, '');
  core = core.replace(/[^A-Za-z0-9_-]+/g, '');
  return core || assetName;
}

/** Group icon-texture rows by core name, preferring the large (non-_SM/-L) twin. */
function dedupPreferLarge(kind, rows) {
  const byCore = new Map();
  for (const r of rows) {
    const core = iconCore(kind, r.name);
    const key = core.toLowerCase();
    const isSmall = /(_|-)(sm|s)$/i.test(r.name);
    const prev = byCore.get(key);
    if (!prev) { byCore.set(key, { ...r, core, isSmall }); continue; }
    if (prev.isSmall && !isSmall) byCore.set(key, { ...r, core, isSmall });
  }
  return [...byCore.values()];
}

function runCombine(a, b, c, out) {
  const exe = existsSync(PY_EXE) ? PY_EXE : 'python';
  const r = spawnSync(exe, [COMBINE_PY, a, b, c, out], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) {
    return { ok: false, error: (r.stderr || r.stdout || `combine exit ${r.status}`).trim() };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Orchestrator.
// ---------------------------------------------------------------------------

/**
 * Render content-drawer icons for a placeable-palette category to alpha PNGs on
 * the NAS. Categories: device (icon-texture scan) / outfit / character / wildlife
 * / companion (definition-dependency scan). Panels are DEVICE-ONLY (see
 * device-panels.js) — non-device categories are icons only.
 * opts: { class, filter, limit, resolution, force, dryRun, timeout }
 * Returns an MCP tool result.
 */
export async function renderDeviceThumbnails(opts = {}) {
  if (opts.class === 'wildlife') {
    // FN wildlife creatures aren't separately-placeable palette items with icons —
    // they're a Creature-Spawner DEVICE enum (ECreatureType), so the creature
    // device icons (CreatureManager/Placer/Spawner) already cover the palette.
    return { content: [{ type: 'text', text: JSON.stringify({ class: 'wildlife', skipped: true, reason: 'creatures are a Creature-Spawner device enum (ECreatureType), not separately-iconned placeable items; their palette entry is the creature DEVICE icon (already in device-icons).' }, null, 2) }] };
  }
  const cat = CATEGORIES[opts.class] ? opts.class : 'device';
  const cfg = CATEGORIES[cat];
  const filter = (opts.filter || '').toLowerCase();
  const limit = Number.isFinite(opts.limit) ? Math.max(1, Math.floor(opts.limit)) : 0;
  const resolution = opts.resolution || null;
  const force = !!opts.force;
  const dryRun = !!opts.dryRun;
  const perTimeout = (opts.timeout || 60) * 1000;

  const stageRoot = stageRootFor(cat);
  const stageTmp = join(stageRoot, '_tmp').replace(/\\/g, '/');
  const stageFinal = join(stageRoot, 'final').replace(/\\/g, '/');
  try { mkdirSync(stageFinal, { recursive: true }); } catch { /* exists */ }

  // 1. Enumerate icons inside the editor (per-category source).
  let enumCode;
  if (cfg.mode === 'device-texture') enumCode = buildEnumerateDeviceIcons();
  else if (cfg.mode === 'texture-path') enumCode = buildEnumerateTexturePath({ pathFilter: cfg.pathFilter, nameContains: cfg.nameContains });
  else enumCode = buildEnumerateDefIcons({ defClass: cfg.defClass, namePrefixes: cfg.namePrefixes, pathFilter: cfg.pathFilter, filter, limit: limit || 5000 });
  const en = await runEditorPython(enumCode, { timeoutMs: 240000 });
  if (!en.ok) {
    return { content: [{ type: 'text', text: JSON.stringify({ error: 'enumerate failed', detail: en }, null, 2) }], isError: true };
  }
  let rows = (en.result && en.result.icons) || [];
  if (cfg.mode !== 'def' && filter) rows = rows.filter((r) => r.name.toLowerCase().includes(filter));
  rows = dedupPreferLarge(cat, rows);
  rows.sort((a, b) => a.core.localeCompare(b.core));
  if (limit) rows = rows.slice(0, limit);

  const nas = loadNasConfig();
  const nasDir = nas.outRoot ? `${nas.outRoot.replace(/[\\/]+$/, '')}\\${cfg.nasDir}` : '';

  if (dryRun) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          class: cat, planned: rows.length, nas_dir: nasDir || '(extract.env OUT_ROOT unset)',
          sample: rows.slice(0, 30).map((r) => cfg.filePrefix + r.core + '.png'),
        }, null, 2),
      }],
    };
  }

  const mapped = ensureNasMapped(nas);
  if (!mapped.ok) {
    return { content: [{ type: 'text', text: JSON.stringify({ error: 'NAS not mapped', detail: mapped.error, hint: 'set EXTRACT_ENV / SMB_* in asset-extractor/extract.env' }, null, 2) }], isError: true };
  }

  const summary = { class: cat, total: rows.length, rendered: 0, skipped: 0, failed: 0, nas_dir: nasDir, failures: [] };
  for (const r of rows) {
    const fileName = `${cfg.filePrefix}${r.core}.png`;
    const finalLocal = join(stageFinal, fileName).replace(/\\/g, '/');
    const nasDest = `${nasDir}\\${fileName}`;
    try {
      if (!force && existsSync(nasDest)) { summary.skipped++; continue; }
      const rr = await runEditorPython(buildRenderIconTexture({ texPackage: r.package, stageTmp, resolution }), { timeoutMs: perTimeout });
      if (!rr.ok || !rr.result || rr.result.error) {
        summary.failed++; summary.failures.push({ name: r.name, error: (rr.result && rr.result.error) || rr.error || 'render failed' }); continue;
      }
      const comb = runCombine(
        join(stageTmp, '_pass_A.png'), join(stageTmp, '_pass_B.png'), join(stageTmp, '_pass_C.png'), finalLocal,
      );
      if (!comb.ok) { summary.failed++; summary.failures.push({ name: r.name, error: comb.error }); continue; }
      try {
        copyToNas(finalLocal, nasDir, fileName);
        summary.rendered++;
      } catch (ce) {
        // EPERM almost always means the dest already exists as another user's
        // file, or the NAS dir isn't writable by the SMB user — not a render bug.
        if (ce.code === 'EPERM' || ce.code === 'EACCES') { summary.skipped++; summary.locked = (summary.locked || 0) + 1; }
        else throw ce;
      }
    } catch (e) {
      summary.failed++; summary.failures.push({ name: r.name, error: e.message });
    }
  }
  try { rmSync(stageTmp, { recursive: true, force: true }); } catch { /* ignore */ }
  summary.failures = summary.failures.slice(0, 25);
  return { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }], isError: summary.rendered === 0 && summary.total > 0 };
}

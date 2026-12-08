// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// captureDeviceDetailsPanel — screenshot each creative device's DETAILS panel
// (its user-facing device options/settings UI) for tutorials and the site.
//
// The in-editor relay can only see the game viewport, so this drives the
// standalone Computer-Use bridge (uefn_cu_bridge.py :8766) to screenshot the
// Slate editor chrome. The owner PINS the Details panel to the FAR RIGHT of the
// editor as a fixed, large layout, so we capture a far-right region (full height)
// and scroll to capture long panels as multiple numbered images.
//
// Flow per device: place the device BP far out in the level (relay) -> select it
// so the pinned Details panel shows its options -> cu_screenshot the far-right
// region -> scroll down and re-capture until the panel stops changing -> delete
// the spawned actor. Images land on the NAS at device-panels\<slug>\NN.png.
//
// MUTATING: places + deletes one actor per device (far from the play area, always
// cleaned up). Selection-only otherwise. Never saves the level.

import { writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { runEditorPython } from './editor-python-client.js';
import { callBridge } from './cu-bridge-client.js';
import { loadNasConfig, nasOptional } from './nas.js';
import { CONFIG } from './config.js';
import { SAFE_ACTORS_PY } from './safe-actors.js';

const STAGE = process.env.DEVICE_PANEL_STAGE || join(CONFIG.stageRoot, 'device-panels');

/** Enumerate placeable device BP classes (mirrors list_device_classes). */
function buildListDeviceClassesLite({ filter = '' } = {}) {
  const f = JSON.stringify((filter || '').toLowerCase());
  return `
import unreal
_ar = unreal.AssetRegistryHelpers.get_asset_registry()
_assets = _ar.get_assets_by_path("/Game/Creative/Devices", recursive=True, include_only_on_disk_assets=False)
_flt = ${f}
_out = []
for _as in _assets:
    if str(_as.asset_class_path.asset_name) != "BlueprintGeneratedClass":
        continue
    _name = str(_as.asset_name); _low = _name.lower()
    if not (_low.startswith("bp_") or _low.startswith("device_") or _low.startswith("creative_device_")):
        continue
    if any(k in _low for k in ("knob","filter","component","functionlibrary","interface","parent","gameplayeffect","_ge_","persistencedata","config","pickup","_parent_","editonly","preview")):
        continue
    _pkg = str(_as.package_name)
    _objname = _name[:-2] if _name.endswith("_C") else _name
    _lp = _pkg + "." + _objname + "_C"
    if _flt and _flt not in _name.lower() and _flt not in _pkg.lower():
        continue
    _out.append({"name": _name, "load_path": _lp})
_out.sort(key=lambda e: e["name"])
RESULT = {"count": len(_out), "devices": _out}
`;
}

/** Place a device BP far from the play area and SELECT it (shows Details panel). */
function buildPlaceAndSelect({ loadPath, label }) {
  const lp = JSON.stringify(loadPath);
  const lbl = JSON.stringify(label || 'VC_PanelCapture');
  return `
import unreal
EAS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
_cp = ${lp}
_cls = unreal.load_class(None, _cp)
if _cls is None:
    RESULT = {"error": "load failed: " + _cp}
else:
    _a = EAS.spawn_actor_from_class(_cls, unreal.Vector(500000.0, 500000.0, 50000.0), unreal.Rotator(0,0,0))
    if _a is None:
        RESULT = {"error": "spawn returned None"}
    else:
        _a.set_actor_label(${lbl})
        try: EAS.set_selected_level_actors([_a])
        except Exception:
            try: unreal.EditorLevelLibrary.set_selected_level_actors([_a])
            except Exception: pass
        RESULT = {"ok": True, "label": _a.get_actor_label(), "path": _a.get_path_name()}
`;
}

/** Delete the capture actor by path. */
function buildDeleteByPath({ path }) {
  const p = JSON.stringify(path);
  return `
import unreal
${SAFE_ACTORS_PY}
EAS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
# Resolve by object path: no whole-level enumeration (UEFN 44.00 crash, FORT-1209377).
_target = _uefn_find_actor_by_path(${p})
if _target is None:
    for _a in _uefn_level_actors():
        if _a.get_path_name() == ${p}:
            _target = _a; break
RESULT = {"deleted": bool(EAS.destroy_actor(_target)) if _target else False}
`;
}

function slugify(name) {
  return String(name)
    .replace(/_C$/, '')
    .replace(/^(BP_Creative_Device_|BP_Creative_|Creative_Device_|BP_Device_|BP_|Creative_|Device_)/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .toLowerCase()
    .replace(/^-+|-+$/g, '') || 'device';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Capture device Details-panel screenshots.
 * opts: { filter, limit, panelWidth, panelX, topY, bottomMargin, maxImages,
 *         scrollAmount, dryRun }
 * Returns an MCP tool result.
 */
export async function captureDeviceDetailsPanels(opts = {}) {
  // This legacy exporter assumes desktop coordinates and mutates the level before
  // capture. Refuse before enumeration, placement, NAS config, or input until it
  // is migrated to an exact-window operation. Never partially run then discover
  // that the old screenshot command is no longer supported.
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({
    ok: false, error: 'scoped_panel_capture_required',
    message: 'The legacy desktop-region exporter is unavailable. Use cu_screenshot for an exact-window observation; automated actor placement/export is not performed.',
  }) }] };
}

// Retained implementation for the separate guarded exporter migration.
async function legacyCaptureDeviceDetailsPanels(opts = {}) {
  const filter = opts.filter || '';
  const limit = Number.isFinite(opts.limit) ? Math.max(1, Math.floor(opts.limit)) : 0;
  const maxImages = opts.maxImages || 6;
  const scrollAmount = opts.scrollAmount || -8; // negative = down
  const dryRun = !!opts.dryRun;

  // Screen geometry (for the far-right region).
  let screen = [2560, 1440];
  try {
    const png = await callBridge({ cmd: 'ping' }, { timeoutMs: 8000 });
    if (png && Array.isArray(png.screen)) screen = png.screen;
  } catch { /* keep default */ }
  const [W, H] = screen;
  const panelWidth = opts.panelWidth || 470;
  const panelX = Number.isFinite(opts.panelX) ? opts.panelX : Math.max(0, W - panelWidth);
  const topY = Number.isFinite(opts.topY) ? opts.topY : 96;
  const bottomMargin = Number.isFinite(opts.bottomMargin) ? opts.bottomMargin : 48;
  const region = [panelX, topY, panelWidth, Math.max(200, H - topY - bottomMargin)];
  const scrollAt = { x: panelX + Math.floor(panelWidth / 2), y: topY + Math.floor((H - topY - bottomMargin) / 2) };

  // Target devices: an explicit {slug, load_path} list (e.g. the digest-driven
  // sweep) takes precedence; otherwise enumerate /Game/Creative/Devices BPs.
  let devices;
  if (Array.isArray(opts.devices) && opts.devices.length) {
    devices = opts.devices.map((d) => ({ name: d.name || d.slug, load_path: d.load_path, slug: d.slug }));
  } else {
    const en = await runEditorPython(buildListDeviceClassesLite({ filter }), { timeoutMs: 90000 });
    if (!en.ok) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'enumerate failed', detail: en }, null, 2) }], isError: true };
    }
    devices = (en.result && en.result.devices) || [];
  }
  if (limit) devices = devices.slice(0, limit);

  const nas = loadNasConfig();
  const nasOpt = nasOptional();
  const nasRoot = nasOpt.enabled && nas.outRoot ? `${nas.outRoot.replace(/[\\/]+$/, '')}\\device-panels` : '';
  const localRoot = STAGE;

  if (dryRun) {
    return { content: [{ type: 'text', text: JSON.stringify({ planned: devices.length, region, screen, local_root: localRoot, nas_root: nasRoot || '(local only; NAS optional)', sample: devices.slice(0, 30).map((d) => slugify(d.name)) }, null, 2) }] };
  }

  const summary = { total: devices.length, captured: 0, images: 0, failed: 0, region, panelX, panelWidth, local_root: localRoot, nas_root: nasRoot || null, nas: nasOpt.enabled ? 'copied' : nasOpt.reason, failures: [] };
  for (const d of devices) {
    const slug = d.slug || slugify(d.name);
    const outDir = nasRoot ? `${nasRoot}\\${slug}` : join(localRoot, slug);
    let placed = null;
    try {
      const pr = await runEditorPython(buildPlaceAndSelect({ loadPath: d.load_path, label: `VC_Panel_${slug}` }), { timeoutMs: 45000 });
      if (!pr.ok || !pr.result || pr.result.error) {
        summary.failed++; summary.failures.push({ name: d.name, error: (pr.result && pr.result.error) || pr.error || 'place failed' }); continue;
      }
      placed = pr.result.path;
      try { mkdirSync(outDir, { recursive: true }); } catch { /* exists */ }
      await sleep(800); // let the Details panel populate (no Escape — it deselects)

      let n = 0; let prevB64 = '';
      for (let i = 0; i < maxImages; i++) {
        const shot = await callBridge({ cmd: 'screenshot', region }, { timeoutMs: 20000 });
        if (!shot || shot.ok === false || !shot.base64) break;
        if (shot.base64 === prevB64) break; // panel stopped scrolling
        prevB64 = shot.base64;
        n += 1;
        // Descriptive, SEO-friendly file name (not 01.png): <slug>-details-panel-N.png.
        const fileName = `${slug}-details-panel-${n}.png`;
        writeFileSync(join(outDir, fileName), Buffer.from(shot.base64, 'base64'));
        summary.images++;
        // scroll down inside the panel for the next slice
        await callBridge({ cmd: 'scroll', amount: scrollAmount, x: scrollAt.x, y: scrollAt.y }, { timeoutMs: 10000 });
        await sleep(350);
      }
      if (n > 0) summary.captured++;
      else { summary.failed++; summary.failures.push({ name: d.name, error: 'no image captured' }); }
    } catch (e) {
      summary.failed++; summary.failures.push({ name: d.name, error: e.message });
    } finally {
      if (placed) { try { await runEditorPython(buildDeleteByPath({ path: placed }), { timeoutMs: 30000 }); } catch { /* ignore */ } }
    }
  }
  summary.failures = summary.failures.slice(0, 25);
  return { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }], isError: summary.captured === 0 && summary.total > 0 };
}

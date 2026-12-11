// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// CLIENT convert_mesh_to_vcol — MASK/BAKE vertex-color convert in the live
// UEFN editor. Injects client/vcol_convert.py via the pyrelay. Optional
// CreativeProp wrap + CPD / Details color stamp.
//
// Recipe (must stay in the skill + tool result). Island asset names are
// arguments (master / familyMi), not a hardcoded material.
//   versioned Material graph — never assign to a mesh
//     → unversioned defaults instance (master)
//     → one family MI (familyMi)
//   MASK vcol: R=Primary G=Secondary B=Accent, A=wind 0–1 when windOnLeaves,
//   0,0,0,0=Base
//   CPD A=1: Base 0–3, Primary 4–7, Accent 20–23, Secondary 32–35
//   CreativeProp: duplicate BuildingProp, assign vcol SM + family MI,
//   stamp original atlas colors onto instance pickers AND CP_* A=1.

import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { SAFE_ACTORS_PY } from './safe-actors.js';

const PY_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'client', 'vcol_convert.py');

export const VCOL_MATERIAL_RECIPE = Object.freeze({
  graph: 'versioned Material (graph) — never assign to a mesh',
  defaults: 'unversioned defaults instance (pass master)',
  switches: { UseAlbedoTexture: false, UseChannelMasks: true },
  vcol: 'R=Primary G=Secondary B=Accent A=wind 0-1 when windOnLeaves; 0,0,0,0=Base',
  cpd: {
    '0-3': 'CP_BaseColor',
    '4-7': 'CP_PrimaryColor',
    '20-23': 'CP_AccentColor',
    '32-35': 'CP_SecondaryColor',
  },
  creativeProp:
    'Duplicate a BuildingProp template. Assign the vcol StaticMesh + family MI. '
    + 'Stamp sampled original atlas colors onto Details pickers '
    + '(BaseColor/PrimaryColor/SecondaryColor/AccentColor) AND the same RGB on CP_* with A=1. '
    + 'Never write those colors onto the shared family MI.',
});

export function vcolConvertConfig(args = {}) {
  return {
    meshPath: args.meshPath,
    mode: args.mode || 'MASK',
    destDir: args.destDir,
    familyMi: args.familyMi || '',
    master: args.master || '',
    replacePlaced: Boolean(args.replacePlaced),
    dryRun: Boolean(args.dryRun || args.exportFlatRegionInput),
    colorApply: args.colorApply || 'CPD',
    stampColors: args.stampColors !== false,
    saveLevel: args.saveLevel !== false,
    makeCreativeProp: Boolean(args.makeCreativeProp),
    templateProp: args.templateProp || '',
    creativePropDir: args.creativePropDir || '',
    creativePropName: args.creativePropName || '',
    decorationsMeshDir: args.decorationsMeshDir || '',
    skipLabels: Array.isArray(args.skipLabels) && args.skipLabels.length
      ? args.skipLabels
      : ['handle', 'utility'],
    quantize: args.quantize || 32,
    windOnLeaves: Boolean(args.windOnLeaves),
    windPainter: ['plant', 'reed', 'auto'].includes(args.windPainter) ? args.windPainter : 'plant',
    flatRegionPlan: args.flatRegionPlan ?? null,
    exportFlatRegionInput: args.exportFlatRegionInput || '',
  };
}

export function buildConvertMeshToVcol(args = {}) {
  const cfg = vcolConvertConfig(args);
  if (!cfg.meshPath) {
    throw new Error('meshPath is required');
  }
  if (cfg.exportFlatRegionInput && cfg.flatRegionPlan) {
    throw new Error('exportFlatRegionInput and flatRegionPlan are separate steps; export first, plan off-editor, then convert');
  }
  if (!cfg.destDir && !cfg.dryRun) {
    throw new Error('destDir is required unless dryRun');
  }
  if (cfg.makeCreativeProp && !cfg.templateProp) {
    throw new Error('makeCreativeProp requires templateProp (a BuildingProp to duplicate)');
  }
  const body = readFileSync(PY_PATH, 'utf8');
  const future = 'from __future__ import annotations\n';
  const rest = body.replace(future, '');
  // JSON in a Python assignment is invalid (false/null). json.loads a string.
  const jsonStr = JSON.stringify(JSON.stringify(cfg));
  return `${future}import json\n${SAFE_ACTORS_PY}\nCONFIG = json.loads(${jsonStr})\n` + rest;
}

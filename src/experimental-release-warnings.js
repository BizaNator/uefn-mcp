// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Read-only warnings. They never block publish, launch, or preflight ok.
// Enable Control Rigs in Verse may fail to launch. Experimental Perception and
// Loot Pool APIs cannot publish yet. Modifier-stack leftovers get the same
// non-blocking hint as the Verse error parser. UEFN 43.11 Creator Portal can
// report "Experimental editor setting(s)" when every Experimental Access
// option is off; that note is attached to each .uefnproject and does not
// change ok. Sports-car / vehicle spawner TeleportTo, and spawned fort_vehicle
// TeleportTo, followed by AssignDriver is a separate warning-only detector
// (src/sports-car-spawner-teleport.js) forwarded from here. It does not block.
// Details: get_skill('uefn-level-scripting').
//
// FORT-1204794 (Unconfirmed, UEFN 43.12) is not scanned. An array literal of
// two subclasses that share a base and an interface infers []comparable or
// []any at the use site (error 3509). The elements are values, not
// constructors, and a class-header match cannot resolve imported interfaces
// or engine calls such as AddComponents without Verse type resolution. A
// heuristic would also flag arrays that compile. Pointer:
// get_skill('uefn-verse-pitfalls').

import { readdir, readFile, lstat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { modifierStackIssueFromLine, MODIFIER_STACK_43_HINT, stripVerseNoise } from './modifier-stack-43.js';
import { sportsCarSpawnerTeleportWarning } from './sports-car-spawner-teleport.js';
import { fortCharacterEntityRelevancyWarning } from './fort-character-entity-relevancy.js';
import { lintVerse } from './verse-lint.js';
import { componentOwnershipIssueFromSource, COMPONENT_OWNERSHIP_HINT } from './component-ownership-43.js';
import { awaitableEventIssueFromSource, VERSE_AWAITABLE_EVENT_HINT } from './awaitable-event-43.js';

const SKIP_DIRS = new Set([
  'saved', 'intermediate', 'deriveddatacache', 'binaries', '.git', 'node_modules', '.vs', '.idea',
]);
const MAX_FILES = 1500;
const MAX_BYTES = 512 * 1024;

const SIGHT = /\b(?:sight|hearing|touch)_(?:emitter|detector)\b/;
const PERCEPTION_USING = /using\s*\{[^}]*\/Perception\b/;
const LOOT_TABLE = /\bfort_loot_pool_[A-Za-z0-9_]*\b/;
const LOOT_USING = /using\s*\{[^}]*\bloot_pool\b/i;
const LOOT_TYPE = /:\s*loot_pool\b/;
const OLD_PERCEPTION_DEVICE = /\bperception_trigger_device\b/;

function compact(text) {
  return String(text || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function isEnabled(value) {
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'True';
}

export function controlRigVersePaths(node, path = '') {
  const hits = [];
  if (!node || typeof node !== 'object') return hits;
  if (Array.isArray(node)) {
    node.forEach((value, index) => hits.push(...controlRigVersePaths(value, `${path}[${index}]`)));
    return hits;
  }
  for (const [key, value] of Object.entries(node)) {
    const next = path ? `${path}.${key}` : key;
    if (isEnabled(value) && compact(next).includes('controlrig') && compact(next).includes('verse')) hits.push(next);
    hits.push(...controlRigVersePaths(value, next));
  }
  return [...new Set(hits)];
}

export function controlRigVerseInText(text) {
  const hits = [];
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    if (/^\s*[;#]/.test(line)) continue;
    const enabled = /=\s*(?:true|1)\b/i.test(line) || /:\s*true\b/i.test(line);
    if (!enabled) continue;
    const token = compact(line);
    if (token.includes('controlrig') && token.includes('verse')) hits.push(line.trim().slice(0, 180));
  }
  return hits;
}

function warning(id, message, file, skill) {
  return { id, severity: 'warning', blocks: false, file, message, skill };
}

export const PORTAL_EXPERIMENTAL_EDITOR_SETTINGS_ID = 'experimental_editor_settings_portal_43_11';

export const PORTAL_EXPERIMENTAL_EDITOR_SETTINGS_MESSAGE =
  'UEFN 43.11: Creator Portal can block publish with "Experimental editor setting(s)" even when every Experimental Access option is off. The check does not name a setting. Warning only; it does not change ok. Leave Experimental Access options unchanged. Details: get_skill(\'uefn-creator-publishing\') and get_skill(\'uefn-epic-update-troubleshooting\').';

export function warningsInVerse(source, file) {
  const text = stripVerseNoise(source);
  const out = [];
  const perception = SIGHT.test(text) || PERCEPTION_USING.test(text);
  const onlyOldDevice = OLD_PERCEPTION_DEVICE.test(text) && !perception;
  if (perception && !onlyOldDevice) {
    out.push(warning(
      'perception_experimental_43_10',
      '43.10 experimental Scene Graph Perception (sight, hearing, touch) cannot publish yet. Warning only. Details: get_skill(\'uefn-scene-graph-perception\'), child of get_skill(\'uefn-scene-building\').',
      file,
      'uefn-scene-graph-perception',
    ));
  }
  if (LOOT_TABLE.test(text) || LOOT_USING.test(text) || LOOT_TYPE.test(text)) {
    out.push(warning(
      'loot_pool_experimental_43_10',
      '43.10 experimental Loot Pool API cannot publish yet. Warning only. Confirm names with search_digest / get_symbol. Details: get_skill(\'uefn-loot-pools\') (alias loot-pool), child of get_skill(\'uefn-inventory\').',
      file,
      'uefn-loot-pools',
    ));
  }
  const modifier = modifierStackIssueFromLine(text);
  if (modifier) {
    out.push(warning('modifier_stack_43_10', MODIFIER_STACK_43_HINT, file, 'uefn-verse-pitfalls'));
  }
  const sportsCar = sportsCarSpawnerTeleportWarning(source, file);
  if (sportsCar) out.push(sportsCar);
  const relevancy = fortCharacterEntityRelevancyWarning(source, file);
  if (relevancy) out.push(relevancy);
  out.push(...lintVerse(source, file));
  if (componentOwnershipIssueFromSource(text)) {
    out.push(warning('component_ownership_43_10', COMPONENT_OWNERSHIP_HINT, file, 'uefn-scene-building'));
  }
  if (awaitableEventIssueFromSource(text)) {
    out.push(warning('verse_awaitable_event_43', VERSE_AWAITABLE_EVENT_HINT, file, 'uefn-verse-pitfalls'));
  }
  return out;
}

async function walk(root, dir, state) {
  if (state.files >= MAX_FILES || state.truncated) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (state.files >= MAX_FILES) {
      state.truncated = true;
      return;
    }
    const name = entry.name;
    if (!name || name === '.' || name === '..') continue;
    const absolute = join(dir, name);
    let stat;
    try {
      stat = await lstat(absolute);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      if (SKIP_DIRS.has(name.toLowerCase())) continue;
      await walk(root, absolute, state);
      continue;
    }
    if (!stat.isFile()) continue;
    const lower = name.toLowerCase();
    const rel = relative(root, absolute).split(sep).join('/');
    const verse = lower.endsWith('.verse');
    const project = lower.endsWith('.uefnproject') || lower.endsWith('.uplugin');
    const ini = lower.endsWith('.ini') && rel.toLowerCase().startsWith('config/');
    if (!verse && !project && !ini) continue;
    if (stat.size > MAX_BYTES) continue;
    state.files += 1;
    let text;
    try {
      text = await readFile(absolute, 'utf8');
    } catch {
      continue;
    }
    if (project || ini) {
      let paths = controlRigVerseInText(text);
      if (project) {
        try {
          paths = [...paths, ...controlRigVersePaths(JSON.parse(text))];
        } catch { /* text scan already ran */ }
      }
      if (paths.length) {
        state.warnings.push(warning(
          'control_rigs_in_verse_43_10',
          '43.10: experimental Enable Control Rigs in Verse may fail to launch. Warning only. Details: get_skill(\'uefn-epic-update-troubleshooting\') and get_skill(\'uefn-creator-publishing\').',
          rel,
          'uefn-epic-update-troubleshooting',
        ));
      }
    }
    if (lower.endsWith('.uefnproject')) {
      state.warnings.push(warning(
        PORTAL_EXPERIMENTAL_EDITOR_SETTINGS_ID,
        PORTAL_EXPERIMENTAL_EDITOR_SETTINGS_MESSAGE,
        rel,
        'uefn-creator-publishing',
      ));
    }
    if (verse) state.warnings.push(...warningsInVerse(text, rel));
  }
}

/** Project scan. `ok` is always true: warnings do not block. */
export async function scanExperimentalRelease(projectPath) {
  const empty = { ok: true, blocks: false, warnings: [], filesScanned: 0, truncated: false };
  if (!projectPath || typeof projectPath !== 'string') return { ...empty, skipped: 'no_project_path' };
  const state = { files: 0, truncated: false, warnings: [] };
  await walk(projectPath, projectPath, state);
  const seen = new Set();
  const warnings = [];
  for (const item of state.warnings) {
    const key = `${item.id}\0${item.file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    warnings.push(item);
  }
  return { ok: true, blocks: false, warnings, filesScanned: state.files, truncated: state.truncated };
}

if (process.argv.includes('--json')) {
  const index = process.argv.indexOf('--project');
  const project = index >= 0 ? process.argv[index + 1] : '';
  const result = await scanExperimentalRelease(project);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

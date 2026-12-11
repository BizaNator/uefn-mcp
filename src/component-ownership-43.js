// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// UEFN 43.10: adding a component that already belongs to another entity logs a
// warning and will become an error. Remove it from its entity first, or create
// a new component. https://dev.epicgames.com/documentation/en-us/fortnite/43-10-fortnite-ecosystem-updates-and-release-notes

import { stripVerseNoise } from './modifier-stack-43.js';

export const COMPONENT_OWNERSHIP_HINT =
  '43.10: adding a component that already belongs to another entity logs a warning and will become an error in a future release. Remove it from its entity first (RemoveComponent) or create a new component. Details: get_skill(\'uefn-scene-building\') and get_skill(\'uefn-verse-pitfalls\').';

const CONTAINERS = new Set(['array', 'map', 'option']);
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/;

export function verseCode(source) {
  return stripVerseNoise(source).replace(/#[^\n]*/g, ' ');
}

function closer(text, openAt, openChar, closeChar) {
  let depth = 0;
  for (let i = openAt; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function blankFreshArchetypes(text) {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '{') {
      out += text[i];
      continue;
    }
    const pre = out.match(/([A-Za-z_][A-Za-z0-9_]*)\s*$/);
    const kind = pre ? pre[1] : '';
    const end = closer(text, i, '{', '}');
    if (end < 0) {
      out += text.slice(i);
      break;
    }
    if (kind && !CONTAINERS.has(kind)) {
      out += ' ';
      i = end;
      continue;
    }
    out += text[i];
  }
  return out;
}

function identifiersIn(text) {
  return [...String(text || '').matchAll(new RegExp(`\\b(${IDENT.source})\\b`, 'g'))].map((match) => match[1]);
}

function parenArgs(text, from) {
  let i = from;
  while (i < text.length && text[i] !== '(' && text[i] !== '\n') i += 1;
  if (text[i] !== '(') return null;
  const end = closer(text, i, '(', ')');
  if (end < 0) return null;
  return { args: text.slice(i + 1, end), end };
}

function looksLikeOwnedInstance(ref) {
  return /:PersistentLevel\b/.test(ref) || /\.LevelEntity\b/.test(ref);
}

function refPath(value) {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  if (typeof value.refPath === 'string') return value.refPath.trim();
  if (typeof value.path === 'string') return value.path.trim();
  return '';
}

function firstItem(value) {
  if (Array.isArray(value)) return value.length ? value[0] : null;
  return value ?? null;
}

function instanceOwner(value) {
  const item = firstItem(value);
  if (!item || typeof item !== 'object') return '';
  return refPath(item.entity) || refPath(item.owner) || refPath(item.owningEntity) || refPath(item.sourceEntity);
}

/**
 * Verse source signals. Empty when a component is freshly constructed, added
 * back to the same entity, or removed before the add.
 */
export function componentOwnershipFindings(source) {
  const text = verseCode(source);
  const events = [];
  const bindRe = /(?:\bif\s*\(\s*|\bfor\s*\(\s*|\bset\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?::=|:|=)\s*([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*GetComponents?\b/g;
  let match;
  const bindAt = new Set();
  while ((match = bindRe.exec(text))) {
    const nameAt = match.index + match[0].indexOf(match[1]);
    const eq = text.indexOf(match[2], nameAt);
    const lineEnd = text.indexOf('\n', nameAt);
    const rhs = text.slice(eq, lineEnd === -1 ? text.length : lineEnd);
    if (/\bor\b/.test(rhs) && rhs.includes('{')) continue;
    bindAt.add(nameAt);
    events.push({ kind: 'bind', at: nameAt, name: match[1], source: match[2] });
  }
  const assignRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*:=/g;
  while ((match = assignRe.exec(text))) {
    if (bindAt.has(match.index)) continue;
    events.push({ kind: 'clear', at: match.index, name: match[1] });
  }
  const removeRe = /(?:([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*)?Remove(?:Component|FromEntity)\b/g;
  while ((match = removeRe.exec(text))) {
    const args = parenArgs(text, match.index + match[0].length);
    const names = new Set(args ? identifiersIn(blankFreshArchetypes(args.args)) : []);
    if (match[1] && /RemoveFromEntity$/.test(match[0])) names.add(match[1]);
    events.push({ kind: 'remove', at: match.index, names });
  }
  const addRe = /(?:([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*)?AddComponents?\b/g;
  while ((match = addRe.exec(text))) {
    const args = parenArgs(text, match.index + match[0].length);
    if (!args) continue;
    const visible = blankFreshArchetypes(args.args);
    const direct = [...visible.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*GetComponents?\b/g)].map((hit) => hit[1]);
    events.push({
      kind: 'add',
      at: match.index,
      target: match[1] || '',
      names: identifiersIn(visible),
      direct,
    });
  }
  events.sort((a, b) => a.at - b.at);
  const owned = new Map();
  const findings = [];
  for (const event of events) {
    if (event.kind === 'bind') {
      owned.set(event.name, { source: event.source, released: false });
      continue;
    }
    if (event.kind === 'clear') {
      owned.delete(event.name);
      continue;
    }
    if (event.kind === 'remove') {
      for (const name of event.names) {
        const row = owned.get(name);
        if (row) row.released = true;
      }
      continue;
    }
    const target = event.target;
    for (const source of event.direct) {
      if (source && source !== target) findings.push({ source, target, name: '' });
    }
    if (!target) continue;
    for (const name of event.names) {
      const row = owned.get(name);
      if (!row || row.released) continue;
      if (row.source && row.source === target) continue;
      findings.push({ source: row.source, target, name });
    }
  }
  return findings;
}

export function componentOwnershipIssueFromSource(source) {
  const findings = componentOwnershipFindings(source);
  if (!findings.length) return null;
  return {
    id: 'component_ownership_43_10',
    skill: 'uefn-scene-building',
    also: 'uefn-verse-pitfalls',
    hint: COMPONENT_OWNERSHIP_HINT,
    summary: COMPONENT_OWNERSHIP_HINT,
    signals: ['component_already_owned'],
    blocks: false,
    severity: 'warning',
    liveTested: false,
    findings,
  };
}

/**
 * Editor/log warning. Needs already + component + entity in one belongs-clause
 * so "this entity already has a mesh component" does not match.
 */
export function componentOwnershipLogIssue(line) {
  const text = String(line ?? '');
  const clause = /\bcomponents?\b[\s\S]{0,80}\balready\b[\s\S]{0,40}\bbelong(?:s|ing)?\b[\s\S]{0,60}\bentit(?:y|ies)\b|\balready\b[\s\S]{0,40}\bbelong(?:s|ing)?\b[\s\S]{0,60}\bentit(?:y|ies)\b[\s\S]{0,80}\bcomponents?\b/i;
  if (!clause.test(text)) return null;
  return {
    id: 'component_ownership_43_10',
    skill: 'uefn-scene-building',
    also: 'uefn-verse-pitfalls',
    hint: COMPONENT_OWNERSHIP_HINT,
    summary: COMPONENT_OWNERSHIP_HINT,
    signals: ['component_already_owned'],
    blocks: false,
    severity: 'warning',
    liveTested: false,
    line: text.trim(),
    autoDelete: false,
  };
}

function stringField(comp, keys) {
  for (const key of keys) {
    const value = comp?.[key];
    const ref = refPath(value);
    if (ref) return ref;
  }
  return '';
}

/**
 * Decide how an entity component add should proceed.
 * `add` — class construction, the normal author path.
 * `remove_then_add` — the caller named the owning entity.
 * `error` — an existing instance with no entity to remove it from.
 */
export function planSceneGraphComponentAdd(comp, targetRef = '') {
  const classRef = refPath(comp?.class) || refPath(comp?.componentClass) || refPath(comp?.componentType);
  const explicit = firstItem(comp?.component ?? comp?.instance ?? comp?.componentHandle ?? comp?.component_handle ?? comp?.components);
  const hasExplicit = explicit != null && explicit !== '';
  const source = stringField(comp, ['sourceEntity', 'ownedBy', 'owner', 'owningEntity', 'fromEntity']) || instanceOwner(explicit);
  const classIsInstance = looksLikeOwnedInstance(classRef);
  const explicitIsInstance = hasExplicit && (typeof explicit !== 'string' || looksLikeOwnedInstance(explicit) || explicit !== classRef);
  const target = refPath(targetRef) || String(targetRef || '');
  if (!source && !classIsInstance && !explicitIsInstance) return { action: 'add' };
  if (source && target && source === target && !classIsInstance) return { action: 'add' };
  if (source && classRef && !classIsInstance) return { action: 'remove_then_add', source, classRef };
  return { action: 'error', error: COMPONENT_OWNERSHIP_HINT };
}

export function isSceneGraphComponentAdd(target) {
  const tool = String(target?.tool || '');
  if (!/^(?:AddComponents?|add_component)$/.test(tool)) return false;
  const toolset = String(target?.toolset || '');
  if (/ActorToolset|UMGToolSet|Niagara/i.test(toolset)) return false;
  if (/EntityToolset|SceneGraph|PrefabToolset/i.test(toolset)) return true;
  const args = target?.arguments;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  return args.entity != null && (
    args.component != null || args.components != null || args.componentClass != null
    || args.componentHandle != null || args.component_handle != null
  );
}

/** Epic relay guard. Returns null when the add creates a new component. */
export function guardOwnedSceneGraphAdd(target) {
  if (!isSceneGraphComponentAdd(target)) return null;
  const args = target.arguments && typeof target.arguments === 'object' ? target.arguments : {};
  const plan = planSceneGraphComponentAdd({
    class: refPath(args.componentClass) || refPath(args.componentType) || refPath(args.class),
    componentClass: args.componentClass,
    componentType: args.componentType,
    sourceEntity: refPath(args.sourceEntity) || refPath(args.ownedBy) || refPath(args.owner) || refPath(args.owningEntity) || refPath(args.fromEntity) || instanceOwner(args.component),
    component: args.component || args.components || args.componentHandle || args.component_handle || null,
  }, refPath(args.entity));
  if (plan.action === 'add') return null;
  return { ok: false, code: 'component_already_owned', error: COMPONENT_OWNERSHIP_HINT };
}

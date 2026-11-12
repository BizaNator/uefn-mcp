// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// 43.10 modifier-stack migration hint. Detects the removed position argument
// and the removed Fixed Angle / Fixed Point / Orbit camera modifiers.

export const MODIFIER_STACK_43_HINT =
  '43.10: AddModifier no longer takes a position. FirstPosition, LastPosition, and rational positions are gone; add modifiers in the order they should run. Fixed Angle, Fixed Point, and Orbit camera modifiers are replaced by the small-piece modifiers. A user camera_modifier is not locally predicted and moves the whole camera stack to the server. Experimental; islands that use it cannot publish yet. Confirm with search_digest / get_symbol. Details: get_skill(\'uefn-verse-pitfalls\') and get_skill(\'uefn-scene-building\').';

const POSITION_NAME = /\b(FirstPosition|LastPosition)\b/;
const REMOVED_CAMERA = /\b(fixed_angle_camera_modifier|fixed_point_camera_modifier|orbit_camera_modifier)\b/i;
const REMOVED_CAMERA_PHRASE = /\bFixed\s+Angle\b|\bFixed\s+Point\b|\bOrbit\s+Camera\b/;

export function stripVerseNoise(source) {
  return String(source || '')
    .replace(/<#[\s\S]*?#>/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"/g, ' ')
    .replace(/'(?:\\.|[^'\\])*'/g, ' ');
}

function addModifierArgumentLists(text) {
  const lists = [];
  const re = /\bAddModifier\b/g;
  let match;
  while ((match = re.exec(text))) {
    let i = match.index + match[0].length;
    while (text[i] === ' ' || text[i] === '\n' || text[i] === '\r' || text[i] === '\t') i += 1;
    if (text[i] !== '(') continue;
    let depth = 0;
    for (let j = i; j < text.length; j += 1) {
      const ch = text[j];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          lists.push(text.slice(i + 1, j));
          break;
        }
      }
    }
  }
  return lists;
}

function splitTopLevel(args) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < args.length; i += 1) {
    const ch = args[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(args.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(args.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/**
 * Signals in Verse source or a compiler line. Empty when the text is the
 * 43.10 one-argument AddModifier form.
 */
export function modifierStackSignals(source) {
  const text = stripVerseNoise(source);
  const signals = [];
  if (POSITION_NAME.test(text)) signals.push('position_constant');
  const calls = addModifierArgumentLists(text);
  for (const args of calls) {
    const parts = splitTopLevel(args);
    if (parts.length < 2) continue;
    signals.push('add_modifier_position');
    if (/\brational\b/.test(parts[0]) || /^\d+\s*\/\s*\d+/.test(parts[0])) signals.push('rational_position');
  }
  if (REMOVED_CAMERA.test(text)) signals.push('removed_camera_modifier');
  if (REMOVED_CAMERA_PHRASE.test(text) && /\b(camera|modifier)\b/i.test(text)) signals.push('removed_camera_phrase');
  return [...new Set(signals)];
}

export function modifierStackIssueFromLine(line) {
  const text = String(line ?? '');
  const signals = modifierStackSignals(text);
  if (!signals.length) return null;
  return {
    id: 'modifier_stack_43_10',
    skill: 'uefn-verse-pitfalls',
    also: 'uefn-scene-building',
    hint: MODIFIER_STACK_43_HINT,
    summary: MODIFIER_STACK_43_HINT,
    signals,
    blocks: false,
    liveTested: false,
    line: text.trim(),
    autoDelete: false,
  };
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Heuristic, lexical Verse parser for the local symbol graph (graph toolset).
// It is NOT the Verse compiler. It reads one file at a time, line by line, and
// records declarations plus the names each declaration mentions. Resolution of
// those names into edges happens later in graph.js, where every edge is labelled
// resolved / guessed / ambiguous / unknown.
//
// Known blind spots (documented in the hosted verse-dependency-audit skill):
// - brace-form bodies (`class{ ... }` on one line) and multi-line signatures are
//   only partly understood;
// - no type inference: a receiver whose type is not written down is unknown;
// - overloads are told apart by line only, never by argument types;
// - macros / attributes other than @editable are ignored;
// - anything not written in the file (editor bindings, asset refs, reflection)
//   is invisible here.

export const PARSER_VERSION = 1;

const TYPE_KINDS = new Set(['class', 'struct', 'interface', 'enum', 'module']);

export const KEYWORDS = new Set([
  'if', 'then', 'else', 'for', 'loop', 'case', 'set', 'return', 'break', 'block', 'spawn',
  'sync', 'race', 'rush', 'branch', 'defer', 'array', 'map', 'option', 'not', 'and', 'or',
  'var', 'where', 'using', 'class', 'struct', 'interface', 'enum', 'module', 'external',
  'false', 'true', 'Self', 'super', 'self', 'of', 'do', 'until', 'at', 'with', 'in', 'is',
  'tuple', 'weak_map', 'generator', 'type', 'subtype', 'castable_subtype', 'concrete', 'override',
  'public', 'private', 'protected', 'internal', 'final', 'abstract', 'native', 'decides',
  'transacts', 'suspends', 'computes', 'converges', 'reads', 'writes', 'allocates',
  'localizes', 'unique', 'epic_internal', 'persistable', 'scoped', 'inline', 'varies',
]);

/** Verse built-in types: references to these are dropped, not counted as unknown. */
export const BUILTIN_TYPES = new Set([
  'int', 'float', 'logic', 'string', 'char', 'char32', 'void', 'any', 'comparable', 'rational',
  'message', 'event', 'sticky_event', 'subscribable', 'cancelable', 'listenable', 'awaitable',
  'signalable', 'task', 'type', 'false', 'true', 'none',
]);

/**
 * Replace comment and string-literal text with spaces, keeping newlines and
 * column positions so line numbers still match. Handles `# line`, nested
 * `<# block #>`, and "strings" with \ escapes. `{expr}` inside a string is
 * kept so interpolated calls are still seen.
 */
export function maskSource(src) {
  const out = src.split('');
  let i = 0;
  let depth = 0; // block comment depth
  let inStr = false;
  let interp = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (depth > 0) {
      if (c === '<' && next === '#') { depth++; out[i] = out[i + 1] = ' '; i += 2; continue; }
      if (c === '#' && next === '>') { depth--; out[i] = out[i + 1] = ' '; i += 2; continue; }
      if (c !== '\n') out[i] = ' ';
      i++; continue;
    }
    if (inStr && interp === 0) {
      if (c === '\\') { out[i] = ' '; if (next && next !== '\n') out[i + 1] = ' '; i += 2; continue; }
      if (c === '{') { interp = 1; i++; continue; }
      if (c === '"') { inStr = false; i++; continue; }
      if (c !== '\n') out[i] = ' ';
      i++; continue;
    }
    if (inStr && interp > 0) {
      if (c === '{') interp++;
      else if (c === '}') { interp--; i++; continue; }
    }
    if (c === '<' && next === '#') { depth = 1; out[i] = out[i + 1] = ' '; i += 2; continue; }
    if (c === '#') { while (i < n && src[i] !== '\n') { out[i] = ' '; i++; } continue; }
    if (c === '"' && !inStr) { inStr = true; interp = 0; i++; continue; }
    i++;
  }
  return out.join('');
}

const ID = '[A-Za-z_][A-Za-z0-9_]*';
const SPECS = '(?:<[^<>=]*>)*';
const RE_USING = /^using\s*\{\s*([^}]*)\}/;
const RE_TYPE_DECL = new RegExp(`^((?:@\\w+\\s+)*)(${ID})${SPECS}\\s*:=\\s*(class|struct|interface|enum|module)\\b(${SPECS})\\s*(?:\\(([^)]*)\\))?`);
const RE_FUNC = new RegExp(`^((?:@\\w+\\s+)*)(?:\\(\\s*(${ID})\\s*:\\s*(${ID})[^)]*\\)\\.)?(${ID})(${SPECS})\\s*\\(([^)]*)\\)\\s*((?:<[^<>]*>)*)\\s*(?::\\s*([^=]*?))?\\s*(:?=)`);
const RE_FIELD = new RegExp(`^((?:@\\w+\\s+)*)(var\\s+)?(${ID})(${SPECS})\\s*:\\s*([^=]+?)\\s*(?:=|$)`);
const RE_CONST_INFER = new RegExp(`^((?:@\\w+\\s+)*)(${ID})(${SPECS})\\s*:=\\s*(.*)$`);
const RE_ENUM_MEMBER = new RegExp(`^(${ID})\\s*(?:,|$)`);

function typeNamesIn(typeText) {
  const names = [];
  const re = new RegExp(ID, 'g');
  let m;
  while ((m = re.exec(typeText || ''))) {
    const t = m[0];
    if (BUILTIN_TYPES.has(t) || KEYWORDS.has(t)) continue;
    names.push(t);
  }
  return names;
}

function specList(text) {
  return [...String(text || '').matchAll(/<([^<>]*)>/g)].map((m) => m[1].trim()).filter(Boolean);
}

function parseParams(text) {
  const params = [];
  for (const part of String(text || '').split(',')) {
    const m = part.match(new RegExp(`^\\s*\\??(${ID})\\s*:\\s*(.+?)\\s*(?:=.*)?$`));
    if (m) params.push({ name: m[1], type: m[2].trim(), typeNames: typeNamesIn(m[2]) });
  }
  return params;
}

/**
 * Collect references from one masked line. ctx is the innermost declaration.
 * Returns refs shaped {relation, name, receiver?, line, event?}.
 */
function refsInLine(text, line) {
  const refs = [];
  // Event wiring first so the handler is not also a plain call.
  const sub = new RegExp(`(?:(${ID})\\.)?(${ID})\\.Subscribe\\s*\\(\\s*(?:(${ID})\\.)?(${ID})`, 'g');
  let m;
  const consumed = [];
  while ((m = sub.exec(text))) {
    refs.push({ relation: 'subscribes', name: m[4], receiver: m[3] || null, event: m[2], eventOwner: m[1] || null, line });
    consumed.push([m.index, m.index + m[0].length]);
  }
  const awaitRe = new RegExp(`(?:(${ID})\\.)?(${ID})\\.Await\\s*\\(`, 'g');
  while ((m = awaitRe.exec(text))) {
    refs.push({ relation: 'awaits', name: m[2], receiver: m[1] || null, line });
    consumed.push([m.index, m.index + m[0].length]);
  }
  const sig = new RegExp(`(?:(${ID})\\.)?(${ID})\\.Signal\\s*\\(`, 'g');
  while ((m = sig.exec(text))) {
    refs.push({ relation: 'emits', name: m[2], receiver: m[1] || null, line });
    consumed.push([m.index, m.index + m[0].length]);
  }
  const inConsumed = (pos) => consumed.some(([a, b]) => pos >= a && pos < b);
  // Calls: Name( or Name[ (failable), optionally Receiver.Name(
  const call = new RegExp(`(?:(${ID})\\s*\\.\\s*)?(${ID})${SPECS}\\s*[\\(\\[]`, 'g');
  while ((m = call.exec(text))) {
    if (inConsumed(m.index)) continue;
    const name = m[2];
    if (KEYWORDS.has(name) || BUILTIN_TYPES.has(name)) continue;
    const before = text.slice(0, m.index);
    // A preceding '.' that the regex did not take (e.g. Foo().Bar()) means an unknown receiver.
    const dotted = !m[1] && /\.\s*$/.test(before);
    refs.push({ relation: 'calls', name, receiver: m[1] || (dotted ? '?' : null), line });
  }
  // Archetype construction: type_name{ ... }
  const ctor = new RegExp(`(?<![.\\w])(${ID})\\s*\\{`, 'g');
  while ((m = ctor.exec(text))) {
    const name = m[1];
    if (KEYWORDS.has(name) || BUILTIN_TYPES.has(name) || name === 'using') continue;
    refs.push({ relation: 'uses_type', name, line });
  }
  // Type annotations inside bodies: X:type_name, and casts type_name[...] are calls above.
  const ann = new RegExp(`(?<![:=<>])\\b${ID}\\s*:\\s*(\\??(?:\\[\\])*\\??)(${ID})`, 'g');
  while ((m = ann.exec(text))) {
    const t = m[2];
    if (BUILTIN_TYPES.has(t) || KEYWORDS.has(t)) continue;
    refs.push({ relation: 'uses_type', name: t, line });
  }
  return refs;
}

/**
 * Parse one Verse file.
 * @param {string} src  raw file text
 * @param {string} relPath  path relative to the indexed root, forward slashes
 * @returns {{file:string, usings:{path:string,line:number}[], decls:object[], errors:object[]}}
 */
export function parseVerse(src, relPath) {
  const masked = maskSource(String(src).replace(/\r\n?/g, '\n'));
  const lines = masked.split('\n');
  const decls = [];
  const usings = [];
  const errors = [];
  const stack = []; // {indent, decl}
  let pendingAttrs = [];
  let lastDeclAtIndent = null;

  const fileDecl = { local: 0, kind: 'file', name: relPath, line: 1, parent: null, specifiers: [], refs: [] };
  decls.push(fileDecl);

  const current = () => (stack.length ? stack[stack.length - 1].decl : fileDecl);

  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const line = li + 1;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const indent = raw.length - raw.trimStart().length;
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = current();

    if (/^@\w+\s*$/.test(trimmed)) { pendingAttrs.push(trimmed.slice(1)); continue; }

    let m = trimmed.match(RE_USING);
    if (m) {
      usings.push({ path: m[1].trim(), line });
      continue;
    }

    const attrsFrom = (prefix) => [...pendingAttrs, ...[...String(prefix || '').matchAll(/@(\w+)/g)].map((x) => x[1])];

    m = trimmed.match(RE_TYPE_DECL);
    if (m) {
      const kind = m[3];
      const d = {
        local: decls.length, kind, name: m[2], line, parent: parent.local,
        specifiers: [...specList(trimmed.slice(0, trimmed.indexOf(':='))), ...specList(m[4])],
        attributes: attrsFrom(m[1]),
        bases: kind === 'module' ? [] : typeNamesIn(m[5] || ''),
        refs: [],
      };
      decls.push(d);
      pendingAttrs = [];
      const rest = trimmed.slice(m[0].length).trim();
      if (/^:\s*$/.test(rest) || rest === '') stack.push({ indent, decl: d });
      else if (rest.startsWith('{')) {
        errors.push({ line, message: `brace-form ${kind} body is only partly parsed` });
        d.braceForm = true;
      }
      lastDeclAtIndent = d;
      continue;
    }

    m = trimmed.match(RE_FUNC);
    if (m && !KEYWORDS.has(m[4])) {
      const params = parseParams(m[6]);
      const d = {
        local: decls.length, kind: 'function', name: m[4], line, parent: parent.local,
        specifiers: specList(m[5]), effects: specList(m[7]), attributes: attrsFrom(m[1]),
        params, returnType: (m[8] || '').trim(),
        extends: m[3] ? { receiverName: m[2], type: m[3] } : null,
        refs: [],
      };
      for (const p of params) for (const t of p.typeNames) d.refs.push({ relation: 'uses_type', name: t, line });
      for (const t of typeNamesIn(d.returnType)) d.refs.push({ relation: 'uses_type', name: t, line });
      if (d.extends && !BUILTIN_TYPES.has(d.extends.type)) d.refs.push({ relation: 'extends_type', name: d.extends.type, line });
      decls.push(d);
      pendingAttrs = [];
      const body = trimmed.slice(m[0].length).trim();
      if (body) d.refs.push(...refsInLine(body, line));
      stack.push({ indent, decl: d });
      lastDeclAtIndent = d;
      continue;
    }

    const inTypeBody = ['class', 'struct', 'interface', 'module', 'file'].includes(parent.kind);

    if (parent.kind === 'enum') {
      const em = trimmed.match(RE_ENUM_MEMBER);
      if (em) decls.push({ local: decls.length, kind: 'enum_value', name: em[1], line, parent: parent.local, specifiers: [], refs: [] });
      continue;
    }

    if (inTypeBody) {
      m = trimmed.match(RE_FIELD);
      if (m && !KEYWORDS.has(m[3])) {
        const typeText = m[5].trim();
        const d = {
          local: decls.length, kind: 'field', name: m[3], line, parent: parent.local,
          specifiers: specList(m[4]), attributes: attrsFrom(m[1]), mutable: Boolean(m[2]),
          type: typeText, typeNames: typeNamesIn(typeText), refs: [],
        };
        for (const t of d.typeNames) d.refs.push({ relation: 'uses_type', name: t, line });
        const eq = trimmed.indexOf('=');
        if (eq >= 0) d.refs.push(...refsInLine(trimmed.slice(eq + 1), line));
        decls.push(d);
        pendingAttrs = [];
        stack.push({ indent, decl: d });
        lastDeclAtIndent = d;
        continue;
      }
      m = trimmed.match(RE_CONST_INFER);
      if (m && !KEYWORDS.has(m[2])) {
        const d = {
          local: decls.length, kind: 'field', name: m[2], line, parent: parent.local,
          specifiers: specList(m[3]), attributes: attrsFrom(m[1]), mutable: false,
          type: '', typeNames: [], inferred: true, refs: refsInLine(m[4], line),
        };
        decls.push(d);
        pendingAttrs = [];
        stack.push({ indent, decl: d });
        continue;
      }
    }

    pendingAttrs = [];
    current().refs.push(...refsInLine(trimmed, line));
  }
  void lastDeclAtIndent;

  // Containment checks: mark anything at file level that is not a declaration.
  return { file: relPath, usings, decls, errors, parserVersion: PARSER_VERSION };
}

export function isTypeKind(kind) {
  return TYPE_KINDS.has(kind) && kind !== 'module';
}

// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Byte-preserving INI patcher for editor_settings_*.
//
// The file is handled as a "binary string" (latin1: one char per byte), so
// every byte we do not deliberately change round-trips exactly, whatever the
// file's encoding, line endings, comments or spacing. Only the value bytes of
// the selected keys change; a missing key gets one new line; a missing section
// gets one new block at the end. UTF-16 files are refused rather than guessed.
//
// Unreal config array syntax (+Key= / -Key= / .Key= / !Key) and duplicate
// sections or keys are refused for the keys we touch: we cannot patch them
// without guessing which line Unreal would honour.

import { createHash } from 'crypto';

export class IniPatchError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

const BOM_UTF8 = '\u00EF\u00BB\u00BF';

export function sha256(bin) {
  return createHash('sha256').update(Buffer.from(String(bin ?? ''), 'latin1')).digest('hex');
}

/** Buffer -> binary string. Refuses UTF-16 (BOM FF FE / FE FF). */
export function bufferToBinary(buf) {
  if (buf == null) return '';
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'latin1');
  if (b.length >= 2 && ((b[0] === 0xFF && b[1] === 0xFE) || (b[0] === 0xFE && b[1] === 0xFF))) {
    throw new IniPatchError('unsupported_encoding', 'INI is UTF-16; editor_settings only patches UTF-8 / ASCII INI files. Nothing was changed.');
  }
  return b.toString('latin1');
}

export function binaryToBuffer(bin) {
  return Buffer.from(String(bin ?? ''), 'latin1');
}

/** Split into lines that keep their terminators. Joining `.text + .eol` is the original. */
export function splitLines(bin) {
  const out = [];
  const src = String(bin ?? '');
  let i = 0;
  while (i < src.length) {
    const nl = src.indexOf('\n', i);
    if (nl < 0) {
      out.push({ text: src.slice(i), eol: '' });
      break;
    }
    const cr = nl > i && src[nl - 1] === '\r';
    out.push({ text: src.slice(i, cr ? nl - 1 : nl), eol: cr ? '\r\n' : '\n' });
    i = nl + 1;
  }
  return out;
}

export function joinLines(lines) {
  return lines.map((l) => l.text + l.eol).join('');
}

/** Dominant line ending; CRLF when the file has none (Windows editor default). */
export function dominantEol(lines) {
  let crlf = 0;
  let lf = 0;
  for (const l of lines) {
    if (l.eol === '\r\n') crlf++;
    else if (l.eol === '\n') lf++;
  }
  if (!crlf && !lf) return '\r\n';
  return lf > crlf ? '\n' : '\r\n';
}

function headerName(text, index) {
  const t = index === 0 && text.startsWith(BOM_UTF8) ? text.slice(BOM_UTF8.length) : text;
  const m = /^\s*\[([^\]]+)\]\s*$/.exec(t);
  return m ? m[1].trim() : null;
}

const KEY_LINE = /^(\s*)([+\-.!]?)([^=;#\s\[][^=]*?)(\s*)=(.*)$/;
const BANG_LINE = /^\s*!([^=;#\s]+)\s*$/;

/** Locate a section: { header, end } line indexes, or null. Throws on duplicate sections. */
export function findSection(lines, section) {
  let header = -1;
  for (let i = 0; i < lines.length; i++) {
    if (headerName(lines[i].text, i) === section) {
      if (header >= 0) {
        throw new IniPatchError('duplicate_section', `section [${section}] appears more than once; refusing to guess which one Unreal reads. Nothing was changed.`, { section });
      }
      header = i;
    }
  }
  if (header < 0) return null;
  let end = lines.length;
  for (let i = header + 1; i < lines.length; i++) {
    if (headerName(lines[i].text, i) !== null) { end = i; break; }
  }
  return { header, end };
}

/** Find `key` inside a located section. Returns { index, raw } or null. Throws on duplicates / array syntax. */
export function findKey(lines, sec, key) {
  const want = String(key).toLowerCase();
  let hit = null;
  for (let i = sec.header + 1; i < sec.end; i++) {
    const t = lines[i].text;
    const bang = BANG_LINE.exec(t);
    if (bang && bang[1].toLowerCase() === want) {
      throw new IniPatchError('unsupported_ini_syntax', `!${key} (array clear) in this section; refusing to patch ${key}. Nothing was changed.`, { key });
    }
    const m = KEY_LINE.exec(t);
    if (!m || m[3].toLowerCase() !== want) continue;
    if (m[2]) {
      throw new IniPatchError('unsupported_ini_syntax', `${m[2]}${key}= (Unreal array syntax) in this section; refusing to patch ${key}. Nothing was changed.`, { key });
    }
    if (hit) {
      throw new IniPatchError('duplicate_key', `${key} appears more than once in this section; refusing to guess. Nothing was changed.`, { key });
    }
    const lead = /^[ \t]*/.exec(m[5])[0];
    hit = { index: i, raw: m[5], lead, prefix: t.slice(0, t.length - m[5].length) };
  }
  return hit;
}

/** Read selected keys only. Never returns any other line. */
export function readKeys(bin, section, keys) {
  const lines = splitLines(bin);
  const sec = findSection(lines, section);
  const values = {};
  for (const key of keys) {
    if (!sec) { values[key] = { present: false }; continue; }
    const hit = findKey(lines, sec, key);
    values[key] = hit ? { present: true, raw: hit.raw } : { present: false };
  }
  return { section_exists: Boolean(sec), values };
}

/**
 * Apply `changes` = [{ section, key, raw }] to `bin`.
 * Returns { text, edits } where `edits` is the scoped record restore needs.
 */
export function applyPatch(bin, changes) {
  let text = String(bin ?? '');
  const edits = [];
  for (const ch of changes) {
    const { section, key, raw } = ch;
    if (/[\r\n]/.test(String(raw))) {
      throw new IniPatchError('invalid_value', `value for ${key} contains a line break`, { key });
    }
    const lines = splitLines(text);
    const eol = dominantEol(lines);
    const sec = findSection(lines, section);
    if (!sec) {
      // New section block at end of file.
      let prefix = '';
      if (text.length) {
        const last = lines[lines.length - 1];
        if (last.eol === '') prefix += eol; // terminate the final line
        if (last.text.trim() !== '') prefix += eol; // one blank separator line
      }
      const block = `${prefix}[${section}]${eol}${key}=${raw}${eol}`;
      text += block;
      edits.push({ section, key, before: { present: false }, after: { raw: String(raw) }, created_section: true, inserted: block });
      continue;
    }
    const hit = findKey(lines, sec, key);
    if (hit) {
      const line = lines[hit.index];
      const before = hit.raw;
      // Keep the spacing after '='; replace the value itself.
      line.text = hit.prefix + hit.lead + String(raw);
      text = joinLines(lines);
      edits.push({ section, key, before: { present: true, raw: before }, after: { raw: hit.lead + String(raw) } });
      continue;
    }
    // Insert after the last non-blank line of the section.
    let at = sec.header;
    for (let i = sec.header + 1; i < sec.end; i++) {
      if (lines[i].text.trim() !== '') at = i;
    }
    const prev = lines[at];
    let inserted;
    if (prev.eol === '') {
      inserted = `${eol}${key}=${raw}`;
      prev.eol = eol;
      lines.splice(at + 1, 0, { text: `${key}=${raw}`, eol: '' });
    } else {
      inserted = `${key}=${raw}${eol}`;
      lines.splice(at + 1, 0, { text: `${key}=${raw}`, eol });
    }
    text = joinLines(lines);
    edits.push({ section, key, before: { present: false }, after: { raw: String(raw) }, created_section: false, inserted });
  }
  return { text, edits };
}

/**
 * Undo `edits` (from applyPatch). Each touched key must still hold the value we
 * wrote, unless `force`; otherwise stale_preimage. Bytes we did not write stay.
 */
export function revertPatch(bin, edits, { force = false } = {}) {
  let text = String(bin ?? '');
  for (const ed of [...edits].reverse()) {
    const lines = splitLines(text);
    const sec = findSection(lines, ed.section);
    const hit = sec ? findKey(lines, sec, ed.key) : null;
    if (!hit) {
      if (force) continue;
      throw new IniPatchError('stale_preimage', `${ed.key} is no longer in [${ed.section}]; the file changed since the receipt. Nothing was restored.`, { key: ed.key });
    }
    if (hit.raw !== ed.after.raw && !force) {
      throw new IniPatchError('stale_preimage', `${ed.key} is now ${JSON.stringify(hit.raw)}, not the ${JSON.stringify(ed.after.raw)} this receipt wrote; something else changed it. Nothing was restored.`, { key: ed.key, current: hit.raw, expected: ed.after.raw });
    }
    if (ed.before.present) {
      lines[hit.index].text = hit.prefix + ed.before.raw;
      text = joinLines(lines);
      continue;
    }
    if (ed.created_section && text.endsWith(ed.inserted)) {
      text = text.slice(0, text.length - ed.inserted.length);
      continue;
    }
    if (!ed.created_section && ed.inserted) {
      const lineStr = lines[hit.index].text + lines[hit.index].eol;
      if (ed.inserted === lineStr) {
        lines.splice(hit.index, 1);
        text = joinLines(lines);
        continue;
      }
      // Inserted at EOF with a leading line break.
      const prevIdx = hit.index - 1;
      if (prevIdx >= 0 && hit.index === lines.length - 1 && lines[hit.index].eol === '' && ed.inserted === lines[prevIdx].eol + lines[hit.index].text) {
        lines[prevIdx].eol = '';
        lines.splice(hit.index, 1);
        text = joinLines(lines);
        continue;
      }
    }
    // Fallback: drop only the key line.
    lines.splice(hit.index, 1);
    text = joinLines(lines);
  }
  return { text };
}

/** Parse a raw INI value as the registry type. Returns { ok, value } . */
export function parseTyped(type, raw) {
  if (raw == null) return { ok: false };
  const s = String(raw).trim();
  if (type === 'bool') {
    const l = s.toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(l)) return { ok: true, value: true };
    if (['false', '0', 'no', 'off'].includes(l)) return { ok: true, value: false };
    return { ok: false };
  }
  return { ok: false };
}

/** Typed value -> INI text. Throws type_mismatch. */
export function formatTyped(type, value, key = '') {
  if (type === 'bool') {
    if (typeof value !== 'boolean') {
      throw new IniPatchError('type_mismatch', `${key || 'value'} is a bool setting; pass true or false (got ${JSON.stringify(value)})`, { key });
    }
    return value ? 'True' : 'False';
  }
  throw new IniPatchError('unsupported_type', `type ${type} is not supported`, { key });
}

import { CONFIG } from './config.js';

// VerseBuild: Error: C:/GameDev/.../file.verse(55,43, 55,60): Script error 3506: Unknown member `UW_CamcorderPower` in `VhsSystem`.
// Note: UEFN duplicates errors with slightly different formatting (extra space before colon). We deduplicate.
const VERSE_ERROR_RE = /^.*VerseBuild:\s*(Error|Warning):\s*(.+?\.verse)\((\d+),(\d+),\s*(\d+),(\d+)\)\s*:?\s*Script error (\d+):\s*(.+)$/;

// LogVerse: Error: Verse-Scripts-ResourceSystem-log_resources: (Rolling Back) DUPLICATE RESOURCE NAME ...
const RUNTIME_ERROR_RE = /^.*LogVerse:\s*(Error|Warning):\s*(.+)$/;

/**
 * Parse a single VerseBuild error/warning line.
 * Returns null if line doesn't match.
 */
export function parseVerseBuildLine(line) {
  const m = line.match(VERSE_ERROR_RE);
  if (!m) return null;

  const filePath = m[2].replace(/\\/g, '/');
  const shortPath = filePath.startsWith(CONFIG.projectRoot)
    ? filePath.slice(CONFIG.projectRoot.length)
    : filePath;

  return {
    severity: m[1].toLowerCase(),
    file: shortPath,
    fullPath: filePath,
    line: parseInt(m[3], 10),
    col: parseInt(m[4], 10),
    endLine: parseInt(m[5], 10),
    endCol: parseInt(m[6], 10),
    code: parseInt(m[7], 10),
    message: m[8].trim(),
  };
}

/**
 * Parse a LogVerse runtime error line.
 */
export function parseRuntimeErrorLine(line) {
  const m = line.match(RUNTIME_ERROR_RE);
  if (!m) return null;
  return {
    severity: m[1].toLowerCase(),
    message: m[2].trim(),
  };
}

/**
 * Deduplicate parsed errors. UEFN often emits the same error twice with
 * slightly different formatting (with/without extra space before colon).
 */
export function deduplicateErrors(errors) {
  const seen = new Set();
  return errors.filter(e => {
    const key = `${e.file}:${e.line}:${e.col}:${e.code}:${e.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

#!/usr/bin/env node
// Fail if install.ps1 / client/setup.ps1 / Get-EpicUpdateState.ps1 /
// Get-FortniteStudioComponents.ps1 would not parse on Windows PowerShell 5.1.
//
//   node scripts/check-ps1-parse.mjs
//
// Always scans for the 5.1 footguns that produced an earlier cascade
// (missing terminator at Default checkout):
//   * expandable here-strings (@" ... "@) with embedded ASCII "
//   * em dash / arrows / smart quotes (UTF-8 no BOM is read as ANSI on 5.1)
//
// When pwsh (or Windows powershell) is on PATH, also runs
// [System.Management.Automation.Language.Parser]::ParseFile and fails
// if the Parser reports any errors.

import { existsSync, readFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, '..');

export const DEFAULT_PS1_FILES = [
  'install.ps1',
  'client/setup.ps1',
  'client/relaunch_editor.ps1',
  'client/editor-lifecycle.ps1',
  'client/desktop-presence-peer.ps1',
  'client/machine-health-volumes.ps1',
  'skills/uefn-epic-update-troubleshooting/scripts/Get-EpicUpdateState.ps1',
  'skills/uefn-epic-update-troubleshooting/scripts/Get-FortniteStudioComponents.ps1',
  'skills/uefn-editor-dialogs/scripts/editor_dialogs.ps1',
  'client/play-to-device.ps1',
  'scripts/tray.ps1',
];

// UTF-8 sequences that Windows-1252 misreads as quote-like bytes (0x92/0x94).
export const UNSAFE_PS51_CHARS = /[—–―→←“”‘’]/u;

const HERE_STRING_RE = /@"\r?\n([\s\S]*?)\r?\n"@/g;

export function findExpandableHereStrings(src) {
  const hits = [];
  HERE_STRING_RE.lastIndex = 0;
  let m;
  while ((m = HERE_STRING_RE.exec(src))) {
    hits.push({
      start: m.index,
      body: m[1],
      hasEmbeddedQuote: m[1].includes('"'),
    });
  }
  return hits;
}

export function findUnsafePs51Chars(src) {
  const hits = [];
  for (let i = 0; i < src.length; i++) {
    if (UNSAFE_PS51_CHARS.test(src[i])) {
      const line = src.slice(0, i).split(/\r?\n/).length;
      hits.push({ line, char: src[i], code: src[i].codePointAt(0) });
    }
  }
  return hits;
}

export function lintPs1Source(src, label = 'script.ps1') {
  const errors = [];
  for (const h of findExpandableHereStrings(src)) {
    if (h.hasEmbeddedQuote) {
      const line = src.slice(0, h.start).split(/\r?\n/).length;
      errors.push(
        `${label}:${line}: expandable here-string contains embedded ASCII " (Windows PowerShell 5.1 parse cascade)`,
      );
    }
  }
  for (const h of findUnsafePs51Chars(src)) {
    errors.push(
      `${label}:${h.line}: unsafe Unicode U+${h.code.toString(16).toUpperCase()} ${JSON.stringify(h.char)} (use ASCII -- / -> on PS 5.1)`,
    );
  }
  return errors;
}

export function findPwsh() {
  if (process.env.PWSH && existsSync(process.env.PWSH)) return process.env.PWSH;
  const names = process.platform === 'win32'
    ? ['pwsh.exe', 'pwsh', 'powershell.exe']
    : ['pwsh', 'pwsh.exe'];
  const extras = [
    join(process.env.HOME || '', 'bin', 'pwsh'),
    '/usr/local/bin/pwsh',
    '/tmp/pwsh/pwsh',
    '/opt/microsoft/powershell/7/pwsh',
  ];
  for (const name of [...names, ...extras]) {
    if (!name || (name.includes('/') && !existsSync(name))) continue;
    const r = spawnSync(name, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], {
      encoding: 'utf8',
    });
    if (r.status === 0 && (r.stdout || '').trim()) return name;
  }
  return null;
}

function psSingleQuoted(path) {
  return "'" + String(path).replace(/'/g, "''") + "'";
}

export function parseFileWithPwsh(filePath, pwsh = findPwsh()) {
  if (!pwsh) return { skipped: true, errors: [], output: 'pwsh not on PATH' };
  const abs = resolve(filePath);
  const cmd = [
    '$errs = $null',
    `$null = [System.Management.Automation.Language.Parser]::ParseFile(${psSingleQuoted(abs)}, [ref]$null, [ref]$errs)`,
    'if ($errs -and $errs.Count -gt 0) {',
    '  $errs | ForEach-Object { $_.ToString() }',
    '  exit 1',
    '}',
    "Write-Output 'PARSE_OK'",
  ].join('; ');
  const r = spawnSync(pwsh, ['-NoProfile', '-Command', cmd], { encoding: 'utf8' });
  const output = `${r.stdout || ''}${r.stderr || ''}`.trim();
  if (r.status === 0 && output.includes('PARSE_OK')) {
    return { skipped: false, errors: [], output };
  }
  const errors = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l !== 'PARSE_OK');
  if (errors.length === 0) {
    errors.push(`Parser failed (exit ${r.status}): ${output || 'no output'}`);
  }
  return { skipped: false, errors, output };
}

export function checkPs1Files(relPaths = DEFAULT_PS1_FILES, root = REPO_ROOT) {
  const report = { files: [], errors: [], pwsh: findPwsh() };
  for (const rel of relPaths) {
    const abs = join(root, rel);
    const src = readFileSync(abs, 'utf8');
    const lint = lintPs1Source(src, rel);
    const parsed = parseFileWithPwsh(abs, report.pwsh);
    const file = { rel, lint, parsed };
    report.files.push(file);
    report.errors.push(...lint, ...parsed.errors.map((e) => `${rel}: ${e}`));
  }
  return report;
}

function main() {
  const report = checkPs1Files();
  if (report.pwsh) {
    console.log(`Parser: ${report.pwsh}`);
  } else {
    console.log('Parser: pwsh not on PATH (static 5.1 lint only)');
  }
  for (const f of report.files) {
    const parseNote = f.parsed.skipped ? 'skipped' : (f.parsed.errors.length ? 'FAIL' : 'ok');
    console.log(`  ${f.rel}: lint=${f.lint.length} parse=${parseNote}`);
  }
  if (report.errors.length) {
    for (const e of report.errors) console.error(`  FAIL ${e}`);
    process.exit(1);
  }
  console.log('PARSE_OK');
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main();
}

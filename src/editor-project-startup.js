// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// Invoked by the Windows lifecycle helper while it holds custody and has confirmed editor exit.

import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPatch, binaryToBuffer, bufferToBinary, readKeys, revertPatch, sha256 } from './editor-settings/ini-patch.js';
import { DEFAULT_INI_RELATIVE } from './editor-settings/registry.js';

const VALKYRIE_SECTION = '/Script/ValkyrieEditor.ValkyrieEditorConfig';
const EDITOR_STARTUP_SECTION = 'EditorStartup';

function readIni(path) {
  try {
    return readFileSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function startupPaths({ localAppData, projectFile, operationId }) {
  if (!localAppData || !isAbsolute(localAppData) || !projectFile || !win32.isAbsolute(projectFile)
    || win32.extname(projectFile).toLowerCase() !== '.uefnproject' || /["\r\n\0]/.test(projectFile)
    || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(operationId)) {
    throw new Error('Valid desktop profile, exact project path and lifecycle operation ID required');
  }
  const iniPath = join(localAppData, DEFAULT_INI_RELATIVE);
  return { iniPath, backupPath: `${iniPath}.bak-${operationId}` };
}

function startupPatch(previous, projectFile) {
  return applyPatch(previous, [
    { section: VALKYRIE_SECTION, key: 'ValkyrieLoadAtStartupMostRecentProject', raw: 'LastProject' },
    { section: VALKYRIE_SECTION, key: 'LastProjectFileName', raw: Buffer.from(projectFile.replaceAll('\\', '/')).toString('latin1') },
    { section: EDITOR_STARTUP_SECTION, key: 'bStartupWithLastProject', raw: 'True' },
    { section: EDITOR_STARTUP_SECTION, key: 'ValkyrieLoadAtStartupMostRecentProject', raw: 'LastProject' },
  ]);
}

const equalBytes = (a, b) => a === b || (a !== null && b !== null && a.equals(b));

function replaceIni(iniPath, temporary, before, after) {
  if (after === null) {
    if (!equalBytes(readIni(iniPath), before)) throw new Error('Editor startup INI changed during the operation');
    rmSync(iniPath);
    return;
  }
  writeFileSync(temporary, after, { flag: 'wx' });
  try {
    if (!equalBytes(readIni(iniPath), before)) throw new Error('Editor startup INI changed during the operation');
    renameSync(temporary, iniPath);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export function configureEditorProjectStartup(args) {
  const { projectFile, operationId } = args;
  const { iniPath, backupPath } = startupPaths(args);
  if (!statSync(projectFile, { throwIfNoEntry: false })?.isFile()) throw new Error('The requested .uefnproject must be an existing regular file');
  const original = readIni(iniPath);
  const previous = bufferToBinary(original);
  const { text } = startupPatch(previous, projectFile);
  if (text === previous) return { iniPath, changed: false, backupPath: null };

  mkdirSync(dirname(iniPath), { recursive: true });
  const previousSha256 = original === null ? 'absent' : sha256(previous);
  if (original !== null) writeFileSync(backupPath, original, { flag: 'wx' });
  const next = binaryToBuffer(text);
  try {
    replaceIni(iniPath, `${iniPath}.tmp-${operationId}`, original, next);
  } catch (error) {
    if (original !== null) rmSync(backupPath, { force: true });
    throw error;
  }
  try {
    if (!equalBytes(readIni(iniPath), next)) throw new Error('Editor startup INI readback differed from the intended settings');
  } catch (error) {
    try { completeEditorProjectStartup({ ...args, previousSha256, disposition: 'rollback' }); }
    catch (rollback) { throw new Error(`${error.message}; startup rollback incomplete: ${rollback.message}`); }
    throw error;
  }
  return { iniPath, changed: true, backupPath: original === null ? null : backupPath, previousSha256 };
}

export function completeEditorProjectStartup(args) {
  const { projectFile, operationId, previousSha256, disposition } = args;
  const { iniPath, backupPath } = startupPaths(args);
  if (!['verified', 'rollback'].includes(disposition) || !/^(?:absent|[0-9a-f]{64})$/.test(previousSha256)) {
    throw new Error('Invalid editor startup disposition or backup digest');
  }
  const hadIni = previousSha256 !== 'absent';
  if (disposition === 'rollback') {
    const original = hadIni ? readFileSync(backupPath) : null;
    const previous = bufferToBinary(original);
    if (hadIni && sha256(previous) !== previousSha256) throw new Error('Editor startup backup changed');
    const current = readIni(iniPath);
    if (!equalBytes(current, original)) {
      if (current === null) throw new Error('Editor startup INI disappeared during the operation');
      const prepared = startupPatch(previous, projectFile);
      let restored = original;
      if (!equalBytes(current, binaryToBuffer(prepared.text))) {
        const live = bufferToBinary(current);
        const edits = prepared.edits.filter(edit => {
          const value = readKeys(live, edit.section, [edit.key]).values[edit.key];
          return (edit.before.present !== value.present || edit.before.raw !== value.raw)
            && (!edit.before.present || edit.before.raw !== edit.after.raw);
        });
        restored = binaryToBuffer(revertPatch(live, edits).text);
      }
      if (!equalBytes(current, restored)) replaceIni(iniPath, `${iniPath}.restore-${operationId}`, current, restored);
      if (!equalBytes(readIni(iniPath), restored)) throw new Error('Editor startup INI rollback readback differed');
    }
  }
  if (hadIni) rmSync(backupPath, { force: true });
  return { status: disposition === 'verified' ? 'verified' : 'restored', backupPath: null };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [localAppData, projectFile, operationId, disposition, previousSha256] = process.argv.slice(2);
    const args = { localAppData, projectFile, operationId };
    const result = disposition === undefined
      ? configureEditorProjectStartup(args)
      : completeEditorProjectStartup({ ...args, disposition, previousSha256 });
    // Windows PowerShell 5.1 decodes native stdout with the console code page.
    console.log(JSON.stringify(result).replace(/[\u007f-\uffff]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

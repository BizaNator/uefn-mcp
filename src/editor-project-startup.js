// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// Invoked by the Windows lifecycle helper while it holds custody and has confirmed editor exit.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPatch, binaryToBuffer, bufferToBinary } from './editor-settings/ini-patch.js';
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

export function configureEditorProjectStartup({ localAppData, projectFile, operationId }) {
  if (!localAppData || !isAbsolute(localAppData) || !projectFile || !win32.isAbsolute(projectFile)
    || win32.extname(projectFile).toLowerCase() !== '.uefnproject' || /["\r\n\0]/.test(projectFile)
    || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(operationId)) {
    throw new Error('Valid desktop profile, exact project path and lifecycle operation ID required');
  }
  const iniPath = join(localAppData, DEFAULT_INI_RELATIVE);
  const original = readIni(iniPath);
  const previous = bufferToBinary(original);
  const { text } = applyPatch(previous, [
    { section: VALKYRIE_SECTION, key: 'ValkyrieLoadAtStartupMostRecentProject', raw: 'LastProject' },
    { section: VALKYRIE_SECTION, key: 'LastProjectFileName', raw: Buffer.from(projectFile.replaceAll('\\', '/')).toString('latin1') },
    { section: EDITOR_STARTUP_SECTION, key: 'bStartupWithLastProject', raw: 'True' },
    { section: EDITOR_STARTUP_SECTION, key: 'ValkyrieLoadAtStartupMostRecentProject', raw: 'LastProject' },
  ]);
  if (text === previous) return { iniPath, changed: false, backupPath: null };

  mkdirSync(dirname(iniPath), { recursive: true });
  const backupPath = original === null ? null : `${iniPath}.bak-${operationId}`;
  if (backupPath) writeFileSync(backupPath, original, { flag: 'wx' });
  const temporary = `${iniPath}.tmp-${operationId}`;
  const next = binaryToBuffer(text);
  writeFileSync(temporary, next, { flag: 'wx' });
  try {
    const current = readIni(iniPath);
    if (original === null ? current !== null : !current?.equals(original)) {
      throw new Error('Editor startup INI changed during preparation; no launch attempted');
    }
    renameSync(temporary, iniPath);
  } finally {
    rmSync(temporary, { force: true });
  }
  if (!readFileSync(iniPath).equals(next)) throw new Error('Editor startup INI readback differed from the intended settings');
  return { iniPath, changed: true, backupPath };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [localAppData, projectFile, operationId] = process.argv.slice(2);
    const result = configureEditorProjectStartup({ localAppData, projectFile, operationId });
    // Windows PowerShell 5.1 decodes native stdout with the console code page.
    console.log(JSON.stringify(result).replace(/[\u007f-\uffff]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { configureEditorProjectStartup } from '../src/editor-project-startup.js';
import { DEFAULT_INI_RELATIVE } from '../src/editor-settings/registry.js';

const valkyrie = '[/Script/ValkyrieEditor.ValkyrieEditorConfig]';
const projectFile = 'D:\\Islands\\New Island é\\New Island.uefnproject';

function fixture(t) {
  const localAppData = mkdtempSync(join(tmpdir(), 'uefn-project-startup-'));
  t.after(() => rmSync(localAppData, { recursive: true, force: true }));
  return { localAppData, iniPath: join(localAppData, DEFAULT_INI_RELATIVE), projectFile, operationId: randomUUID() };
}

test('updates only startup preferences and backs up the original bytes', t => {
  const opts = fixture(t);
  mkdirSync(dirname(opts.iniPath), { recursive: true });
  const original = Buffer.from(`\ufeff${valkyrie}\r\nValkyrieLoadAtStartupMostRecentProject=HomeScreen\r\nLastProjectFileName=\r\n; Grüße\r\n[EditorStartup]\r\nbStartupWithLastProject=False\r\n[Other]\nLastProjectFileName=Untouched\n`);
  writeFileSync(opts.iniPath, original);

  const result = configureEditorProjectStartup(opts);
  assert.equal(result.changed, true);
  assert.deepEqual(readFileSync(result.backupPath), original);
  assert.match(readFileSync(opts.iniPath, 'utf8'), /^\ufeff\[\/Script\/ValkyrieEditor\.ValkyrieEditorConfig\]\r\nValkyrieLoadAtStartupMostRecentProject=LastProject\r\nLastProjectFileName=D:\/Islands\/New Island é\/New Island\.uefnproject\r\n; Grüße\r\n\[EditorStartup\]\r\nbStartupWithLastProject=True\r\nValkyrieLoadAtStartupMostRecentProject=LastProject\r\n/m);
  assert.match(readFileSync(opts.iniPath, 'utf8'), /\[Other\]\nLastProjectFileName=Untouched\n/);
  assert.equal(configureEditorProjectStartup(opts).changed, false);
});

test('creates the project startup settings when the per-user INI is absent', t => {
  const opts = fixture(t);
  const result = configureEditorProjectStartup(opts);
  assert.equal(result.changed, true);
  assert.equal(result.backupPath, null);
  const text = readFileSync(opts.iniPath, 'utf8');
  assert.match(text, /ValkyrieLoadAtStartupMostRecentProject=LastProject\r\n/);
  assert.match(text, /\[EditorStartup\]\r\nbStartupWithLastProject=True\r\n/);
  assert.ok(text.includes('LastProjectFileName=D:/Islands/New Island é/New Island.uefnproject\r\n'));
});

test('updates the startup enum when an existing profile stores it under EditorStartup', t => {
  const opts = fixture(t);
  mkdirSync(dirname(opts.iniPath), { recursive: true });
  writeFileSync(opts.iniPath, '[EditorStartup]\r\nValkyrieLoadAtStartupMostRecentProject=HomeScreen\r\nbStartupWithLastProject=False\r\n');
  configureEditorProjectStartup(opts);
  assert.match(readFileSync(opts.iniPath, 'utf8'), /\[EditorStartup\]\r\nValkyrieLoadAtStartupMostRecentProject=LastProject\r\nbStartupWithLastProject=True\r\n/);
});

test('refuses ambiguous startup keys without changing the user INI', t => {
  const opts = fixture(t);
  mkdirSync(dirname(opts.iniPath), { recursive: true });
  const original = `${valkyrie}\nLastProjectFileName=first\nLastProjectFileName=second\n`;
  writeFileSync(opts.iniPath, original);
  assert.throws(() => configureEditorProjectStartup(opts), /more than once/);
  assert.equal(readFileSync(opts.iniPath, 'utf8'), original);
  assert.equal(existsSync(`${opts.iniPath}.bak-${opts.operationId}`), false);
});

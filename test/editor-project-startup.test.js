import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { configureEditorProjectStartup } from '../src/editor-project-startup.js';
import * as startup from '../src/editor-project-startup.js';
import { DEFAULT_INI_RELATIVE } from '../src/editor-settings/registry.js';

const valkyrie = '[/Script/ValkyrieEditor.ValkyrieEditorConfig]';
function fixture(t) {
  const localAppData = mkdtempSync(join(tmpdir(), 'uefn-project-startup-'));
  t.after(() => rmSync(localAppData, { recursive: true, force: true }));
  const projectFile = join(localAppData, 'New Island é 日本.uefnproject');
  writeFileSync(projectFile, '{}');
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
  assert.ok(readFileSync(opts.iniPath, 'utf8').startsWith(`\ufeff${valkyrie}\r\nValkyrieLoadAtStartupMostRecentProject=LastProject\r\nLastProjectFileName=${opts.projectFile.replaceAll('\\', '/')}\r\n; Grüße\r\n[EditorStartup]\r\nbStartupWithLastProject=True\r\nValkyrieLoadAtStartupMostRecentProject=LastProject\r\n`));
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
  assert.ok(text.includes(`LastProjectFileName=${opts.projectFile.replaceAll('\\', '/')}\r\n`));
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

test('refuses malformed, missing and non-file project paths before touching the INI', t => {
  const opts = fixture(t);
  const directory = join(opts.localAppData, 'Folder.uefnproject');
  mkdirSync(directory);
  for (const projectFile of ['relative.uefnproject', join(opts.localAppData, 'wrong.txt'), `${opts.projectFile}\0`, `${opts.projectFile}\r`, `${opts.projectFile}"`]) {
    assert.throws(() => configureEditorProjectStartup({ ...opts, projectFile }), /Valid desktop profile/);
  }
  for (const projectFile of [join(opts.localAppData, 'missing.uefnproject'), directory]) {
    assert.throws(() => configureEditorProjectStartup({ ...opts, projectFile }), /existing regular file/);
  }
  assert.equal(existsSync(opts.iniPath), false);
});

test('rolls back exactly and removes the consumed backup', t => {
  const opts = fixture(t);
  mkdirSync(dirname(opts.iniPath), { recursive: true });
  const original = Buffer.from('\ufeff[EditorStartup]\r\nbStartupWithLastProject=False\r\n; preserve é\r\n');
  writeFileSync(opts.iniPath, original);
  const prepared = configureEditorProjectStartup(opts);
  assert.equal(typeof startup.completeEditorProjectStartup, 'function', 'startup disposition entry point');
  const result = startup.completeEditorProjectStartup({ ...opts, previousSha256: prepared.previousSha256, disposition: 'rollback' });
  assert.equal(result.status, 'restored');
  assert.deepEqual(readFileSync(opts.iniPath), original);
  assert.equal(existsSync(prepared.backupPath), false);
});

test('removes a newly created INI on rollback and a backup after verified launch', t => {
  const opts = fixture(t);
  const fresh = configureEditorProjectStartup(opts);
  startup.completeEditorProjectStartup({ ...opts, previousSha256: fresh.previousSha256, disposition: 'rollback' });
  assert.equal(existsSync(opts.iniPath), false);

  writeFileSync(opts.iniPath, '[EditorStartup]\r\nbStartupWithLastProject=False\r\n');
  const prepared = configureEditorProjectStartup(opts);
  const selected = readFileSync(opts.iniPath);
  const result = startup.completeEditorProjectStartup({ ...opts, previousSha256: prepared.previousSha256, disposition: 'verified' });
  assert.equal(result.status, 'verified');
  assert.deepEqual(readFileSync(opts.iniPath), selected);
  assert.equal(existsSync(prepared.backupPath), false);
});

test('preserves unrelated edits and retains the backup on a conflicting startup edit', t => {
  const opts = fixture(t);
  mkdirSync(dirname(opts.iniPath), { recursive: true });
  writeFileSync(opts.iniPath, '[EditorStartup]\r\nbStartupWithLastProject=False\r\n');
  const prepared = configureEditorProjectStartup(opts);
  const edited = readFileSync(opts.iniPath, 'utf8') + '\r\n[Other]\r\nSetting=New\r\n';
  writeFileSync(opts.iniPath, edited);
  startup.completeEditorProjectStartup({ ...opts, previousSha256: prepared.previousSha256, disposition: 'rollback' });
  assert.match(readFileSync(opts.iniPath, 'utf8'), /bStartupWithLastProject=False\r\n/);
  assert.match(readFileSync(opts.iniPath, 'utf8'), /\[Other\]\r\nSetting=New\r\n/);
  assert.doesNotMatch(readFileSync(opts.iniPath, 'utf8'), /LastProjectFileName=/);

  const conflicted = configureEditorProjectStartup(opts);
  const newer = readFileSync(opts.iniPath, 'utf8').replace('LastProjectFileName=', 'LastProjectFileName=other-');
  writeFileSync(opts.iniPath, newer);
  assert.throws(() => startup.completeEditorProjectStartup({ ...opts, previousSha256: conflicted.previousSha256, disposition: 'rollback' }), /something else changed/);
  assert.equal(readFileSync(opts.iniPath, 'utf8'), newer);
  assert.equal(existsSync(conflicted.backupPath), true);
});

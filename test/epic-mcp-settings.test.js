import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import {
  DEFAULT_EPIC_MCP_URL,
  DEFAULT_EPIC_MCP_PORT,
  DEFAULT_EPIC_MCP_PATH,
  MCP_SETTINGS_SECTION,
  INI_METADATA,
  parseEpicMcpUrl,
  desiredEpicEditorSettings,
  epicUrlUsesPort8000,
  epicUrlFromMcpJson,
  upsertIniSection,
  parseIniSection,
  settingsMatch,
  applyEpicEditorMcpSettings,
  defaultEditorMcpIniPath,
  decodeIniBuffer,
} from '../src/epic-mcp-settings.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APPLY = join(ROOT, 'src', 'epic-mcp-settings.js');

const EXPORT_FIXTURE = [
  ';METADATA=(Diff=true, UseCommands=true)',
  '[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]',
  'ServerUrlPath=/mcp',
  'ServerPortNumber=8010',
  'bAutoStartServer=False',
  'bEnableToolSearch=True',
  '',
].join('\r\n');

describe('parseEpicMcpUrl', () => {
  it('defaults to 8010/mcp and does not treat a missing port as 80', () => {
    assert.equal(DEFAULT_EPIC_MCP_URL, 'http://127.0.0.1:8010/mcp');
    const d = parseEpicMcpUrl();
    assert.equal(d.port, DEFAULT_EPIC_MCP_PORT);
    assert.equal(d.path, DEFAULT_EPIC_MCP_PATH);
    assert.equal(d.host, '127.0.0.1');
    const noPort = parseEpicMcpUrl('http://127.0.0.1/mcp');
    assert.equal(noPort.port, 8010);
    assert.equal(noPort.path, '/mcp');
  });

  it('derives port and path from a custom uefn-epic URL', () => {
    const p = parseEpicMcpUrl('http://127.0.0.1:8022/mcp');
    assert.equal(p.port, 8022);
    assert.equal(p.path, '/mcp');
    const otherPath = parseEpicMcpUrl('http://127.0.0.1:8010/foo/');
    assert.equal(otherPath.path, '/foo');
    assert.equal(epicUrlUsesPort8000('http://127.0.0.1:8000/mcp'), true);
    assert.equal(epicUrlUsesPort8000(DEFAULT_EPIC_MCP_URL), false);
  });

  it('desired keys match the 2026-09-08 Editor Preferences export', () => {
    assert.deepEqual(desiredEpicEditorSettings(DEFAULT_EPIC_MCP_URL), {
      ServerUrlPath: '/mcp',
      ServerPortNumber: '8010',
      bAutoStartServer: 'False',
      bEnableToolSearch: 'True',
    });
  });
});

describe('upsertIniSection', () => {
  it('creates METADATA + section on an empty file', () => {
    const next = upsertIniSection('', MCP_SETTINGS_SECTION, desiredEpicEditorSettings());
    assert.match(next, /;METADATA=\(Diff=true, UseCommands=true\)/);
    const keys = parseIniSection(next, MCP_SETTINGS_SECTION);
    assert.deepEqual(keys, desiredEpicEditorSettings());
  });

  it('updates the export fixture in place without duplicating the section', () => {
    const next = upsertIniSection(EXPORT_FIXTURE, MCP_SETTINGS_SECTION, {
      ServerUrlPath: '/mcp',
      ServerPortNumber: '8022',
      bAutoStartServer: 'False',
      bEnableToolSearch: 'True',
    });
    assert.equal((next.match(/\[\/Script\/ModelContextProtocolEngine\.ModelContextProtocolSettings\]/g) || []).length, 1);
    assert.match(next, /ServerPortNumber=8022/);
    assert.match(next, /ServerUrlPath=\/mcp/);
    assert.match(next, /bEnableToolSearch=True/);
  });

  it('preserves other sections and unknown keys in the MCP section', () => {
    const src = [
      ';METADATA=(Diff=true, UseCommands=true)',
      '[SomeOther]',
      'KeepMe=1',
      '',
      `[${MCP_SETTINGS_SECTION}]`,
      'ServerUrlPath=/old',
      'ServerPortNumber=8000',
      'FutureKey=stay',
      'bAutoStartServer=True',
      'bEnableToolSearch=False',
      '',
      '[DetailMultiObjectNodeExpansion]',
      'ValkyrieEditorConfig=True',
      '',
    ].join('\n');
    const next = upsertIniSection(src, MCP_SETTINGS_SECTION, desiredEpicEditorSettings());
    const keys = parseIniSection(next, MCP_SETTINGS_SECTION);
    assert.equal(keys.ServerPortNumber, '8010');
    assert.equal(keys.ServerUrlPath, '/mcp');
    assert.equal(keys.FutureKey, 'stay');
    assert.equal(keys.bAutoStartServer, 'False');
    assert.equal(keys.bEnableToolSearch, 'True');
    assert.match(next, /\[SomeOther\]/);
    assert.match(next, /KeepMe=1/);
    assert.match(next, /\[DetailMultiObjectNodeExpansion\]/);
    assert.match(next, /ValkyrieEditorConfig=True/);
  });

  it('settingsMatch requires all four managed keys', () => {
    const desired = desiredEpicEditorSettings();
    assert.equal(settingsMatch(desired, desired), true);
    assert.equal(settingsMatch({ ...desired, ServerPortNumber: '8000' }, desired), false);
  });
});

describe('applyEpicEditorMcpSettings', () => {
  function tmpIni() {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-epic-ini-'));
    return { dir, ini: join(dir, 'EditorPerProjectUserSettings.ini') };
  }

  it('writes the export keys and is idempotent', () => {
    const { dir, ini } = tmpIni();
    try {
      const first = applyEpicEditorMcpSettings({ iniPath: ini, url: DEFAULT_EPIC_MCP_URL });
      assert.equal(first.ok, true);
      assert.equal(first.written, true);
      const text = readFileSync(ini, 'utf8');
      assert.equal(parseIniSection(text, MCP_SETTINGS_SECTION).ServerPortNumber, '8010');
      assert.match(text, new RegExp(INI_METADATA.replace(/[()=]/g, '\\$&')));
      const second = applyEpicEditorMcpSettings({ iniPath: ini, url: DEFAULT_EPIC_MCP_URL });
      assert.equal(second.ok, true);
      assert.equal(second.written, false);
      assert.equal(second.matched, true);
      assert.equal(second.changed, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads uefn-epic.url from island .mcp.json and backs up once', () => {
    const { dir, ini } = tmpIni();
    try {
      writeFileSync(ini, EXPORT_FIXTURE, 'utf8');
      const mcp = join(dir, '.mcp.json');
      writeFileSync(mcp, JSON.stringify({
        mcpServers: { 'uefn-epic': { type: 'http', url: 'http://127.0.0.1:8022/mcp' } },
      }));
      const first = applyEpicEditorMcpSettings({ iniPath: ini, mcpJsonPath: mcp });
      assert.equal(first.ok, true);
      assert.equal(first.written, true);
      assert.equal(first.settings.ServerPortNumber, '8022');
      assert.equal(existsSync(`${ini}.bak`), true);
      assert.match(readFileSync(`${ini}.bak`, 'utf8'), /ServerPortNumber=8010/);
      const second = applyEpicEditorMcpSettings({ iniPath: ini, mcpJsonPath: mcp });
      assert.equal(second.backedUp, false);
      assert.equal(epicUrlFromMcpJson(mcp), 'http://127.0.0.1:8022/mcp');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('dry-run does not write', () => {
    const { dir, ini } = tmpIni();
    try {
      const r = applyEpicEditorMcpSettings({
        iniPath: ini,
        url: DEFAULT_EPIC_MCP_URL,
        write: false,
      });
      assert.equal(r.ok, true);
      assert.equal(r.dryRun, true);
      assert.equal(r.written, false);
      assert.equal(existsSync(ini), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI --apply --ini writes JSON and the INI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-epic-cli-'));
    const ini = join(dir, 'EditorPerProjectUserSettings.ini');
    try {
      const r = spawnSync(process.execPath, [
        APPLY,
        '--apply',
        '--url', 'http://127.0.0.1:8010/mcp',
        '--ini', ini,
      ], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const payload = JSON.parse(r.stdout);
      assert.equal(payload.ok, true);
      assert.equal(payload.written, true);
      assert.equal(parseIniSection(readFileSync(ini, 'utf8'), MCP_SETTINGS_SECTION).ServerPortNumber, '8010');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaultEditorMcpIniPath is the WindowsEditor EditorPerProjectUserSettings.ini', () => {
    const p = defaultEditorMcpIniPath({ LOCALAPPDATA: 'C:\\Users\\Biza\\AppData\\Local' });
    assert.match(p.replace(/\\/g, '/'), /UnrealEditorFortnite\/Saved\/Config\/WindowsEditor\/EditorPerProjectUserSettings\.ini$/);
  });

  it('decodeIniBuffer handles UTF-8 and UTF-16 LE', () => {
    assert.equal(decodeIniBuffer(Buffer.from('abc', 'utf8')), 'abc');
    const le = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('Hi', 'utf16le')]);
    assert.equal(decodeIniBuffer(le), 'Hi');
  });
});

describe('docs name the INI write', () => {
  it('AGENTS / SETUP no longer treat Editor Preferences as a manual-only step', () => {
    const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
    const setup = readFileSync(join(ROOT, 'client', 'SETUP.md'), 'utf8');
    for (const text of [agents, setup]) {
      assert.match(text, /EditorPerProjectUserSettings\.ini/);
      assert.match(text, /ServerPortNumber/);
    }
    const stub = readFileSync(join(ROOT, 'skills', 'epic-valkyrie-mcp', 'SKILL.md'), 'utf8');
    assert.match(stub, /get_skill\('epic-valkyrie-mcp'\)/);
  });
});

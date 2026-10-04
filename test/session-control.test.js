import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import {
  ensureEditorKeybinds,
  keybindsIniPath,
  engineVersionFromInstall,
  KEYBIND_INSTALL,
  SESSION_ACTIONS,
  sessionControl,
  validateSessionChord,
} from '../src/session-control.js';

const HEADER = ';METADATA=(Diff=true, UseCommands=true)\n[UserDefinedChords]\n';

function tmpIni() {
  const root = mkdtempSync(join(tmpdir(), 'uefn-keybinds-'));
  const dir = join(root, 'UnrealEditorFortnite', 'Saved', 'Config', 'WindowsEditor');
  mkdirSync(dir, { recursive: true });
  return { root, ini: join(dir, 'EditorKeyBindings.ini') };
}

describe('SESSION_ACTIONS / KEYBIND_INSTALL', () => {
  it('includes teleport_player_to_viewport as a default action', () => {
    assert.ok(SESSION_ACTIONS.includes('teleport_player_to_viewport'));
    assert.ok(SESSION_ACTIONS.includes('push_changes'));
    assert.ok(SESSION_ACTIONS.includes('launch_session'));
  });

  it('binds Teleport Player To Viewport under ValkyrieFortniteEditor only', () => {
    const teleport = KEYBIND_INSTALL.filter((r) => r.cmd === 'ValkyrieTeleportPlayerViewport');
    assert.equal(teleport.length, 1);
    assert.equal(teleport[0].ctx, 'ValkyrieFortniteEditor');
    assert.equal(teleport[0].key, 'F8');
    const session = KEYBIND_INSTALL.filter((r) => r.cmd !== 'ValkyrieTeleportPlayerViewport');
    assert.ok(session.length > 0);
    assert.ok(session.every((r) => r.ctx === 'MainFrame'));
    const py = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', 'client', 'init_unreal.py'),
      'utf8'
    );
    assert.match(
      py,
      /\("ValkyrieFortniteEditor", "ValkyrieTeleportPlayerViewport", "F8"\)/
    );
    assert.equal(py.includes('ValkyrieFortniteEditorToolbar'), false);
  });
});

describe('session dispatch conflict guard', () => {
  let root;
  let ini;
  let prior;
  beforeEach(() => {
    ({ root, ini } = tmpIni());
    prior = process.env.UEFN_SESSION_HOTKEYS;
    delete process.env.UEFN_SESSION_HOTKEYS;
  });
  afterEach(() => {
    if (prior === undefined) delete process.env.UEFN_SESSION_HOTKEYS;
    else process.env.UEFN_SESSION_HOTKEYS = prior;
    rmSync(root, { recursive: true, force: true });
  });

  const syncRow = (key = 'F5', control = false) => 'UserDefinedChords=' + JSON.stringify({
    BindingContext: 'MainFrame', CommandName: 'SyncContent', ChordIndex: 0,
    Control: control, Alt: false, Shift: false, Command: false, Key: key,
  }).replaceAll('{', '~OpenBracket~').replaceAll('}', '~CloseBracket~').replaceAll('"', '~Quote~') + '\n';

  it('sends no default refresh input even without an ini', async () => {
    let called = false;
    const out = await sessionControl({ action: 'refresh_session', iniPath: ini, bridge: async () => { called = true; } });
    assert.equal(out.isError, true);
    assert.equal(called, false);
    assert.match(out.content[0].text, /No input sent/);
  });

  it('rejects the observed F5 SyncContent override before bridge dispatch', async () => {
    writeFileSync(ini, HEADER + syncRow());
    process.env.UEFN_SESSION_HOTKEYS = JSON.stringify({ refresh_session: ['f5'] });
    let called = false;
    const out = await sessionControl({ action: 'refresh_session', iniPath: ini, bridge: async () => { called = true; } });
    assert.equal(out.isError, true);
    assert.equal(called, false);
    assert.match(out.content[0].text, /MainFrame.SyncContent/);
  });

  it('checks the same collision for other actions and modifiers', async () => {
    writeFileSync(ini, HEADER + syncRow('F9', true));
    process.env.UEFN_SESSION_HOTKEYS = JSON.stringify({ launch_session: ['control_l', 'f9'] });
    const out = await sessionControl({ action: 'launch_session', iniPath: ini, bridge: async () => { assert.fail('must not send'); } });
    assert.equal(out.isError, true);
    assert.equal(validateSessionChord(['f9'], syncRow('F9', true)).ok, true);
  });

  it('preserves a nonconflicting existing push route without real input', async () => {
    writeFileSync(ini, HEADER + syncRow());
    const calls = [];
    const out = await sessionControl({ action: 'push_changes', iniPath: ini, bridge: async (...args) => { calls.push(args); return { ok: true }; } });
    assert.equal(out.isError, false);
    assert.deepEqual(calls[0][0], { cmd: 'hotkey', keys: ['ctrl', 'alt', 'f7'] });
  });

  it('empty overrides cannot enable an unverified default refresh', async () => {
    process.env.UEFN_SESSION_HOTKEYS = JSON.stringify({ refresh_session: [] });
    const out = await sessionControl({ action: 'refresh_session', iniPath: ini, bridge: async () => { assert.fail('must not send'); } });
    assert.equal(out.isError, true);
  });
});

describe('ensureEditorKeybinds', () => {
  let root;
  let ini;

  beforeEach(() => {
    ({ root, ini } = tmpIni());
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('creates a missing ini and writes every default chord', () => {
    const out = ensureEditorKeybinds({ iniPath: ini });
    assert.equal(out.ok, true);
    assert.equal(out.ini, ini);
    assert.equal(out.added.length, KEYBIND_INSTALL.length);
    assert.equal(out.alreadyPresent, 0);
    const text = readFileSync(ini, 'utf8');
    assert.match(text, /ValkyrieTeleportPlayerViewport/);
    assert.match(
      text,
      /BindingContext~Quote~:~Quote~ValkyrieFortniteEditor~Quote~,~Quote~CommandName~Quote~:~Quote~ValkyrieTeleportPlayerViewport/
    );
    assert.equal(text.includes('ValkyrieFortniteEditorToolbar'), false);
    assert.match(text, /Control~Quote~:true,~Quote~Alt~Quote~:true/);
    for (const { ctx, cmd } of KEYBIND_INSTALL) {
      assert.ok(
        text.includes(`BindingContext~Quote~:~Quote~${ctx}~Quote~,~Quote~CommandName~Quote~:~Quote~${cmd}`),
        `missing ${ctx}/${cmd}`
      );
    }
  });

  it('is idempotent — second call writes nothing', () => {
    ensureEditorKeybinds({ iniPath: ini });
    const first = readFileSync(ini, 'utf8');
    const out = ensureEditorKeybinds({ iniPath: ini });
    assert.equal(out.added.length, 0);
    assert.equal(out.alreadyPresent, KEYBIND_INSTALL.length);
    assert.equal(readFileSync(ini, 'utf8'), first);
  });

  it('does not overwrite an existing BindingContext+CommandName row', () => {
    writeFileSync(
      ini,
      HEADER +
        'UserDefinedChords=~OpenBracket~~Quote~BindingContext~Quote~:~Quote~MainFrame~Quote~,' +
        '~Quote~CommandName~Quote~:~Quote~PushChanges~Quote~,~Quote~ChordIndex~Quote~:0,' +
        '~Quote~Control~Quote~:false,~Quote~Alt~Quote~:false,~Quote~Shift~Quote~:false,' +
        '~Quote~Command~Quote~:false,~Quote~Key~Quote~:~Quote~F7~Quote~~CloseBracket~\n',
      'utf8'
    );
    const out = ensureEditorKeybinds({ iniPath: ini });
    const text = readFileSync(ini, 'utf8');
    assert.equal(out.added.length, KEYBIND_INSTALL.length - 1);
    assert.equal((text.match(/CommandName~Quote~:~Quote~PushChanges~Quote~/g) || []).length, 1);
    const pushLine = text.split('\n').find(
      (l) => l.includes('CommandName~Quote~:~Quote~PushChanges~Quote~') && l.includes('ChordIndex~Quote~:0')
    );
    assert.ok(pushLine && pushLine.includes('Control~Quote~:false'), 'user PushChanges chord must be left alone');
    assert.match(text, /ValkyrieTeleportPlayerViewport/);
  });

  it('skips Teleport when ValkyrieFortniteEditor already has that command, even with a different chord', () => {
    // Editor-written shape: the live chord is ChordIndex 1, not 0.
    writeFileSync(
      ini,
      HEADER +
        'UserDefinedChords=~OpenBracket~~Quote~BindingContext~Quote~:~Quote~ValkyrieFortniteEditor~Quote~,' +
        '~Quote~CommandName~Quote~:~Quote~ValkyrieTeleportPlayerViewport~Quote~,~Quote~ChordIndex~Quote~:1,' +
        '~Quote~Control~Quote~:true,~Quote~Alt~Quote~:false,~Quote~Shift~Quote~:false,' +
        '~Quote~Command~Quote~:false,~Quote~Key~Quote~:~Quote~F2~Quote~~CloseBracket~\n',
      'utf8'
    );
    const out = ensureEditorKeybinds({ iniPath: ini });
    const text = readFileSync(ini, 'utf8');
    const editorRows = text.split('\n').filter((l) =>
      l.includes('BindingContext~Quote~:~Quote~ValkyrieFortniteEditor~Quote~,') &&
      l.includes('CommandName~Quote~:~Quote~ValkyrieTeleportPlayerViewport~Quote~')
    );
    assert.equal(editorRows.length, 1);
    assert.ok(editorRows[0].includes('ChordIndex~Quote~:1'));
    assert.ok(editorRows[0].includes('Key~Quote~:~Quote~F2~Quote~'));
    assert.equal(out.added.some((a) => a.cmd === 'ValkyrieTeleportPlayerViewport'), false);
  });

  it('still writes ValkyrieFortniteEditor when Teleport exists only under another context', () => {
    writeFileSync(
      ini,
      HEADER +
        'UserDefinedChords=~OpenBracket~~Quote~BindingContext~Quote~:~Quote~MainFrame~Quote~,' +
        '~Quote~CommandName~Quote~:~Quote~ValkyrieTeleportPlayerViewport~Quote~,~Quote~ChordIndex~Quote~:0,' +
        '~Quote~Control~Quote~:true,~Quote~Alt~Quote~:true,~Quote~Shift~Quote~:false,' +
        '~Quote~Command~Quote~:false,~Quote~Key~Quote~:~Quote~F8~Quote~~CloseBracket~\n' +
        'UserDefinedChords=~OpenBracket~~Quote~BindingContext~Quote~:~Quote~ValkyrieFortniteEditorToolbar~Quote~,' +
        '~Quote~CommandName~Quote~:~Quote~ValkyrieTeleportPlayerViewport~Quote~,~Quote~ChordIndex~Quote~:0,' +
        '~Quote~Control~Quote~:true,~Quote~Alt~Quote~:true,~Quote~Shift~Quote~:false,' +
        '~Quote~Command~Quote~:false,~Quote~Key~Quote~:~Quote~F8~Quote~~CloseBracket~\n',
      'utf8'
    );
    const out = ensureEditorKeybinds({ iniPath: ini });
    const text = readFileSync(ini, 'utf8');
    assert.ok(out.added.some((a) => a.ctx === 'ValkyrieFortniteEditor' && a.cmd === 'ValkyrieTeleportPlayerViewport'));
    const editorRows = text.split('\n').filter((l) =>
      l.includes('BindingContext~Quote~:~Quote~ValkyrieFortniteEditor~Quote~,') &&
      l.includes('CommandName~Quote~:~Quote~ValkyrieTeleportPlayerViewport~Quote~') &&
      l.includes('ChordIndex~Quote~:0')
    );
    assert.equal(editorRows.length, 1);
  });

  it('restores from bak-pre-session-hotkeys when the ini is missing', () => {
    const bak = ini + '.bak-pre-session-hotkeys';
    writeFileSync(
      bak,
      HEADER +
        'UserDefinedChords=~OpenBracket~~Quote~BindingContext~Quote~:~Quote~LevelViewport~Quote~,' +
        '~Quote~CommandName~Quote~:~Quote~JumpToBookmark0~Quote~,~Quote~ChordIndex~Quote~:0,' +
        '~Quote~Control~Quote~:false,~Quote~Alt~Quote~:false,~Quote~Shift~Quote~:false,' +
        '~Quote~Command~Quote~:false,~Quote~Key~Quote~:~Quote~Zero~Quote~~CloseBracket~\n',
      'utf8'
    );
    assert.equal(existsSync(ini), false);
    const out = ensureEditorKeybinds({ iniPath: ini });
    assert.equal(out.ok, true);
    const text = readFileSync(ini, 'utf8');
    assert.match(text, /JumpToBookmark0/);
    assert.match(text, /ValkyrieTeleportPlayerViewport/);
  });
});

describe('keybindsIniPath - engine user dir, not the project dir', () => {
  let root;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'uefn-kb-')); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  const tail = join('Saved', 'Config', 'WindowsEditor', 'EditorKeyBindings.ini');
  const noInstall = (r) => join(r, 'nope', 'a', 'b', 'c', 'x.exe');

  it('honours UEFN_KEYBINDINGS_INI', () => {
    const p = keybindsIniPath({ localAppData: root, env: { UEFN_KEYBINDINGS_INI: 'X:/custom.ini' } });
    assert.equal(p, 'X:/custom.ini');
  });

  it('takes <Major>.<Minor> from the installed editor Build.version', () => {
    const install = join(root, 'Fortnite');
    const exe = join(install, 'FortniteGame', 'Binaries', 'Win64', 'UnrealEditorFortnite-Win64-Shipping.exe');
    mkdirSync(join(install, 'Engine', 'Build'), { recursive: true });
    writeFileSync(join(install, 'Engine', 'Build', 'Build.version'),
      JSON.stringify({ MajorVersion: 6, MinorVersion: 0, PatchVersion: 0 }));
    assert.equal(engineVersionFromInstall(exe), '6.0');
    const p = keybindsIniPath({ localAppData: root, editorExe: exe, env: {} });
    assert.equal(p, join(root, 'UnrealEngine', '6.0', tail));
    assert.ok(!p.includes('UnrealEditorFortnite'));
  });

  it('with no install, prefers the UnrealEngine/<ver> ini that already carries UEFN rows', () => {
    for (const v of ['5.8', '6.0']) mkdirSync(join(root, 'UnrealEngine', v, 'Saved', 'Config', 'WindowsEditor'), { recursive: true });
    writeFileSync(join(root, 'UnrealEngine', '6.0', tail), '[UserDefinedChords]\nUserDefinedChords=~OpenBracket~~Quote~BindingContext~Quote~:~Quote~LevelViewport~Quote~~CloseBracket~\n');
    writeFileSync(join(root, 'UnrealEngine', '5.8', tail), '[UserDefinedChords]\nUserDefinedChords=~OpenBracket~~Quote~BindingContext~Quote~:~Quote~FortniteEditorCommands~Quote~~CloseBracket~\n');
    const p = keybindsIniPath({ localAppData: root, editorExe: noInstall(root), env: {} });
    assert.equal(p, join(root, 'UnrealEngine', '5.8', tail));
  });

  it('with no install and no UEFN rows, uses the highest engine version present', () => {
    for (const v of ['5.3', '6.0', '5.8']) mkdirSync(join(root, 'UnrealEngine', v), { recursive: true });
    const p = keybindsIniPath({ localAppData: root, editorExe: noInstall(root), env: {} });
    assert.equal(p, join(root, 'UnrealEngine', '6.0', tail));
  });

  it('falls back to the legacy project path only when no engine user dir exists', () => {
    const p = keybindsIniPath({ localAppData: root, editorExe: noInstall(root), env: {} });
    assert.equal(p, join(root, 'UnrealEditorFortnite', tail));
  });
});

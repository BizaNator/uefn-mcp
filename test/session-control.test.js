import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  ensureEditorKeybinds,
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

  it('binds Teleport Player To Viewport under toolbar + MainFrame fallback', () => {
    const teleport = KEYBIND_INSTALL.filter((r) => r.cmd === 'ValkyrieTeleportPlayerViewport');
    assert.equal(teleport.length, 2);
    assert.deepEqual(
      teleport.map((r) => r.ctx).sort(),
      ['MainFrame', 'ValkyrieFortniteEditorToolbar']
    );
    assert.ok(teleport.every((r) => r.key === 'F8'));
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
    assert.match(text, /ValkyrieFortniteEditorToolbar/);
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

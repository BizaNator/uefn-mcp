import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import path from 'node:path';

process.env.UEFN_MODERATION_P4 = '0';
const ISO = mkdtempSync(join(tmpdir(), 'uphook-iso-'));
process.env.UEFN_MODERATION_LOG_STATE = join(ISO, 'state.json');
process.env.UEFN_LOG_DIR = join(ISO, 'NoLogs');

const gate = await import('../src/moderation-gate.js');
const win = await import('../src/upload-windows.js');
const hook = await import('../scripts/upload-gate-hook.mjs');
const shim = await import('../plugins/uefn-mcp/hooks/upload-gate.mjs');

const MOD = '1a2b3c4d-5e6f-4a1b-8c2d-0123456789ab';
const UPLOAD = `[2026.11.12-03.17.03:222][363]LogValkyrie: Module upload completed [Island](${MOD})`;
const NOW = new Date('2026-11-12T12:00:00Z');

/** A project folder <root>/Island/Island.uefnproject, a log dir and a private state file. */
function fixture({ ledger, logLines = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'uphook-'));
  const island = join(root, 'Island');
  mkdirSync(join(island, '.uefn-mcp'), { recursive: true });
  writeFileSync(join(island, 'Island.uefnproject'), '{}');
  const logs = join(root, 'Logs');
  mkdirSync(logs);
  writeFileSync(join(logs, 'UnrealEditorFortnite.log'), logLines.join('\n') + '\n');
  if (ledger) writeFileSync(join(island, '.uefn-mcp', 'moderation-ledger.json'), JSON.stringify(ledger));
  const env = { UEFN_LOG_DIR: logs, UEFN_MODERATION_LOG_STATE: join(root, 'state.json'), UEFN_MODERATION_P4: '0' };
  return { root, island, logs, env };
}

const ledgerAt = (sync, extra = {}) => ({ page: gate.SANCTIONS_PAGE, module: MOD, max_sync_age_hours: 24, last_page_sync: sync, assets: {}, ...extra });

describe('editor log: uploads', () => {
  it('classifies the Module upload completed line', () => {
    assert.deepEqual(gate.classifyLogLine(UPLOAD), ['upload', ['Island', MOD]]);
    assert.deepEqual(gate.classifyLogLine('[2026.11.12-03.17.03:222][363]LogValkyrie: ProjectSizeRequest for module x'), [null, null]);
  });

  it('blocks the next upload until the page is synced after the last one', () => {
    const f = fixture({ ledger: ledgerAt('2026-11-11T20:00:00-06:00'), logLines: [UPLOAD] });
    const g = gate.guardUpload({ projectPath: f.island, env: f.env, now: NOW, log: () => {} });
    assert.equal(g.ok, false);
    assert.match(g.error, /uploaded at .* after the last sanctions-page sync/);
    const after = fixture({ ledger: ledgerAt('2026-11-11T22:00:00-06:00'), logLines: [UPLOAD] });
    assert.equal(gate.guardUpload({ projectPath: after.island, env: after.env, now: NOW, log: () => {} }).ok, true);
  });

  it('a project with no ledger that has uploaded is blocked until its first sync (new projects)', () => {
    const f = fixture({ logLines: [UPLOAD] });
    const g = gate.guardUpload({ projectPath: f.island, env: f.env, now: NOW, log: () => {} });
    assert.equal(g.ok, false);
    assert.match(g.error, /has no sanctions-page sync/);
    const fresh = fixture({});
    assert.equal(gate.guardUpload({ projectPath: fresh.island, env: fresh.env, now: NOW, log: () => {} }).ok, true);
  });

  it('a sync clears it; the rule can be switched off', async () => {
    const f = fixture({ logLines: [UPLOAD] });
    const page = 'My Sanctions and Appeals\nSanction\tStatus\tStart date\tEnd date\n';
    const r = await gate.moderationGate({ action: 'sync', projectPath: f.island, page_text: page, module: MOD, env: f.env, now: NOW, log: () => {} });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(gate.guardUpload({ projectPath: f.island, env: f.env, now: NOW, log: () => {} }).ok, true);
    const off = fixture({ logLines: [UPLOAD] });
    assert.equal(gate.guardUpload({ projectPath: off.island, env: { ...off.env, UEFN_MODERATION_SYNC_AFTER_UPLOAD: '0' }, now: NOW, log: () => {} }).ok, true);
  });

  it('an older state file without uploads is read again from the start once', () => {
    const f = fixture({ ledger: ledgerAt('2026-11-11T20:00:00-06:00'), logLines: [UPLOAD] });
    const size = readFileSync(join(f.logs, 'UnrealEditorFortnite.log')).length;
    writeFileSync(f.env.UEFN_MODERATION_LOG_STATE, JSON.stringify({ offsets: { 'UnrealEditorFortnite.log': size }, rejections: {}, unreviewed: {}, blind: null }));
    assert.equal(gate.guardUpload({ projectPath: f.island, env: f.env, now: NOW, log: () => {} }).ok, false);
    const st = JSON.parse(readFileSync(f.env.UEFN_MODERATION_LOG_STATE, 'utf8'));
    assert.equal(st.uploads[MOD].count, 1);
  });
});

describe('saveLedger and revision control', () => {
  it('opens an already-writable ledger with p4 edit before writing', () => {
    const f = fixture({ ledger: ledgerAt(null) });
    const file = join(f.island, '.uefn-mcp', 'moderation-ledger.json');
    const calls = [];
    const spawn = (cmd, args, opts) => { calls.push([cmd, args, opts.cwd]); return { status: 0, stdout: `//depot/x#3 - opened for edit\n` }; };
    const note = gate.saveLedger(ledgerAt('2026-11-12T00:00:00-06:00'), file, { spawn, env: {} });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 2), ['p4', ['edit', 'moderation-ledger.json']]);
    assert.match(note, /open for edit in Perforce/);
  });

  it('a read-only ledger p4 does not know is made writable', () => {
    const f = fixture({ ledger: ledgerAt(null) });
    const file = join(f.island, '.uefn-mcp', 'moderation-ledger.json');
    chmodSync(file, 0o444);
    const note = gate.saveLedger(ledgerAt('2026-11-12T00:00:00-06:00'), file, { spawn: () => ({ status: 0, stdout: 'file(s) not in client view.' }), env: {} });
    assert.match(note, /was read-only/);
    assert.match(note, /Submit stays human-gated/);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).last_page_sync, '2026-11-12T00:00:00-06:00');
  });

  it('UEFN_MODERATION_P4=0 does not run p4', () => {
    const f = fixture({ ledger: ledgerAt(null) });
    const file = join(f.island, '.uefn-mcp', 'moderation-ledger.json');
    let called = false;
    const note = gate.saveLedger(ledgerAt('2026-11-12T00:00:00-06:00'), file, {
      spawn: () => { called = true; return { status: 0, stdout: 'opened for edit\n' }; },
      env: { UEFN_MODERATION_P4: ' 0 ' },
    });
    assert.equal(called, false);
    assert.equal(note, '');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).last_page_sync, '2026-11-12T00:00:00-06:00');
  });
});

describe('upload dialogs (menu-only uploads)', () => {
  const blocked = () => fixture({ ledger: ledgerAt('2026-11-11T20:00:00-06:00'), logLines: [UPLOAD] });

  it('refuses input while an upload dialog is open and the gate blocks', () => {
    const f = blocked();
    const g = win.guardUiInput({ projectPath: f.island, env: f.env, now: NOW, titles: () => ['UEFN - Island', 'Upload to Private Version'] });
    assert.equal(g.ok, false);
    assert.deepEqual(g.dialogs, ['Upload to Private Version']);
    assert.match(g.error, /Press Esc/);
  });

  it('allows input with no upload dialog, after the upload notice, or when the gate passes', () => {
    const f = blocked();
    assert.equal(win.guardUiInput({ projectPath: f.island, env: f.env, now: NOW, titles: () => ['UEFN - Island'] }).ok, true);
    assert.equal(win.guardUiInput({ projectPath: f.island, env: f.env, now: NOW, titles: () => ['Private version has been created!'] }).ok, true);
    const unknown = win.guardUiInput({ projectPath: f.island, env: f.env, now: NOW, titles: () => null });
    assert.equal(unknown.ok, true);
    assert.match(unknown.note, /could not be read/);
    const ok = fixture({ ledger: ledgerAt('2026-11-12T05:00:00-06:00') });
    let read = false;
    assert.equal(win.guardUiInput({ projectPath: ok.island, env: ok.env, now: NOW, titles: () => { read = true; return ['Upload to Private Version']; } }).ok, true);
    assert.equal(read, false, 'windows are read only when the gate blocks');
  });

  it('Esc is a cancel key', () => {
    assert.equal(win.isCancelKey('Esc'), true);
    assert.equal(win.isCancelKey('escape'), true);
    assert.equal(win.isCancelKey('enter'), false);
    assert.equal(win.isCancelChord(['Escape']), true);
    assert.equal(win.isCancelChord(['ctrl', 'esc']), false);
  });

  it('a padded project name in the log still matches the island folder', () => {
    const line = `[2026.11.12-03.17.03:222][363]LogValkyrie: Module upload completed [Island ](${MOD})`;
    assert.deepEqual(gate.classifyLogLine(line), ['upload', ['Island', MOD]]);
    const f = fixture({ logLines: [line] });
    assert.equal(gate.guardUpload({ projectPath: f.island, env: f.env, now: NOW, log: () => {} }).ok, false);
  });
});

describe('Claude hook', () => {
  it('detects Epic MCP uploads and leaves uefn-mcp tools to the server', () => {
    assert.equal(hook.uploadCall('mcp__uefn-epic__call_tool', { toolset_name: 'SessionToolset', tool_name: 'StartSession' }), true);
    assert.equal(hook.uploadCall('mcp__uefn-epic__call_tool', { tool_name: 'GetSessionStatus' }), false);
    assert.equal(hook.uploadCall('mcp__uefn-epic__call_tool', { tool_name: 'ExecutePython', arguments: { script: "t.execute_tool('SessionToolset.PushChanges', {})" } }), true);
    assert.equal(hook.uploadCall('mcp__uefn-mcp__session_control', { action: 'launch_session' }), false);
    assert.equal(hook.uploadCall('mcp__plugin_uefn-mcp_uefn-mcp__run_editor_python', { code: 'StartSession()' }), false);
  });

  it('treats other computer-use servers as UI input, Esc excepted', () => {
    assert.equal(hook.uiInputCall('mcp__Windows-MCP__Click', { loc: [1, 2] }), true);
    assert.equal(hook.uiInputCall('mcp__Windows-MCP__Type', { text: 'x' }), true);
    assert.equal(hook.uiInputCall('mcp__Windows-MCP__Shortcut', { shortcut: 'esc' }), false);
    assert.equal(hook.uiInputCall('mcp__Windows-MCP__Screenshot', {}), false);
    assert.equal(hook.uiInputCall('mcp__computer-use__computer', { action: 'left_click' }), true);
    assert.equal(hook.uiInputCall('mcp__computer-use__computer', { action: 'screenshot' }), false);
    assert.equal(hook.uiInputCall('mcp__uefn-mcp__cu_click', { x: 1, y: 2 }), false);
  });

  it('denies an Epic upload and an upload-dialog click for a blocked project found from the session folder', () => {
    const f = fixture({ ledger: ledgerAt('2026-11-11T20:00:00-06:00'), logLines: [UPLOAD] });
    const up = hook.decide({ tool_name: 'mcp__uefn-epic__call_tool', tool_input: { tool_name: 'StartSession' }, cwd: f.root }, { env: f.env, now: NOW });
    assert.equal(up.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(up.hookSpecificOutput.permissionDecisionReason, /Project: .*Island\.uefnproject/);
    const click = hook.decide({ tool_name: 'mcp__Windows-MCP__Click', tool_input: {}, cwd: f.root }, { env: f.env, now: NOW, titles: () => ['Upload to Private Version'] });
    assert.equal(click.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(hook.decide({ tool_name: 'mcp__Windows-MCP__Click', tool_input: {}, cwd: f.root }, { env: f.env, now: NOW, titles: () => [] }), null);
    assert.equal(hook.decide({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: f.root }, { env: f.env, now: NOW }), null);
    assert.equal(hook.decide({ tool_name: 'mcp__uefn-epic__call_tool', tool_input: { tool_name: 'StartSession' }, cwd: f.root }, { env: { ...f.env, UEFN_MODERATION_GATE: '0' }, now: NOW }), null);
  });

  it('finds the project from a folder, an ancestor, or two levels below; several are ambiguous', () => {
    const f = fixture({});
    assert.equal(hook.findUefnProjects(f.island).length, 1);
    assert.equal(hook.findUefnProjects(join(f.island, '.uefn-mcp')).length, 1);
    assert.equal(hook.findUefnProjects(f.root).length, 1);
    mkdirSync(join(f.root, 'UEFN', 'Other'), { recursive: true });
    writeFileSync(join(f.root, 'UEFN', 'Other', 'Other.uefnproject'), '{}');
    assert.equal(hook.findUefnProjects(f.root).length, 2);
    const amb = hook.decide({ tool_name: 'mcp__uefn-epic__call_tool', tool_input: { tool_name: 'StartSession' }, cwd: f.root }, { env: { ...f.env, UEFN_MODERATION_GATE: 'strict' }, now: NOW });
    assert.match(amb.hookSpecificOutput.permissionDecisionReason, /Several projects/);
  });

  it('does not deny unrelated tools that only match the hook regex', () => {
    const f = fixture({ ledger: ledgerAt('2026-11-11T20:00:00-06:00'), logLines: [UPLOAD] });
    const opts = { env: f.env, now: NOW, titles: () => ['Upload to Private Version'] };
    const cases = [
      ['mcp__uefn-epic__list_tools', { code: 'StartSession()' }],
      ['mcp__uefn-epic__read_asset', { script: "execute_tool('SessionToolset.PushChanges', {})" }],
      ['mcp__Windows-MCP__Screenshot', {}],
      ['mcp__Windows-MCP__GetWindows', { name: 'StartSession' }],
      ['mcp__computer-use__computer', { action: 'screenshot', code: 'StartSession()' }],
      ['mcp__valkyrie__read_file', { python: 'PushChanges()' }],
      ['mcp__fortnite-docs__search', { query: 'Upload to Private Version' }],
    ];
    for (const [tool_name, tool_input] of cases) {
      assert.equal(hook.decide({ tool_name, tool_input, cwd: f.root }, opts), null, tool_name);
    }
    assert.equal(hook.uploadCall('mcp__uefn-epic__ExecutePython', { script: "t.execute_tool('SessionToolset.PushChanges', {})" }), true);
  });

  it('allows the call when judging throws, including a blocked upload', () => {
    const f = fixture({ ledger: ledgerAt('2026-11-11T20:00:00-06:00'), logLines: [UPLOAD] });
    const click = hook.decide(
      { tool_name: 'mcp__Windows-MCP__Click', tool_input: {}, cwd: f.root },
      { env: f.env, now: NOW, titles: () => { throw new Error('powershell down'); } },
    );
    assert.equal(click, null);
    const env = new Proxy(f.env, { get(target, key) { if (key === 'UEFN_PROJECT_PATH') throw new Error('env broke'); return target[key]; } });
    const up = hook.decide(
      { tool_name: 'mcp__uefn-epic__call_tool', tool_input: { tool_name: 'StartSession' }, cwd: f.root },
      { env, now: NOW },
    );
    assert.equal(up, null);
  });

  it('runHook writes nothing and resolves when stdout fails', async () => {
    const f = fixture({ ledger: ledgerAt('2026-11-11T20:00:00-06:00'), logLines: [UPLOAD] });
    const payload = JSON.stringify({ tool_name: 'mcp__uefn-epic__call_tool', tool_input: { tool_name: 'StartSession' }, cwd: f.root });
    await hook.runHook({
      stdin: (async function* () { yield payload; })(),
      stdout: { write() { throw new Error('stdout broke'); } },
      env: f.env,
    });
  });

  it('finds a project whose folder name has a space', () => {
    const root = mkdtempSync(join(tmpdir(), 'uphook-'));
    const island = join(root, 'My Island');
    mkdirSync(island, { recursive: true });
    writeFileSync(join(island, 'My Island.uefnproject'), '{}');
    assert.equal(hook.findUefnProjects(join(island, 'Content')).length, 1);
    assert.equal(hook.findUefnProjects(root).length, 1);
  });
});

describe('Windows install paths', () => {
  it('expands %VAR%, $env:VAR, ${VAR}, and $VAR and keeps Windows separators', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\Ada\\AppData\\Local' };
    const home = 'C:\\Users\\Ada\\AppData\\Local\\uefn-mcp';
    for (const raw of [
      '%LOCALAPPDATA%\\uefn-mcp\\index.js',
      '$env:LOCALAPPDATA\\uefn-mcp\\index.js',
      '${LOCALAPPDATA}\\uefn-mcp\\index.js',
      '$LOCALAPPDATA\\uefn-mcp\\index.js',
      '"%LOCALAPPDATA%\\uefn-mcp\\index.js"',
    ]) {
      const expanded = shim.expandEnvPath(raw, env);
      assert.equal(shim.dirnameOf(expanded), home, raw);
    }
    assert.equal(path.win32.join(env.LOCALAPPDATA, 'uefn-mcp'), home);
  });

  it('resolves the install from a Windows index.js option and from LOCALAPPDATA', () => {
    const root = mkdtempSync(join(tmpdir(), 'uphook-home-'));
    const home = join(root, 'uefn-mcp');
    mkdirSync(join(home, 'scripts'), { recursive: true });
    writeFileSync(join(home, 'scripts', 'upload-gate-hook.mjs'), '');
    const env = { LOCALAPPDATA: root, CLAUDE_PLUGIN_OPTION_INDEX_JS: '%LOCALAPPDATA%/uefn-mcp/index.js' };
    assert.equal(shim.resolveInstall(env), home);
    const winEnv = { LOCALAPPDATA: 'C:\\Users\\Ada\\AppData\\Local', CLAUDE_PLUGIN_OPTION_INDEX_JS: '%LOCALAPPDATA%\\uefn-mcp\\index.js' };
    assert.deepEqual(shim.installCandidates(winEnv), [
      'C:\\Users\\Ada\\AppData\\Local\\uefn-mcp',
      'C:\\Users\\Ada\\AppData\\Local\\uefn-mcp',
    ]);
  });
});

describe('skill pointer', () => {
  it('names a standalone hosted skill, child of creator publishing', () => {
    const text = readFileSync(new URL('../skills/uefn-upload-moderation-gate/SKILL.md', import.meta.url), 'utf8');
    assert.match(text, /standalone hosted skill/);
    assert.match(text, /child of `uefn-creator-publishing`/);
    assert.match(text, /moderation-gate/);
    assert.match(text, /moderation_gate/);
    assert.match(text, /moderation-gate-log-scan/);
    assert.doesNotMatch(text, /alias of `uefn-creator-publishing`/);
    assert.doesNotMatch(text, /ask the user|wait for the user|tell the user/i);
    const publishing = readFileSync(new URL('../skills/uefn-creator-publishing/SKILL.md', import.meta.url), 'utf8');
    assert.match(publishing, /get_skill\('uefn-upload-moderation-gate'\)/);
    assert.doesNotMatch(publishing, /alias of/);
    for (const rel of ['../AGENTS.md', '../CLAUDE.md', '../README.md', '../src/server.js', '../src/toolsets.js']) {
      const doc = readFileSync(new URL(rel, import.meta.url), 'utf8');
      assert.match(doc, /uefn-upload-moderation-gate/, rel);
      assert.doesNotMatch(doc, /alias of `uefn-creator-publishing`|Upload moderation playbook aliases|plus upload moderation/, rel);
    }
    for (const rel of ['../AGENTS.md', '../CLAUDE.md', '../README.md']) {
      const doc = readFileSync(new URL(rel, import.meta.url), 'utf8');
      assert.match(doc, /child of `uefn-creator-publishing`/, rel);
      assert.match(doc, /moderation-gate-log-scan/, rel);
    }
  });
});

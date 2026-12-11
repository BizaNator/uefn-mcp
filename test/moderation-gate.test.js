import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';

// Never touch the real editor logs or the shared ~/.upload-moderation-gate state from tests.
const ISOLATED = mkdtempSync(join(tmpdir(), 'modgate-iso-'));
process.env.UEFN_MODERATION_LOG_STATE = join(ISOLATED, 'log_state.json');
process.env.UEFN_LOG_DIR = join(ISOLATED, 'Logs');
process.env.UEFN_MODERATION_P4 = '0'; // never run the real p4 from a test

const {
  parseSanctionsPage, parsePageDate, checkLedger, guardUpload, moderationGate, pythonUploads, epicTargetUploads,
  UPLOADING_SESSION_ACTIONS, ledgerPath, contentPath, OPT_OUT_LOG,
} = await import('../src/moderation-gate.js');
const { CORE_TOOLS } = await import('../src/toolsets.js');

const MOD = '1a2b3c4d-5e6f-4a1b-8c2d-0123456789ab';
const OTHER = '9f8e7d6c-5b4a-4f3e-9d2c-ba9876543210';
// The live page layout: a table per sanction, tab/newline separated cells.
const row = (mod, ver, rel, date, rule) =>
  `A UEFN asset rejection - ${mod}v${ver} ../../Plugins/GameFeatures/${mod}/Content/${rel}\n\n\tActive\n\n\t${date}\n\n\tNo end date\n\nReasoning: \n\nViolation of our community rules regarding ${rule} in your UEFN project on X\n\nView details\nSanction\tStatus\tStart date\tEnd date\n`;
const page = (...rows) => 'My Sanctions and Appeals\nSanction\tStatus\tStart date\tEnd date\n' + rows.map((r) => row(...r)).join('');
const md5 = (b) => createHash('md5').update(b).digest('hex').toUpperCase();

let island;
let content;
let env;
const OLD = new Date('2026-01-01T00:00:00Z');

function put(rel, bytes, mtime = OLD) {
  const p = join(content, ...rel.split('/'));
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, bytes);
  utimesSync(p, mtime, mtime);
  return p;
}

beforeEach(() => {
  island = join(mkdtempSync(join(tmpdir(), 'modgate-')), 'SampleIsland');
  content = join(island, 'Plugins', 'SampleIsland', 'Content');
  mkdirSync(content, { recursive: true });
  writeFileSync(join(island, 'SampleIsland.uefnproject'), '{}');
  const local = mkdtempSync(join(tmpdir(), 'modgate-local-'));
  env = { UEFN_PROJECT_PATH: island, LOCALAPPDATA: local, UEFN_LOG_DIR: join(local, 'Logs'), UEFN_MODERATION_LOG_STATE: join(local, 'log_state.json'), UEFN_STUDIO_ALERTS: '0', UEFN_MODERATION_TOAST: '0' };
});

const gate = (args, now = new Date('2026-11-04T12:00:00Z')) => moderationGate({ projectPath: island, env, now, ...args });

describe('parseSanctionsPage', () => {
  it('reads the live row layout and other projects', () => {
    const rows = parseSanctionsPage(page(
      [MOD, 2776, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off'],
      [OTHER, 408, 'Sets/T_X.uasset', 'Jul 23 2026 - 04:47 PM', 'Keep It on the Island'],
    ));
    assert.deepEqual(rows.map((r) => [r.module, r.version, r.rel, r.rule]), [
      [MOD, 2776, 'Tex/T_Ads.uasset', 'All Bets Are Off'],
      [OTHER, 408, 'Sets/T_X.uasset', 'Keep It on the Island'],
    ]);
  });
  it('parses 12-hour local dates', () => {
    assert.equal(new Date(parsePageDate('Nov 3 2026 - 09:21 PM')).getHours(), 21);
    assert.equal(new Date(parsePageDate('Nov 3 2026 - 12:05 AM')).getHours(), 0);
  });
});

describe('moderation_gate', () => {
  it('sync records the rejected bytes, blocks, then resolve passes', async () => {
    put('Tex/T_Ads.uasset', 'casino');
    const s = await gate({ action: 'sync', page_text: page([MOD, 1, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off'], [OTHER, 2, 'X.uasset', 'Nov 3 2026 - 09:21 PM', 'Keep It on the Island']) });
    assert.equal(s.module, MOD);
    assert.equal(s.verdict, 'BLOCK');
    assert.equal(s.other_project_rows, 1);
    const ledger = JSON.parse(readFileSync(ledgerPath({ projectPath: island, env }), 'utf8'));
    assert.deepEqual(ledger.assets['Tex/T_Ads.uasset'].rejected_md5, [md5('casino')]);
    await assert.rejects(gate({ action: 'resolve', asset: 'Tex/T_Ads.uasset', note: 'fixed' }), /rejected bytes/);
    put('Tex/T_Ads.uasset', 'burgers');
    const r = await gate({ action: 'resolve', asset: 'Tex/T_Ads.uasset', note: 'repainted' });
    assert.equal(r.verdict, 'PASS');
  });

  it('a revert to the rejected bytes blocks again (and a renamed copy)', async () => {
    put('Tex/T_Ads.uasset', 'casino');
    await gate({ action: 'sync', page_text: page([MOD, 1, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off']) });
    put('Tex/T_New.uasset', 'burgers');
    put('Tex/T_Ads.uasset', 'burgers');
    await gate({ action: 'resolve', asset: 'Tex/T_Ads.uasset', note: 'renamed + repainted', renamed_to: 'Tex/T_New.uasset' });
    put('Tex/T_New.uasset', 'casino');
    const c = await gate({ action: 'check' });
    assert.equal(c.verdict, 'BLOCK');
    assert.match(c.reasons.join(' '), /REGRESSED: Tex\/T_New/);
  });

  it('a file changed after the verdict is not charged; explicit rejected_md5 is', async () => {
    put('Tex/T_Ads.uasset', 'fixed-later', new Date('2026-11-04T10:00:00Z'));
    await gate({ action: 'sync', page_text: page([MOD, 1, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off']), rejected_md5: { 'Tex/T_Ads.uasset': md5('casino').toLowerCase() } });
    const st = await gate({ action: 'status' });
    assert.deepEqual(st.assets[0].rejected_md5, [md5('casino')]);
  });

  it('a stale ledger is a note (only the owner reads the page); require_page_sync blocks; a rejection after the fix reopens it', async () => {
    put('Tex/T_Ads.uasset', 'casino');
    await gate({ action: 'sync', page_text: page([MOD, 1, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off']) }, new Date('2026-11-04T00:00:00Z'));
    put('Tex/T_Ads.uasset', 'burgers');
    await gate({ action: 'resolve', asset: 'Tex/T_Ads.uasset', note: 'CL 1' }, new Date('2026-11-04T01:00:00Z'));
    const stale = await gate({ action: 'check' }, new Date('2026-11-05T12:00:00Z'));
    assert.equal(stale.verdict, 'PASS');
    assert.match(stale.note, /h ago.*Not blocking/);
    const file = ledgerPath({ projectPath: island, env });
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), require_page_sync: true }));
    const strict = await gate({ action: 'check' }, new Date('2026-11-05T12:00:00Z'));
    assert.match(strict.reasons.join(' '), /h ago/);
    const again = await gate({ action: 'sync', page_text: page([MOD, 9, 'Tex/T_Ads.uasset', 'Nov 6 2026 - 09:21 PM', 'All Bets Are Off']) }, new Date('2026-11-07T00:00:00Z'));
    assert.ok(again.changes.some((c) => c.startsWith('REOPENED')));
  });

  it('a page path that leaves the content root is not hashed', async () => {
    writeFileSync(join(island, 'outside.uasset'), 'outside-bytes');
    put('Tex/T_Ads.uasset', 'casino');
    const s = await gate({ action: 'sync', page_text: page(
      [MOD, 1, '../../../outside.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off'],
      [MOD, 1, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off'],
    ) });
    const ledger = JSON.parse(readFileSync(ledgerPath({ projectPath: island, env }), 'utf8'));
    assert.deepEqual(ledger.assets['../../../outside.uasset'].rejected_md5, []);
    assert.deepEqual(ledger.assets['Tex/T_Ads.uasset'].rejected_md5, [md5('casino')]);
    assert.equal(s.verdict, 'BLOCK');
  });

  it('a .uefnproject path with a trailing separator uses the island ledger', async () => {
    put('Tex/T_Ads.uasset', 'casino');
    await gate({ action: 'sync', page_text: page([MOD, 1, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off']) });
    const file = join(island, 'SampleIsland.uefnproject') + '/';
    const g = guardUpload({ projectPath: file, env, log: () => {} });
    assert.equal(g.ok, false);
    assert.equal(ledgerPath({ projectPath: file, env }), ledgerPath({ projectPath: island, env }));
  });

  it('refuses text that is not the sanctions page', async () => {
    await assert.rejects(gate({ action: 'sync', page_text: 'Inbox (3)' }), /sanctions page/);
  });

  it('asks for a module when several projects match nothing locally', async () => {
    await assert.rejects(gate({ action: 'sync', page_text: page([MOD, 1, 'A.uasset', 'Nov 3 2026 - 09:21 PM', 'R'], [OTHER, 2, 'B.uasset', 'Nov 3 2026 - 09:21 PM', 'R']) }), /Pass module=/);
    const ok = await gate({ action: 'sync', module: OTHER, page_text: page([MOD, 1, 'A.uasset', 'Nov 3 2026 - 09:21 PM', 'R'], [OTHER, 2, 'B.uasset', 'Nov 3 2026 - 09:21 PM', 'R']) });
    assert.equal(ok.module, OTHER);
  });
});

describe('guardUpload', () => {
  it('no ledger: passes with a note; strict blocks; 0 disables', () => {
    assert.equal(guardUpload({ env, log: () => {} }).ok, true);
    assert.equal(guardUpload({ env: { ...env, UEFN_MODERATION_GATE: 'strict' }, log: () => {} }).ok, false);
    const logs = [];
    const off = { ...env, UEFN_MODERATION_GATE: '0' };
    assert.equal(guardUpload({ env: off, log: (m) => logs.push(m) }).ok, true);
    assert.equal(guardUpload({ env: { ...env, UEFN_MODERATION_GATE: 'false' }, log: (m) => logs.push(m) }).ok, true);
    assert.equal(logs.length, 2);
    assert.ok(logs.every((line) => line === OPT_OUT_LOG));
    assert.match(OPT_OUT_LOG, /UEFN_MODERATION_GATE=0/);
    assert.doesNotMatch(OPT_OUT_LOG, /SampleIsland|secret|token|password/i);
  });

  it('opt-out still passes when a ledger is open or unreadable, and check logs it', async () => {
    put('Tex/T_Ads.uasset', 'casino');
    await gate({ action: 'sync', page_text: page([MOD, 1, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off']) }, new Date());
    const logs = [];
    const off = { ...env, UEFN_MODERATION_GATE: '0' };
    const log = (m) => logs.push(m);
    assert.equal(guardUpload({ env: off, log }).ok, true);
    writeFileSync(ledgerPath({ projectPath: island, env }), '{broken');
    assert.equal(guardUpload({ env: off, log }).ok, true);
    const check = await moderationGate({ projectPath: island, env: off, action: 'check', log });
    assert.equal(check.verdict, 'PASS');
    assert.equal(check.disabled, true);
    assert.equal(logs.length, 3);
    assert.ok(logs.every((line) => line.includes('UEFN_MODERATION_GATE=0')));
  });

  it('an open rejection blocks the upload; an unreadable ledger fails closed', async () => {
    put('Tex/T_Ads.uasset', 'casino');
    await gate({ action: 'sync', page_text: page([MOD, 1, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off']) }, new Date());
    const g = guardUpload({ env, log: () => {} });
    assert.equal(g.ok, false);
    assert.equal(g.code, 'moderation_gate');
    writeFileSync(ledgerPath({ projectPath: island, env }), '{broken');
    assert.match(guardUpload({ env, log: () => {} }).error, /could not be read/);
  });
});

describe('upload detection', () => {
  it('calls that upload, including dotted programmatic names', () => {
    assert.ok(pythonUploads("unreal.ToolsetRegistry.execute_tool(\n    'ValkyrieFortniteToolset.SessionToolset',\n    'StartSession',\n    '{}')"));
    assert.ok(pythonUploads("unreal.ToolsetRegistry.execute_tool('ValkyrieFortniteToolset.SessionToolset', 'StartSession', '{}')"));
    assert.ok(pythonUploads("await execute_tool('ValkyrieFortniteToolset.SessionToolset.StartSession', '{}')"));
    assert.ok(pythonUploads('await execute_tool("ValkyrieFortniteToolset.SessionToolset.PushChanges", "{}")'));
    assert.ok(pythonUploads('session.StartSession()\n'));
    assert.ok(pythonUploads('session.PushChanges()\n'));
    assert.ok(!pythonUploads("execute_tool('ValkyrieFortniteToolset.SessionToolset', 'StopSession', '{}')"));
    assert.ok(!pythonUploads('session.StartGame()\n'));
    assert.ok(!pythonUploads('session.StopSession()\n'));
    assert.ok(!pythonUploads('eal.save_asset(p)'));
  });
  it('does not treat a mention, a comment, or an unrelated quoted word as an upload', () => {
    assert.ok(!pythonUploads('x("PushChanges")'));
    assert.ok(!pythonUploads('unreal.log("Published the level")\n'));
    assert.ok(!pythonUploads('unreal.log("publisher")\n'));
    assert.ok(!pythonUploads('label = "pushchanges"\n'));
    assert.ok(!pythonUploads('# never call "StartSession" from here\nunreal.log("ok")\n'));
    assert.ok(!pythonUploads('unreal.log("execute_tool(\'ValkyrieFortniteToolset.SessionToolset.StartSession\', \'{}\')")\n'));
    assert.ok(!pythonUploads("execute_tool('LevelToolset.Add', '{\"note\": \"StartSession\"}')\n"));
  });
  it('Epic MCP targets, dotted names, and CodeBlock scripts', () => {
    assert.ok(epicTargetUploads({ tool: 'StartSession' }));
    assert.ok(epicTargetUploads({ tool: 'PushChanges' }));
    assert.ok(epicTargetUploads({ tool: 'ValkyrieFortniteToolset.SessionToolset.StartSession' }));
    assert.ok(epicTargetUploads({ tool: 'execute_python', script: "await execute_tool('ValkyrieFortniteToolset.SessionToolset.PushChanges', '{}')" }));
    assert.ok(epicTargetUploads({
      tool: 'execute_tool_script',
      script: '',
      arguments: { script: { content: "async def run():\n    await execute_tool('ValkyrieFortniteToolset.SessionToolset.StartSession', '{}')\n    return {}\n", language: 'Python' } },
    }));
    assert.ok(!epicTargetUploads({ tool: 'GetSessionStatus' }));
    assert.ok(!epicTargetUploads({ tool: 'StartGame' }));
    assert.ok(!epicTargetUploads({ tool: 'StopSession' }));
    assert.ok(!epicTargetUploads({ tool: 'Publisher' }));
    assert.ok(!epicTargetUploads({ tool: 'execute_python', script: 'unreal.log("Published the level")\n' }));
    assert.ok(!epicTargetUploads({
      tool: 'execute_python',
      script: '',
      arguments: { script: { content: 'unreal.log("Published the level")\n', language: 'Python' } },
    }));
  });
  it('session actions that upload, and the tool is always on', () => {
    assert.deepEqual([...UPLOADING_SESSION_ACTIONS].sort(), ['launch_session', 'push_changes', 'refresh_session']);
    assert.ok(CORE_TOOLS.includes('moderation_gate'));
    assert.ok(!existsSync(join(island, '.uefn-mcp')));
  });
  it('windows ledger paths stay on the island and inside Content', () => {
    assert.equal(
      ledgerPath({ projectPath: 'C:/Game/Island.uefnproject/', env: {}, pathImpl: win32 }),
      'C:\\Game\\.uefn-mcp\\moderation-ledger.json',
    );
    assert.equal(
      ledgerPath({ projectPath: 'C:\\Game\\Island.UEFNPROJECT', env: {}, pathImpl: win32 }),
      'C:\\Game\\.uefn-mcp\\moderation-ledger.json',
    );
    assert.equal(
      ledgerPath({ projectPath: 'D:/Projects/City/', env: {}, pathImpl: win32 }),
      'D:\\Projects\\City\\.uefn-mcp\\moderation-ledger.json',
    );
    const root = 'C:\\island\\Plugins\\Sample\\Content';
    assert.equal(contentPath(root, 'Tex/T_Ads.uasset', win32), 'C:\\island\\Plugins\\Sample\\Content\\Tex\\T_Ads.uasset');
    assert.equal(contentPath(root, 'Tex\\T_Ads.uasset', win32), 'C:\\island\\Plugins\\Sample\\Content\\Tex\\T_Ads.uasset');
    assert.equal(contentPath(root, '..\\..\\outside.uasset', win32), '');
    assert.equal(contentPath(root, 'D:/outside/T.uasset', win32), '');
    assert.equal(contentPath(root, 'C:outside/T.uasset', win32), '');
  });
});

describe('server wiring', () => {
  it('session_control / push_verse_changes / run_editor_python / call_epic_mcp refuse on BLOCK before any editor I/O', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { createUeFnMcpServer } = await import('../src/server.js');
    put('Tex/T_Ads.uasset', 'casino');
    await gate({ action: 'sync', page_text: page([MOD, 1, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off']) }, new Date());
    const saved = process.env.UEFN_PROJECT_PATH;
    process.env.UEFN_PROJECT_PATH = island;
    try {
      const server = createUeFnMcpServer({ toolsets: 'all' });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'modgate-test', version: '0' }, { capabilities: {} });
      await Promise.all([server.connect(st), client.connect(ct)]);
      const calls = [
        ['session_control', { action: 'launch_session' }],
        ['session_control', { action: 'push_changes' }],
        ['push_verse_changes', { verseOnly: false }],
        ['run_editor_python', { code: "unreal.ToolsetRegistry.execute_tool('ValkyrieFortniteToolset.SessionToolset', 'StartSession', '{}')" }],
        ['call_epic_mcp', { action: 'call', name: 'call_tool', arguments: { toolset_name: 'ValkyrieFortniteToolset.SessionToolset', tool_name: 'PushChanges', arguments: {} } }],
        ['run_editor_python', { code: "await execute_tool('ValkyrieFortniteToolset.SessionToolset.StartSession', '{}')" }],
        ['run_editor_python', { code: 'session.PushChanges()\n' }],
        ['call_epic_mcp', { action: 'call', name: 'call_tool', arguments: { toolset_name: 'ValkyrieFortniteToolset.SessionToolset', tool_name: 'ValkyrieFortniteToolset.SessionToolset.StartSession', arguments: {} } }],
        ['call_epic_mcp', { action: 'call', name: 'call_tool', arguments: { toolset_name: 'editor_toolset.toolsets.programmatic.ProgrammaticToolset', tool_name: 'execute_tool_script', arguments: { script: { content: "async def run():\n    await execute_tool('ValkyrieFortniteToolset.SessionToolset.PushChanges', '{}')\n    return {}\n", language: 'Python' } } } }],
      ];
      for (const [name, args] of calls) {
        const out = await client.callTool({ name, arguments: args });
        assert.equal(out.isError, true, name);
        assert.equal(JSON.parse(out.content[0].text).code, 'moderation_gate', name);
      }
      const check = await client.callTool({ name: 'moderation_gate', arguments: { action: 'check' } });
      assert.equal(JSON.parse(check.content[0].text).verdict, 'BLOCK');
      await client.close();
    } finally {
      if (saved === undefined) delete process.env.UEFN_PROJECT_PATH; else process.env.UEFN_PROJECT_PATH = saved;
    }
  });
});

describe('editor log scan', async () => {
  const mg = await import('../src/moderation-gate.js');
  const BLIND = "[2026.11.09-02.01.00:000][  0]LogVKEditorModeration: Skipping main project 'SampleIsland' because its project doc is not set (no backend access)";
  let logs;
  let state;
  let ledger;
  const write = (...lines) => writeFileSync(join(logs, 'UnrealEditorFortnite.log'), lines.join('\n') + '\n', { flag: 'a' });
  beforeEach(() => {
    logs = join(mkdtempSync(join(tmpdir(), 'modgate-logs-')), 'Logs');
    mkdirSync(logs, { recursive: true });
    state = mg.loadLogState(join(logs, 'none.json'));
    ledger = { module: MOD, max_sync_age_hours: 24, assets: {}, last_page_sync: mg.localIso(new Date()) };
  });

  it('the blind notice is noted, never blocking', () => {
    write(BLIND, '[2026.11.09-02.02.00:000][  1]LogTemp: unrelated');
    mg.scanLogs(state, logs);
    assert.ok(state.blind);
    assert.deepEqual(mg.logReasons(state, ledger), []);
  });

  it('a rejection line naming an asset blocks until resolved after it', () => {
    write(`[2026.11.12-03.00.00:000][  1]LogVKEditorModeration: Warning: Asset ../../Plugins/GameFeatures/${MOD}/Content/Tex/T_Ads.uasset was rejected (All Bets Are Off)`);
    const found = mg.scanLogs(state, logs);
    assert.deepEqual(found[0].slice(0, 2), ['rejection', 'Tex/T_Ads.uasset']);
    assert.ok(mg.logReasons(state, ledger).some((r) => r.includes('EDITOR LOG')));
    ledger.assets['Tex/T_Ads.uasset'] = { status: 'resolved', rule: 'x', rejected_md5: [], seen: [], resolved_at: '2099-01-01T00:00:00+00:00' };
    assert.deepEqual(mg.logReasons(state, ledger), []);
    ledger.assets['Tex/T_Ads.uasset'].resolved_at = '2026-11-01T00:00:00+00:00'; // fixed BEFORE the line: still blocks
    assert.equal(mg.logReasons(state, ledger).length, 1);
  });

  it('the project mount form is recognised', () => {
    assert.deepEqual(
      mg.classifyLogLine('LogVKEditorModeration: Display: /SampleIsland/ItemSystem/Posters/X/T_POSTER_X.T_POSTER_X flagged by moderation', { mount: 'SampleIsland' }),
      ['rejection', 'ItemSystem/Posters/X/T_POSTER_X.uasset']);
  });

  it('an unknown moderation message blocks until ack', () => {
    write('[2026.11.12-03.00.00:000][  1]LogVKEditorModeration: Received 2 moderation results for project');
    const found = mg.scanLogs(state, logs);
    assert.equal(found[0][0], 'unreviewed');
    // Same 12-character id as the Python gate: md5 of the stripped line.
    assert.equal(found[0][1], createHash('md5').update(found[0][2]).digest('hex').slice(0, 12));
    assert.ok(mg.logReasons(state, ledger).length);
    state.unreviewed[found[0][1]].acked = { at: 'now', note: 'read it' };
    assert.deepEqual(mg.logReasons(state, ledger), []);
  });

  it('reads only new bytes, resets on rotation, re-reads a partial last line', () => {
    write(BLIND);
    mg.scanLogs(state, logs);
    const off = state.offsets['UnrealEditorFortnite.log'];
    assert.deepEqual(mg.scanLogs(state, logs), []);
    assert.equal(state.offsets['UnrealEditorFortnite.log'], off);
    writeFileSync(join(logs, 'UnrealEditorFortnite.log'), '[2026.11.12-03.00.00:000][  1]LogVKEditorModeration: new session result\n');
    assert.equal(mg.scanLogs(state, logs)[0][0], 'unreviewed');
    writeFileSync(join(logs, 'UnrealEditorFortnite.log'), '[2026.11.12-03.00.01:000][  1]LogVKEditorModeration: half', { flag: 'a' });
    assert.deepEqual(mg.scanLogs(state, logs), []);
    writeFileSync(join(logs, 'UnrealEditorFortnite.log'), ' written later\n', { flag: 'a' });
    assert.equal(mg.scanLogs(state, logs)[0][0], 'unreviewed');
  });

  it('skips logs older than 14 days', () => {
    write('[2026.10.01-03.00.00:000][  1]LogVKEditorModeration: stale result');
    const old = new Date(Date.now() - 20 * 86_400_000);
    utimesSync(join(logs, 'UnrealEditorFortnite.log'), old, old);
    assert.deepEqual(mg.scanLogs(state, logs), []);
  });

  it('ordinary lines are ignored', () => {
    for (const line of ['[2026.11.07-03.14.29:750][  0]LogConfig: Set CVar [[r.TSR.ShadingRejection.Flickering:1]]',
      'LogPluginManager: Mounting Project plugin ValkyrieEditorModeration',
      "LogGameFeatures: Display: Game feature 'LFNContentModeration' transitioned successfully."]) {
      assert.deepEqual(mg.classifyLogLine(line), [null, null], line);
    }
  });

  it('guardUpload scans the logs: blocks with no ledger, scan_logs and ack_log work', async () => {
    mkdirSync(env.UEFN_LOG_DIR, { recursive: true });
    writeFileSync(join(env.UEFN_LOG_DIR, 'UnrealEditorFortnite.log'), BLIND + '\n[2026.11.12-03.00.00:000][  1]LogVKEditorModeration: Received 1 moderation result\n');
    const g = guardUpload({ env, log: () => {} });
    assert.equal(g.ok, false);
    assert.match(g.error, /UNREVIEWED/);
    assert.match(g.error, /no backend access/);
    const scan = await gate({ action: 'scan_logs' });
    assert.equal(scan.verdict, 'BLOCK');
    assert.ok(scan.blind);
    const h = Object.keys(JSON.parse(readFileSync(env.UEFN_MODERATION_LOG_STATE, 'utf8')).unreviewed)[0];
    assert.equal((await gate({ action: 'ack_log', hash: h })).ok, false); // note required
    assert.equal((await gate({ action: 'ack_log', hash: h, note: 'read it; synced the page' })).ok, true);
    const after = guardUpload({ env, log: () => {} });
    assert.equal(after.ok, true);
    assert.match(after.note, /cannot see moderation results/);
  });
});

describe('external ledger', async () => {
  const mg = await import('../src/moderation-gate.js');
  // The schema a team ledger in revision control uses, with keys this client does not use.
  const teamLedger = () => ({
    ticket: 'T-1', project: 'Sample', module: MOD, sanctions_page: 'x', max_sync_age_hours: 24,
    p4_history_prefixes: ['//depot/Old/'], last_page_sync: '2026-11-11T20:21:50.336038-06:00',
    assets: {
      'Tex/T_Ads.uasset': {
        rule: 'All Bets Are Off', status: 'resolved', first: '2026-10-28T08:23:00-05:00', last: '2026-11-03T21:21:00-06:00',
        seen: ['2482@2026-10-28T08:23:00-05:00'], rejected_md5: [md5('casino')], note: 'CL 1', resolved_at: '2026-11-11T20:22:06.585512-06:00',
        renamed_to: 'Tex/T_New.uasset', fixed_md5: 'A3D305E94F7B6BE5F7689EFB50882A48', dropped_md5: ['FE7E5CD722A3E4B027C7BB1E6D4EC92C'], extra_field: { keep: true },
      },
    },
  });

  it('the pointer file (island-relative) and UEFN_MODERATION_LEDGER both redirect the ledger', () => {
    mkdirSync(join(island, '.uefn-mcp'), { recursive: true });
    writeFileSync(join(island, '.uefn-mcp', 'moderation-ledger-path.txt'), '# team ledger\nDocs/REJECTIONS.json\n');
    const p = mg.ledgerLocation({ env });
    assert.deepEqual([p.file, p.source], [join(island, 'Docs', 'REJECTIONS.json'), 'pointer']);
    const abs = join(ISOLATED, 'elsewhere.json');
    const e = mg.ledgerLocation({ env: { ...env, UEFN_MODERATION_LEDGER: abs } });
    assert.deepEqual([e.file, e.source], [abs, 'env']);
    assert.equal(mg.ledgerLocation({ env: { ...env, UEFN_MODERATION_LEDGER: 'x/l.json' } }).file, join(island, 'x', 'l.json'));
  });

  it('reads and writes the team schema losslessly and in the shared date format', async () => {
    const file = join(island, 'Docs', 'REJECTIONS.json');
    mkdirSync(join(island, 'Docs'), { recursive: true });
    writeFileSync(file, JSON.stringify(teamLedger(), null, 2));
    mkdirSync(join(island, '.uefn-mcp'), { recursive: true });
    writeFileSync(join(island, '.uefn-mcp', 'moderation-ledger-path.txt'), 'Docs/REJECTIONS.json\n');
    put('Tex/T_New.uasset', 'burgers');
    put('Tex/T_Two.uasset', 'smoke');
    const now = new Date('2026-11-12T10:00:00Z');
    const s = await gate({ action: 'sync', page_text: page([MOD, 2900, 'Tex/T_Two.uasset', 'Nov 11 2026 - 09:00 PM', 'Alcohol & Drug References']) }, now);
    assert.equal(s.ledger_source, 'pointer');
    assert.deepEqual(s.changes, ['NEW rejection: Tex/T_Two.uasset (Alcohol & Drug References)']);
    const after = JSON.parse(readFileSync(file, 'utf8'));
    const before = teamLedger();
    for (const k of ['ticket', 'project', 'sanctions_page', 'p4_history_prefixes', 'module']) assert.deepEqual(after[k], before[k], k);
    assert.deepEqual(after.assets['Tex/T_Ads.uasset'], before.assets['Tex/T_Ads.uasset']);
    assert.equal(after.content_root, undefined); // no machine path in a shared ledger
    assert.match(after.last_page_sync, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    assert.match(after.assets['Tex/T_Two.uasset'].seen[0], /^2900@2026-11-11T21:00:00[+-]\d\d:\d\d$/);
    put('Tex/T_New.uasset', 'casino'); // the renamed copy is back to the rejected bytes
    const c = await gate({ action: 'check' }, now);
    assert.ok(c.reasons.some((r) => r.startsWith('REGRESSED: Tex/T_New')));
  });
});

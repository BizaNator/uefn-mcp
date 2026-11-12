import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const {
  parseSanctionsPage, parsePageDate, checkLedger, guardUpload, moderationGate, pythonUploads, epicTargetUploads,
  UPLOADING_SESSION_ACTIONS, ledgerPath,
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
  env = { UEFN_PROJECT_PATH: island, LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'modgate-local-')) };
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

  it('a stale ledger blocks; a rejection after the fix reopens it', async () => {
    put('Tex/T_Ads.uasset', 'casino');
    await gate({ action: 'sync', page_text: page([MOD, 1, 'Tex/T_Ads.uasset', 'Nov 3 2026 - 09:21 PM', 'All Bets Are Off']) }, new Date('2026-11-04T00:00:00Z'));
    put('Tex/T_Ads.uasset', 'burgers');
    await gate({ action: 'resolve', asset: 'Tex/T_Ads.uasset', note: 'CL 1' }, new Date('2026-11-04T01:00:00Z'));
    const stale = await gate({ action: 'check' }, new Date('2026-11-05T12:00:00Z'));
    assert.match(stale.reasons.join(' '), /h ago/);
    const again = await gate({ action: 'sync', page_text: page([MOD, 9, 'Tex/T_Ads.uasset', 'Nov 6 2026 - 09:21 PM', 'All Bets Are Off']) }, new Date('2026-11-07T00:00:00Z'));
    assert.ok(again.changes.some((c) => c.startsWith('REOPENED')));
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
    assert.match(guardUpload({ env, log: () => {} }).note, /No moderation ledger/);
    assert.equal(guardUpload({ env: { ...env, UEFN_MODERATION_GATE: 'strict' }, log: () => {} }).ok, false);
    const logs = [];
    assert.equal(guardUpload({ env: { ...env, UEFN_MODERATION_GATE: '0' }, log: (m) => logs.push(m) }).ok, true);
    assert.match(logs[0], /DISABLED/);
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
  it('relay / Epic python that starts a session or pushes changes', () => {
    assert.ok(pythonUploads("unreal.ToolsetRegistry.execute_tool('ValkyrieFortniteToolset.SessionToolset', 'StartSession', '{}')"));
    assert.ok(pythonUploads('x("PushChanges")'));
    assert.ok(!pythonUploads("execute_tool('ValkyrieFortniteToolset.SessionToolset', 'StopSession', '{}')"));
    assert.ok(!pythonUploads('eal.save_asset(p)'));
  });
  it('Epic MCP targets', () => {
    assert.ok(epicTargetUploads({ tool: 'StartSession' }));
    assert.ok(epicTargetUploads({ tool: 'PushChanges' }));
    assert.ok(epicTargetUploads({ tool: 'execute_python', script: "x('StartSession')" }));
    assert.ok(!epicTargetUploads({ tool: 'GetSessionStatus' }));
  });
  it('session actions that upload, and the tool is always on', () => {
    assert.deepEqual([...UPLOADING_SESSION_ACTIONS].sort(), ['launch_session', 'push_changes', 'refresh_session']);
    assert.ok(CORE_TOOLS.includes('moderation_gate'));
    assert.ok(!existsSync(join(island, '.uefn-mcp')));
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

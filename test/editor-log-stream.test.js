import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, closeSync, fstatSync, lstatSync, mkdtempSync, openSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activeEditorLogRun, clearEditorLogRun, createEditorLogDelivery, createEditorLogStream, EDITOR_LOG_PATTERNS, EDITOR_LOG_READ_MAX, flagEditorLogLine,
  markEditorLogRun, parseEditorLogLine, redactEditorLogText, selectEditorLogLines,
} from '../src/editor-log-stream.js';
import { presenceTick } from '../src/machine-presence.js';
import { PlaytestHostedClient } from '../src/playtest-hosted.js';

const STAMP = '[2026.12.11-22.15.30:471][327]';

test('a UE log line becomes time, category, level and text', () => {
  const line = parseEditorLogLine(`${STAMP}LogVerse: Error: Script error in Shop.verse\r`);
  assert.deepEqual(line, { at: '2026-12-11T22:15:30.471Z', category: 'LogVerse', level: 'error', text: 'LogVerse: Error: Script error in Shop.verse' });
  assert.equal(parseEditorLogLine(`${STAMP}LogSolaris: Display: wrote digest`).level, 'display');
  assert.equal(parseEditorLogLine(`${STAMP}LogInit: Engine started`).level, 'log');
  assert.equal(parseEditorLogLine('   '), null);
  assert.equal(parseEditorLogLine('Unstamped Fatal error text').level, 'error');
});

test('known problems take the first pattern that matches, verified ones from real log lines', () => {
  assert.equal(flagEditorLogLine('LogWindows: Error: === Critical error: ==='), 'crash');
  assert.equal(flagEditorLogLine('LogNet: Warning: Failed to connect to beacon'), 'disconnect');
  assert.equal(flagEditorLogLine('VerseBuild: Error: Shop.verse(12,4): unknown identifier'), 'verse_build_error');
  assert.equal(flagEditorLogLine('LogVerse: Error: runtime'), 'verse_error');
  assert.equal(flagEditorLogLine('LogVKEditorModeration: Display: rejected /Island/T_Sign'), 'moderation');
  assert.equal(flagEditorLogLine('LogInterchangeImport: Error: Failed to import mesh'), 'import_error');
  assert.equal(flagEditorLogLine('LogTexture: Warning: T_Big was resized to 4096'), 'texture_resized');
  assert.equal(flagEditorLogLine('LogPython: Error: Traceback'), 'python_error');
  assert.equal(flagEditorLogLine('HITCHHUNTER: Hitch in GameThread of 912.0 ms'), 'hitch');
  assert.equal(flagEditorLogLine('LogStreaming: Display: loaded'), null);
  // Every pattern says whether it was checked against a real editor log.
  assert.ok(EDITOR_LOG_PATTERNS.every(p => typeof p.verified === 'boolean'));
});

test('redaction removes user names, e-mail, addresses and credentials before a line leaves the PC', () => {
  const out = redactEditorLogText('C:\\Users\\Biza\\AppData\\x /Users/bob/y alice@example.com 10.15.0.20:8092 Bearer abc.def token=s3cret uefn_sk_ABCDEFGHIJKLMNOP');
  assert.doesNotMatch(out, /Biza|bob|alice@|10\.15|abc\.def|s3cret|ABCDEFGHIJ/);
  assert.match(out, /<path>/);
});

test('only errors, warnings and flagged lines are sent; repeats collapse; the cap keeps problems first', () => {
  const raw = [
    `${STAMP}LogStreaming: Display: fine`,
    `${STAMP}LogVerse: Warning: slow`,
    `${STAMP}LogVerse: Warning: slow`,
    `${STAMP}LogVerse: Warning: slow`,
    `${STAMP}LogSceneGraph: Display: entity spawned`,
    `${STAMP}LogWindows: Error: Fatal error at C:\\Users\\Biza\\x.cpp`,
  ];
  const { lines, dropped } = selectEditorLogLines(raw);
  assert.equal(dropped, 0);
  assert.deepEqual(lines.map(l => [l.level, l.flag ?? null, l.repeat ?? 1]), [['warning', null, 3], ['display', 'scene_graph', 1], ['error', 'crash', 1]]);
  assert.match(lines[2].text, /<path>/);
  const many = Array.from({ length: 300 }, (_, i) => `${STAMP}LogX: Warning: w${i}`).concat(`${STAMP}LogWindows: Error: Fatal error`);
  const capped = selectEditorLogLines(many, { max: 50 });
  assert.equal(capped.lines.length, 50);
  assert.equal(capped.dropped, 251);
  assert.ok(capped.lines.some(l => l.flag === 'crash'));
});

const SCOPE = { org_id: 'org_aaaaaaaaaaaaaaaa', project_id: 'city' };
const PROJECT = 'C:/Synthetic Workspace/City/City.uefnproject';
const OTHER_PROJECT = 'C:/Other Studio/City/City.uefnproject';
const OPEN = file => `${STAMP}LogValkyrie: Opening project '${file}'\n`;
const WARN = text => `${STAMP}LogVerse: Warning: ${text}\n`;

function tailFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'elog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'UnrealEditorFortnite.log');
  let reads = 0;
  const fs = { openSync, fstatSync, lstatSync, closeSync, readSync(...args) { reads += args[3]; return readSync(...args); } };
  const stream = createEditorLogStream({ candidates: () => {
    try { return [{path, mtime: lstatSync(path).mtimeMs}]; } catch { return []; }
  }, fs });
  const authority = { ...SCOPE, session: 'session-a', projectFile: PROJECT, startedAt: Date.now() - 1000 };
  return { dir, path, stream, authority, read() { reads = 0; const result = stream.collect(authority); assert.ok(reads <= EDITOR_LOG_READ_MAX); return result; } };
}

test('unknown and same-basename other Studio logs emit nothing, a proven file emits only lines after its project marker', t => {
  const f = tailFixture(t);
  writeFileSync(f.path, WARN('before project') + OPEN(OTHER_PROJECT)
    + `LogValkyrie: Opening project '${PROJECT}'\n` + WARN('foreign warning'));
  assert.equal(f.read(), null);
  appendFileSync(f.path, OPEN(PROJECT) + WARN('this project'));
  assert.deepEqual(f.read().lines.map(l => l.text), ['LogVerse: Warning: this project']);
  appendFileSync(f.path, WARN('owned') + OPEN(OTHER_PROJECT) + WARN('confidential'));
  assert.equal(f.read(), null, 'switching scope with one growing log cannot carry old rows forward');
});

test('incremental bounded reads preserve an incomplete UTF-8 line and reverify rotation/reuse', t => {
  const f = tailFixture(t);
  writeFileSync(f.path, OPEN(PROJECT) + 'x'.repeat(3 * 1024 * 1024) + '\n' + WARN('old content'));
  assert.equal(f.read(), null);
  assert.deepEqual(f.read().lines, []);
  const split = Buffer.from(WARN('new 🙂 warning'));
  const offset = split.indexOf(Buffer.from('🙂'));
  appendFileSync(f.path, split.subarray(0, offset + 2));
  assert.deepEqual(f.read().lines, []);
  appendFileSync(f.path, split.subarray(offset + 2));
  assert.deepEqual(f.read().lines.map(l => l.text), ['LogVerse: Warning: new 🙂 warning']);
  renameSync(f.path, f.path + '.old');
  writeFileSync(f.path, OPEN(OTHER_PROJECT) + WARN('rotated foreign data'));
  assert.equal(f.read(), null);
  writeFileSync(f.path, OPEN(PROJECT) + WARN('rotated own data'));
  assert.deepEqual(f.read().lines.map(l => l.text), ['LogVerse: Warning: rotated own data']);
  writeFileSync(f.path, OPEN(OTHER_PROJECT) + WARN('in-place foreign data') + 'x'.repeat(300));
  assert.equal(f.read(), null);
});

test('pause or changed authorization excludes old backlog, and opt-out never reads', t => {
  const f = tailFixture(t);
  writeFileSync(f.path, OPEN(PROJECT) + WARN('first'));
  assert.equal(f.read().lines.length, 1);
  f.stream.suspend();
  appendFileSync(f.path, WARN('during pause'));
  assert.deepEqual(f.read().lines, []);
  appendFileSync(f.path, WARN('after resume'));
  assert.deepEqual(f.read().lines.map(l => l.text), ['LogVerse: Warning: after resume']);
  const delivery = createEditorLogDelivery({ collect() { assert.fail('privacy opted-out'); } }, { env: { UEFN_EDITOR_LOG_STREAM: '0' } });
  assert.equal(delivery.prepare(f.authority), undefined);
});

test('mixed profile paths, structured secrets, network addresses, and overlong Unicode do not leave the PC', () => {
  const raw = `{"RefreshToken": "synthetic secret phrase"} username=private_handle https://account.invalid/path?access=seed [2001:db8::42]:8000 \\\\host\\share\\private dir\\file.txt`;
  assert.doesNotMatch(redactEditorLogText(raw), /synthetic secret|private_handle|account\.invalid|seed|db8|private dir/);
  const lines = selectEditorLogLines([WARN('🙂'.repeat(400)).trim()]).lines;
  assert.ok(Buffer.byteLength(lines[0].text) <= 500);
  assert.doesNotMatch(lines[0].text, /\ufffd/);
  assert.equal(selectEditorLogLines([`${STAMP}Log${'Long'.repeat(20)}: Error: example`]).lines[0].category, undefined);
});

test('late acknowledgements, retry and run tags use an immutable, project-specific batch', t => {
  const f = tailFixture(t), env = { LOCALAPPDATA: f.dir };
  const at = Date.parse('2026-12-11T22:15:30.471Z');
  const ownRun = '1a8dca1e-ad6e-4e33-870a-b1fbc02ae111';
  const foreignRun = '1a8dca1e-ad6e-4e33-870a-b1fbc02ae222';
  const personal = {...SCOPE, org_id: 'personal_discord.123'};
  assert.equal(markEditorLogRun(foreignRun, { scope: personal, env, now: at - 1000 }), true);
  assert.equal(activeEditorLogRun({ scope: personal, env, now: at }).run_id, foreignRun);
  assert.equal(activeEditorLogRun({ scope: SCOPE, env, now: at }), null);
  assert.equal(markEditorLogRun(ownRun, { scope: SCOPE, env, now: at - 1000 }), true);
  assert.equal(clearEditorLogRun('another-run', { scope: SCOPE, env }), false);
  writeFileSync(f.path, OPEN(PROJECT) + WARN('first'));
  let tick = at;
  const delivery = createEditorLogDelivery(f.stream, { env, now: () => tick });
  const first = delivery.prepare(f.authority);
  assert.match(first.batch_id, /^[0-9a-f-]{36}$/);
  assert.equal(first.run_id, ownRun);
  assert.equal(first.org_id, SCOPE.org_id);
  appendFileSync(f.path, WARN('next'));
  clearEditorLogRun(ownRun, { scope: SCOPE, env });
  delivery.accept(first, { org_id: 'org_bbbbbbbbbbbbbbbb', stored: 1 });
  assert.deepEqual(delivery.prepare(f.authority), first);
  delivery.accept(first, { org_id: SCOPE.org_id, code: 'temporarily_unavailable', stored: 0 });
  assert.deepEqual(delivery.prepare(f.authority), first);
  delivery.accept(first, { org_id: SCOPE.org_id, stored: 0, duplicate: true });
  const next = delivery.prepare(f.authority);
  assert.notEqual(next.batch_id, first.batch_id);
  assert.equal(next.run_id, undefined);
  delivery.accept(first, { org_id: SCOPE.org_id, stored: 1 });
  assert.deepEqual(delivery.prepare(f.authority), next);
  tick += 5 * 60_000;
  assert.equal(delivery.prepare(f.authority), undefined);
});

function transport(calls, result, url = 'https://uefnmcp.com/mcp') {
  return new PlaytestHostedClient({ url, auth: async () => ({ ok: true, token: 'fixture-only-token' }),
    fetchImpl: async (to, opts) => {
      assert.equal(String(to), url);
      assert.equal(opts.headers.Authorization, 'Bearer fixture-only-token');
      assert.equal(opts.redirect, 'error');
      const rpc = JSON.parse(opts.body);
      if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (rpc.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} });
      assert.equal(rpc.params.name, 'studio_machine_checkin_all');
      calls.push(rpc.params.arguments);
      return Response.json({ jsonrpc: '2.0', id: rpc.id, ...(await result(rpc.params.arguments, calls.length)) });
    } });
}
const checkinResult = editor_log => ({ result: { structuredContent: { studios: [], editor_log } } });

test('the real signed check-in forwards only the authenticated current PC and returns the actual stored receipt', async t => {
  const f = tailFixture(t), calls = [];
  writeFileSync(f.path, OPEN(PROJECT) + WARN('fixture warning'));
  const hosted = transport(calls, (args, n) => n === 1
    ? Promise.reject(new Error('lost acknowledgement'))
    : checkinResult(args.editor_log ? {org_id: SCOPE.org_id, stored: 0, duplicate: true} : undefined));
  const relay = { ...SCOPE, state: 'running', engine: 'uefn', machine_id: 'fixture-pc' };
  let paused = false;
  const deps = { env: {}, signedIn: async () => true, hosted, machineId: relay.machine_id, checkUefn: async () => true,
    superviseRelay: async () => relay, lastRelay: relay, privacy: { allowed: () => !paused },
    editorLog: createEditorLogDelivery(f.stream),
    editorLogAuthority: async (routing, match) => {
      assert.deepEqual(routing, { ...SCOPE, machine_id: relay.machine_id });
      if (!await match((endpoint, token) => endpoint === 'https://uefnmcp.com/mcp' && token === 'fixture-only-token')) return null;
      return { ...f.authority, verify: async () => true };
    } };
  assert.match((await presenceTick(deps)).checkin.error, /lost acknowledgement/);
  assert.equal((await presenceTick(deps)).checkin.editor_log.duplicate, true);
  assert.deepEqual(calls[0].editor_log, calls[1].editor_log);
  assert.equal(calls[0].project_id, SCOPE.project_id);
  assert.doesNotMatch(JSON.stringify(calls), /Synthetic Workspace|uefnproject|fixture-only-token/);
  appendFileSync(f.path, WARN('do not collect while paused'));
  paused = true;
  await presenceTick(deps);
  assert.equal(Object.hasOwn(calls[2], 'editor_log'), false);
  paused = false;
  await presenceTick({ ...deps, lastRelay: { ...relay, machine_id: 'different-pc' } });
  assert.equal(Object.hasOwn(calls[3], 'editor_log'), false);
});

test('strict old Gateway retry is quiet afterward; alternate endpoints never get the field', async () => {
  const calls = [];
  const hosted = transport(calls, args => args.editor_log ? { error: {code: -32602, message: 'Unrecognized key editor_log'} } : checkinResult());
  let prepared = 0, suspended = 0;
  const editorLog = { prepare: async () => { prepared++; return { org_id: SCOPE.org_id, lines: [{text: 'fixture'}] }; }, suspend: () => suspended++, accept: () => assert.fail('unsupported') };
  const args = { machine_id: 'fixture-pc', project_id: 'city', editor_log: { lines: [{text: 'unscoped'}] } };
  await hosted.checkInMachine(args, {editorLog});
  await hosted.checkInMachine(args, {editorLog});
  assert.deepEqual(calls.map(args => args.editor_log?.lines[0].text), ['fixture', undefined, undefined]);
  assert.equal(prepared, 1);
  assert.equal(suspended, 2);
  const external = transport(calls, () => checkinResult(), 'https://alternate.invalid/mcp');
  await external.checkInMachine(args, {editorLog});
  assert.equal(calls.at(-1).editor_log, undefined);
  assert.equal(prepared, 1);
});

test('local log authority requires the registered Windows process, caller, machine, Studio and project', async t => {
  const { localEditorLogAuthority, startEditorRelay, stopEditorRelay } = await import('../src/editor-hosted-relay.js');
  const f = tailFixture(t);
  const projectFile = join(f.dir, 'City.uefnproject');
  writeFileSync(projectFile, JSON.stringify({ title: 'City' }));
  const endpoint = 'http://127.0.0.1:8010/mcp';
  const identity = { instance: { processId: 51, projectName: 'City', projectFile }, serverInfo: { name: 'Epic fixture' } };
  const client = { url: endpoint, ...identity, connect: async () => {} };
  const discovery = { ok: true, endpoint, identity, catalog: { toolsets: [{ name: 'Fixture', described: true,
    tools: [{ name: 'Fixture.Ping', inputSchema: { type: 'object', properties: {} } }] }] } };
  let tick = BigInt(Date.now()) * 10000n + 621355968000000000n;
  let resume;
  const hosted = {
    call: async name => {
      if (name === 'project_identify') return { found: true, org_id: SCOPE.org_id, project: { canonical_id: 'city' } };
      if (name === 'editor_relay_poll') return new Promise(resolve => { resume = resolve; });
      return {};
    },
    registerEditorRelay: async () => ({ registered: { catalog_sha256: 'fixture' }, matchesRegistration: async endpoint => endpoint === 'trusted-fixture' }),
  };
  const relay = await startEditorRelay({ ...SCOPE, machine_id: 'fixture-pc' }, { client, hosted, discover: async () => discovery,
    runtimeProbe: { platform: 'win32', run: async () => ({ stdout: JSON.stringify({ pid: 51, start_ticks: tick.toString(),
      host_key: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }) }) } });
  t.after(() => { stopEditorRelay(); resume?.({}); });
  assert.equal(relay.state, 'running');
  const route = { ...SCOPE, machine_id: 'fixture-pc' };
  const match = verify => verify('trusted-fixture');
  for (const wrong of [{ machine_id: 'foreign-pc' }, { org_id: 'org_bbbbbbbbbbbbbbbb' }, { project_id: 'foreign' }]) {
    assert.equal(await localEditorLogAuthority({ ...route, ...wrong }, match), null);
  }
  const notSigned = await localEditorLogAuthority(route, verify => verify('other-endpoint'));
  assert.equal(await notSigned.verify(), false);
  const authority = await localEditorLogAuthority(route, match);
  assert.equal(authority.projectFile, projectFile);
  assert.equal(await authority.verify(), true);
  tick += 10_000n;
  await assert.rejects(authority.verify(), /native_editor_identity_changed/);
  stopEditorRelay();
  assert.equal(await authority.verify(), false);
});

test('an ambiguous set of live log files cannot choose a source by last-write time', t => {
  const f = tailFixture(t);
  const second = join(f.dir, 'UnrealEditorFortnite_2.log');
  writeFileSync(f.path, OPEN(PROJECT) + WARN('first editor'));
  writeFileSync(second, OPEN(PROJECT) + WARN('second editor'));
  const stream = createEditorLogStream({ candidates: () => [f.path, second].map(path => ({ path, mtime: lstatSync(path).mtimeMs })) });
  assert.equal(stream.collect(f.authority), null);
  const crowded = createEditorLogStream({ candidates: () => Array.from({length: 9}, () => ({path: f.path, mtime: lstatSync(f.path).mtimeMs})),
    fs: { lstatSync() { assert.fail('excess candidates should not be opened'); } } });
  assert.equal(crowded.collect(f.authority), null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activeEditorLogRun, clearEditorLogRun, createEditorLogStream, editorLogField, EDITOR_LOG_PATTERNS, flagEditorLogLine,
  markEditorLogRun, parseEditorLogLine, redactEditorLogText, selectEditorLogLines,
} from '../src/editor-log-stream.js';
import { presenceTick } from '../src/machine-presence.js';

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
  assert.match(out, /Users\\<user>\\AppData/);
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
  assert.match(lines[2].text, /Users\\<user>/);
  const many = Array.from({ length: 300 }, (_, i) => `${STAMP}LogX: Warning: w${i}`).concat(`${STAMP}LogWindows: Error: Fatal error`);
  const capped = selectEditorLogLines(many, { max: 50 });
  assert.equal(capped.lines.length, 50);
  assert.equal(capped.dropped, 251);
  assert.ok(capped.lines.some(l => l.flag === 'crash'));
});

test('the stream sends only new lines, starts a big old log at its end, and follows a fresh session from its start', () => {
  const dir = mkdtempSync(join(tmpdir(), 'elog-'));
  const path = join(dir, 'UnrealEditorFortnite.log');
  writeFileSync(path, 'x'.repeat(300 * 1024) + '\n' + `${STAMP}LogWindows: Error: Fatal error old\n`);
  const stream = createEditorLogStream({ resolvePath: () => path });
  assert.deepEqual(stream.collect().lines, []);
  appendFileSync(path, `${STAMP}LogVerse: Error: new one\n${STAMP}LogVerse: Error: partial`);
  let batch = stream.collect();
  assert.deepEqual(batch.lines.map(l => l.text), ['LogVerse: Error: new one']);
  appendFileSync(path, ' line\n');
  batch = stream.collect();
  assert.deepEqual(batch.lines.map(l => l.text), ['LogVerse: Error: partial line']);
  // The editor restarted: a new, smaller log is read from the start.
  writeFileSync(path, `${STAMP}LogWindows: Error: Fatal error new session\n`);
  batch = stream.collect();
  assert.equal(batch.lines[0].flag, 'crash');
  // No log: nothing, and no throw.
  assert.equal(createEditorLogStream({ resolvePath: () => join(dir, 'missing.log') }).collect(), null);
});

test('a playtest or a recording tags lines with its run; a recording inside a playtest keeps the playtest id', () => {
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'elog-run-')) };
  assert.equal(activeEditorLogRun({ env }), null);
  assert.ok(markEditorLogRun('run-1', { env }));
  assert.equal(markEditorLogRun('take-9', { env, ifIdle: true }), false);
  assert.equal(activeEditorLogRun({ env }), 'run-1');
  assert.equal(clearEditorLogRun('take-', { env, prefix: true }), false);
  const stream = { collect: () => ({ lines: [{ level: 'error', text: 'x' }] }) };
  assert.deepEqual(editorLogField(stream, { env }), { run_id: 'run-1', lines: [{ level: 'error', text: 'x' }] });
  assert.ok(clearEditorLogRun('run-1', { env }));
  assert.deepEqual(editorLogField(stream, { env }), { lines: [{ level: 'error', text: 'x' }] });
  assert.equal(editorLogField(stream, { env: { ...env, UEFN_EDITOR_LOG_STREAM: '0' } }), undefined);
  assert.equal(editorLogField(stream, { env, paused: true }), undefined);
  assert.equal(markEditorLogRun('../bad', { env }), false);
});

test('a presence tick sends editor log lines only with an open project, and reports whether the check-in landed', async () => {
  const calls = [];
  const hosted = { call: async (name, args) => { calls.push(args); return { checked_in: 1, studios: [] }; } };
  const sent = [];
  const deps = { env: {}, signedIn: async () => true, hosted, machineId: 'EROS', checkUefn: async () => true,
    superviseRelay: async () => ({ state: 'running', project_id: 'city' }),
    editorLog: () => ({ lines: [{ level: 'error', text: 'LogVerse: Error: x' }] }), editorLogSent: ok => sent.push(ok) };
  await presenceTick({ ...deps, lastRelay: { state: 'running', project_id: 'city' } });
  assert.deepEqual(calls[0].editor_log, { lines: [{ level: 'error', text: 'LogVerse: Error: x' }] });
  await presenceTick({ ...deps, lastRelay: { state: 'starting' } });
  assert.equal('editor_log' in calls[1], false);
  assert.deepEqual(sent, [true, true]);
  const failing = { call: async () => { throw new Error('offline'); } };
  await presenceTick({ ...deps, hosted: failing, lastRelay: { state: 'running', project_id: 'city' } });
  assert.deepEqual(sent, [true, true, false]);
});

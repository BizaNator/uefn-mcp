import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LOGS = mkdtempSync(join(tmpdir(), 'leaked-objects-'));
process.env.UEFN_LOG_DIR = LOGS;
process.env.FORTNITE_LOG_DIR = LOGS;
delete process.env.UEFN_PROJECT_PATH;
delete process.env.UEFN_PROJECT_NAME;

const {
  LEAKED_OBJECTS_ADVICE,
  annotateLeakedObjects,
  annotateMcpTextResult,
  collectPushWindowText,
  leakedObjectsFromBuildLines,
  leakedObjectsWarning,
  markEditorLog,
  readEditorLogSince,
  readEditorLogWindow,
} = await import('../src/verse-push-warning.js');
const { getVerseErrors, getBuildStatus } = await import('../src/log-parser.js');

const SAMPLE = '[2026.11.16-18.04.12:083][  7]LogValkyrie: Warning: Pushing Verse-only changes leaked objects. Relaunch the session or push all changes.';

describe('leaked objects warning (FORT-1196365)', () => {
  it('reads a sample editor log line as a warning, not a failure', () => {
    const hit = leakedObjectsWarning(SAMPLE);
    assert.equal(hit.leaked_objects, true);
    assert.equal(hit.ticket, 'FORT-1196365');
    assert.equal(hit.advice, LEAKED_OBJECTS_ADVICE);
    assert.match(hit.advice, /Relaunch the session or do a full Push Changes/);
    assert.match(hit.advice, /FORT-1196365/);
    assert.equal(hit.skill, 'uefn-verse-pitfalls');
    assert.match(hit.line, /LogValkyrie: Warning: Pushing Verse-only changes leaked objects/);

    const pushed = annotateLeakedObjects({ ok: true, result: 'pushed' }, SAMPLE);
    assert.equal(pushed.ok, true);
    assert.equal(pushed.leaked_objects, true);
    assert.equal(pushed.advice, LEAKED_OBJECTS_ADVICE);
    assert.equal(pushed.ticket, 'FORT-1196365');
    assert.equal(pushed.result, 'pushed');

    const compiled = annotateLeakedObjects({ ok: false, numErrors: 2 }, SAMPLE);
    assert.equal(compiled.ok, false);
    assert.equal(compiled.leaked_objects, true);
    assert.equal(compiled.numErrors, 2);
  });

  it('leaves a clean push unchanged', () => {
    const clean = { ok: true, result: 'pushed' };
    assert.equal(annotateLeakedObjects(clean, 'VerseBuild: SUCCESS -- Build complete.'), clean);
    assert.equal(leakedObjectsWarning('leaked objects'), null);
    assert.equal(leakedObjectsWarning('Pushing changes'), null);
  });

  it('uses only the push window, including workflow log lines', () => {
    const lines = [
      'earlier Pushing Verse-only changes leaked objects',
      'GatherAllVersePackages() took 1 ms',
      'VerseBuild: SUCCESS -- Build complete.',
    ];
    assert.equal(leakedObjectsFromBuildLines(lines, 1), null);
    const windowed = [
      'GatherAllVersePackages() took 1 ms',
      SAMPLE,
      'VerseBuild: SUCCESS -- Build complete.',
    ];
    assert.equal(leakedObjectsFromBuildLines(windowed, 1).leaked_objects, true);
    const text = collectPushWindowText({
      logs: [{ severity: 'Warning', message: SAMPLE }],
      result: { message: 'pushed' },
      editorText: '',
    });
    assert.equal(annotateLeakedObjects({ ok: true }, text).leaked_objects, true);
  });

  it('reads only editor-log bytes appended after the mark', () => {
    const path = join(LOGS, 'push-window.log');
    const prior = 'old line that already warned\n';
    writeFileSync(path, prior);
    const mark = markEditorLog(() => ({ path }));
    assert.equal(mark.offset, Buffer.byteLength(prior));
    assert.equal(readEditorLogSince(mark), '');
    writeFileSync(path, prior + SAMPLE + '\n');
    const slice = readEditorLogSince(mark);
    assert.equal(slice, SAMPLE + '\n');
    const pushed = annotateLeakedObjects({ ok: true }, slice);
    assert.equal(pushed.ok, true);
    assert.equal(pushed.leaked_objects, true);
  });

  it('polls the push window until the warning is flushed', async () => {
    let calls = 0;
    const text = await readEditorLogWindow({ path: 'ignored', offset: 0 }, {
      timeoutMs: 500,
      intervalMs: 1,
      sleep: async () => {},
      read: () => {
        calls += 1;
        return calls < 2 ? 'still pushing' : SAMPLE;
      },
    });
    assert.match(text, /leaked objects/i);
    assert.equal(calls, 2);
  });

  it('keeps a hotkey push result successful', () => {
    const mcp = {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, action: 'push_verse_only' }) }],
    };
    const out = annotateMcpTextResult(mcp, SAMPLE);
    const body = JSON.parse(out.content[0].text);
    assert.equal(body.ok, true);
    assert.equal(body.leaked_objects, true);
    assert.equal(body.action, 'push_verse_only');
    assert.equal(out.isError, undefined);
    assert.equal(annotateMcpTextResult(mcp, 'chord sent'), mcp);
  });

  it('get_verse_errors and get_build_status surface the warning inside the build window', () => {
    const body = [
      '[2026.11.16-18.03.00:000][  1]LogValkyrie: Warning: Pushing Verse-only changes leaked objects. stale',
      '[2026.11.16-18.04.11:000][  1]LogSolaris: Display: GatherAllVersePackages() took 1 ms',
      SAMPLE,
      '[2026.11.16-18.04.12:100][  7]VerseBuild: SUCCESS -- Build complete.',
    ].join('\n');
    writeFileSync(join(LOGS, 'UnrealEditorFortnite.log'), body);
    const errors = getVerseErrors();
    assert.equal(errors.buildStatus, 'success');
    assert.equal(errors.leaked_objects, true);
    assert.equal(errors.ticket, 'FORT-1196365');
    assert.match(errors.advice, /full Push Changes/);
    const status = getBuildStatus();
    assert.equal(status.status, 'success');
    assert.equal(status.leaked_objects, true);
    assert.equal(status.warning.leaked_objects, true);
  });
});

describe('push result wiring', () => {
  it('compile, push, watch, and session push paths attach the warning', async () => {
    const { readFileSync } = await import('node:fs');
    const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
    const watcher = readFileSync(new URL('../src/build-watcher.js', import.meta.url), 'utf8');
    assert.match(server, /annotateLeakedObjects/);
    assert.match(server, /collectPushWindowText/);
    assert.match(server, /readEditorLogWindow/);
    assert.match(server, /action === 'push_verse_only' \|\| action === 'push_changes'/);
    assert.match(watcher, /annotateLeakedObjects/);
    assert.match(watcher, /LEAKED_OBJECTS_RE/);
    rmSync(LOGS, { recursive: true, force: true });
  });
});

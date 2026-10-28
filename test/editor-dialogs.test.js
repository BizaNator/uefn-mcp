// get_editor_dialogs / dismiss_editor_dialog and the relay-timeout dialog check.
// The Win32 runner is injected: these tests need no desktop and no editor.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'net';
import { EventEmitter } from 'events';
import {
  classifyEditorWindows,
  catalogueEntry,
  DIALOG_CATALOGUE,
  getEditorDialogs,
  dismissEditorDialog,
  checkDialogsAfterTimeout,
  formatDialogNote,
  runDialogScript,
  panelTitles,
  asList,
} from '../src/editor-dialogs.js';
import { runEditorPython, isGameThreadTimeout } from '../src/editor-python-client.js';

const PID = 39188;
const rect = { left: 0, top: 0, right: 400, bottom: 200 };
const win = (hwnd, title, extra = {}) => ({ hwnd, pid: PID, title, className: 'UnrealWindow', rect, enabled: true, owner: 0, ...extra });

const MAIN = win(100, 'Unreal Editor for Fortnite');
const TOAST = win(103, '', { rect: { left: 3800, top: 1000, right: 4152, bottom: 1110 } });
const PROGRESS = win(104, '', { rect: { left: 3513, top: 967, right: 4167, bottom: 1108 } });
const UNTITLED = win(105, '', { rect: { left: 100, top: 100, right: 700, bottom: 500 } });
const PANELS = [win(101, 'Spatial Profiler'), win(102, 'View Changes'), TOAST];
const CMD = win(200, 'Custom Material Detected');
const VVE = win(201, 'Verse Validation Errors');
const VBE = win(202, 'Verse Build Errors');
const SAVE = win(203, 'Save Content');
const MAP = win(204, 'Make Assets Private');
const ODD = win(205, 'Something Else');

/** Fake editor_dialogs.ps1: tracks open windows, applies raise/close like the script. */
function fakeRunner(windows, { closeWorks = true } = {}) {
  let open = [...windows];
  const calls = [];
  const run = async ({ raise = [], close = [] } = {}) => {
    calls.push({ raise, close });
    const owned = (h) => open.some((w) => w.hwnd === Number(h));
    const result = {
      ok: true,
      processes: [{ pid: PID, name: 'UnrealEditorFortnite-Win64-Shipping' }],
      raised: raise.filter(owned).map(Number),
      closed: close.filter(owned).map(Number),
      refused: [...raise, ...close].filter((h) => !owned(h)).map((h) => ({ hwnd: h, reason: 'not an editor window' })),
    };
    if (closeWorks) open = open.filter((w) => !close.map(Number).includes(w.hwnd));
    result.windows = [...open];
    return result;
  };
  return { run, calls };
}

describe('classifyEditorWindows', () => {
  it('keeps the main window and known panels out of the dialog list', () => {
    const { main, panels, dialogs } = classifyEditorWindows([MAIN, ...PANELS]);
    assert.equal(main.length, 1);
    assert.equal(panels.length, 3);
    assert.equal(dialogs.length, 0);
  });

  it('treats a "<project> - Unreal Editor for Fortnite" title as the main window', () => {
    const { main, dialogs } = classifyEditorWindows([win(1, 'MyIslandProject - Unreal Editor for Fortnite')]);
    assert.equal(main.length, 1);
    assert.equal(dialogs.length, 0);
  });

  it('flags every other title and maps the known ones to the catalogue', () => {
    const { dialogs } = classifyEditorWindows([MAIN, CMD, VVE, VBE, SAVE, MAP, ODD]);
    assert.deepEqual(dialogs.map((d) => d.id), [
      'custom-material-detected',
      'verse-validation-errors',
      'verse-build-errors',
      'save-content',
      'make-assets-private',
      'unknown',
    ]);
    const byId = Object.fromEntries(dialogs.map((d) => [d.id, d]));
    assert.equal(byId['custom-material-detected'].autoDismiss, true);
    assert.equal(byId['custom-material-detected'].blocking, false);
    for (const id of ['verse-validation-errors', 'verse-build-errors']) {
      assert.equal(byId[id].blocking, true);
      assert.equal(byId[id].autoDismiss, false);
      assert.match(byId[id].action, /Never Continue/);
    }
    for (const id of ['save-content', 'make-assets-private', 'unknown']) {
      assert.equal(byId[id].autoDismiss, false, id);
    }
  });

  it('untitled: small toast is fine, ~654x141 progress bar is busy, any other size is a dialog', () => {
    const { panels, busy, dialogs } = classifyEditorWindows([MAIN, TOAST, PROGRESS, UNTITLED]);
    assert.deepEqual(panels.map((w) => w.hwnd), [TOAST.hwnd]);
    assert.deepEqual(busy.map((w) => w.hwnd), [PROGRESS.hwnd]);
    assert.deepEqual(dialogs.map((d) => [d.hwnd, d.id]), [[UNTITLED.hwnd, 'unknown']]);
  });

  it('accepts extra panel titles from UEFN_EDITOR_PANEL_TITLES', () => {
    const panels = panelTitles({ UEFN_EDITOR_PANEL_TITLES: 'Viewport 1, Output Log' });
    const { dialogs } = classifyEditorWindows([win(9, 'Viewport 1'), win(10, 'Output Log')], { panels });
    assert.equal(dialogs.length, 0);
  });

  it('matches "Select Content to Save" as save-content', () => {
    assert.equal(catalogueEntry('Select Content to Save').id, 'save-content');
  });
});

describe('getEditorDialogs', () => {
  it('reports no editor when no process is running', async () => {
    const out = await getEditorDialogs({ run: async () => ({ ok: true, processes: [], windows: [] }) });
    assert.equal(out.editorRunning, false);
    assert.equal(out.dialogCount, 0);
    assert.match(out.hint, /No UnrealEditorFortnite/);
  });

  it('lists dialogs, marks blocking, and does not raise unless asked', async () => {
    const { run, calls } = fakeRunner([MAIN, ...PANELS, CMD, VVE]);
    const out = await getEditorDialogs({ run });
    assert.equal(out.dialogCount, 2);
    assert.equal(out.blocking, true);
    assert.match(out.hint, /Blocking dialog open/);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].raise, []);
  });

  it('raise=true raises exactly the dialogs, never the main window or panels', async () => {
    const { run, calls } = fakeRunner([MAIN, ...PANELS, CMD, SAVE]);
    const out = await getEditorDialogs({ run, raise: true });
    assert.deepEqual(calls[1].raise, [CMD.hwnd, SAVE.hwnd]);
    assert.deepEqual(out.raised, [CMD.hwnd, SAVE.hwnd]);
  });

  it('reports a progress bar as busy, not as a dialog, and never raises it', async () => {
    const { run, calls } = fakeRunner([MAIN, TOAST, PROGRESS]);
    const out = await getEditorDialogs({ run, raise: true });
    assert.equal(out.dialogCount, 0);
    assert.equal(out.busy, true);
    assert.deepEqual(out.progressWindows.map((w) => w.hwnd), [PROGRESS.hwnd]);
    assert.match(out.hint, /editor is busy/);
    assert.equal(calls.length, 1, 'nothing to raise');
  });

  it('notes a disabled main window when no dialog window is listed', async () => {
    const out = await getEditorDialogs({
      run: async () => ({ ok: true, processes: [{ pid: PID }], windows: [win(100, 'Unreal Editor for Fortnite', { enabled: false })] }),
    });
    assert.equal(out.mainWindowDisabled, true);
    assert.match(out.hint, /disabled/);
  });
});

describe('dismissEditorDialog', () => {
  it('closes Custom Material Detected and verifies it is gone', async () => {
    const { run, calls } = fakeRunner([MAIN, CMD]);
    const out = await dismissEditorDialog({ title: 'custom material detected', run, wait: async () => {} });
    assert.equal(out.ok, true);
    assert.equal(out.closed, true);
    assert.equal(out.suppressed, false);
    assert.match(out.note, /Don't show this again" was not ticked/);
    assert.deepEqual(calls.find((c) => c.close.length).close, [CMD.hwnd]);
  });

  it('reports failure when the dialog is still open after WM_CLOSE', async () => {
    const { run } = fakeRunner([MAIN, CMD], { closeWorks: false });
    const out = await dismissEditorDialog({ title: 'Custom Material Detected', run, wait: async () => {} });
    assert.equal(out.ok, false);
    assert.equal(out.closed, false);
    assert.match(out.error, /still open/);
  });

  for (const dlg of [VVE, VBE]) {
    it(`never answers "${dlg.title}"`, async () => {
      const { run, calls } = fakeRunner([MAIN, dlg]);
      const out = await dismissEditorDialog({ title: dlg.title, run, wait: async () => {} });
      assert.equal(out.ok, false);
      assert.equal(out.refused, true);
      assert.equal(out.blocking, true);
      assert.match(out.error, /never auto-answered/);
      assert.ok(calls.every((c) => c.close.length === 0), 'must not post WM_CLOSE');
    });
  }

  for (const dlg of [SAVE, MAP, ODD]) {
    it(`refuses to auto-answer "${dlg.title}"`, async () => {
      const { run, calls } = fakeRunner([MAIN, dlg]);
      const out = await dismissEditorDialog({ hwnd: dlg.hwnd, run, wait: async () => {} });
      assert.equal(out.ok, false);
      assert.equal(out.refused, true);
      assert.ok(calls.every((c) => c.close.length === 0), 'must not post WM_CLOSE');
    });
  }

  it('tells a progress dialog to wait instead of clicking it', async () => {
    const { run } = fakeRunner([MAIN, MAP]);
    const out = await dismissEditorDialog({ title: 'Make Assets Private', run, wait: async () => {} });
    assert.match(out.error, /still running/);
    assert.match(out.error, /Wait for it/);
    assert.doesNotMatch(out.error, /cu_click/);
  });

  it('treats a scalar closed hwnd from PowerShell 5.1 ConvertTo-Json as closed', async () => {
    let open = [MAIN, CMD];
    const run = async ({ close = [] } = {}) => {
      const closed = close.length ? CMD.hwnd : [];
      if (close.length) open = open.filter((w) => w.hwnd !== CMD.hwnd);
      return {
        ok: true,
        processes: [{ pid: PID, name: 'UnrealEditorFortnite-Win64-Shipping' }],
        windows: [...open],
        raised: [],
        closed,
        refused: [],
      };
    };
    const out = await dismissEditorDialog({ title: 'Custom Material Detected', run, wait: async () => {} });
    assert.equal(out.ok, true);
    assert.equal(out.closed, true);
  });

  it('action=raise brings even a blocking dialog to the front without answering it', async () => {
    const { run, calls } = fakeRunner([MAIN, VVE]);
    const out = await dismissEditorDialog({ title: 'Verse Validation', action: 'raise', run });
    assert.equal(out.ok, true);
    assert.equal(out.raised, true);
    assert.ok(calls.every((c) => c.close.length === 0));
  });

  it('returns the open dialogs when nothing matches', async () => {
    const { run } = fakeRunner([MAIN, CMD]);
    const out = await dismissEditorDialog({ title: 'Nope', run });
    assert.equal(out.ok, false);
    assert.deepEqual(out.dialogs.map((d) => d.id), ['custom-material-detected']);
  });

  it('never targets the main window', async () => {
    const { run } = fakeRunner([MAIN]);
    const out = await dismissEditorDialog({ title: 'Unreal Editor for Fortnite', run });
    assert.equal(out.ok, false);
    assert.match(out.error, /no open editor dialog/);
  });
});

describe('checkDialogsAfterTimeout / formatDialogNote', () => {
  it('summarizes open dialogs for an error message', async () => {
    const { run } = fakeRunner([MAIN, CMD, VBE]);
    const check = await checkDialogsAfterTimeout({ run, env: {} });
    assert.equal(check.checked, true);
    assert.equal(check.dialogs.length, 2);
    const note = formatDialogNote(check);
    assert.match(note, /"Custom Material Detected" \[custom-material-detected\]/);
    assert.match(note, /"Verse Build Errors" \[verse-build-errors, BLOCKING\]/);
  });

  it('says so when no dialog is open', async () => {
    const { run } = fakeRunner([MAIN, ...PANELS]);
    const note = formatDialogNote(await checkDialogsAfterTimeout({ run, env: {} }));
    assert.match(note, /no editor dialog is open/);
  });

  it('says the editor is busy when only a progress bar is up', async () => {
    const { run } = fakeRunner([MAIN, PROGRESS]);
    const check = await checkDialogsAfterTimeout({ run, env: {} });
    assert.equal(check.busy, true);
    assert.equal(check.dialogs.length, 0);
    assert.match(formatDialogNote(check), /Relay timeouts are expected/);
  });

  it('flags an untitled window of another size as an unknown dialog', async () => {
    const { run } = fakeRunner([MAIN, UNTITLED]);
    const note = formatDialogNote(await checkDialogsAfterTimeout({ run, env: {} }));
    assert.match(note, /"\(untitled\)" \[unknown\]/);
  });

  it('is bounded when the runner never settles', async () => {
    const start = Date.now();
    const check = await checkDialogsAfterTimeout({ run: () => new Promise(() => {}), timeoutMs: 100, env: {} });
    assert.ok(Date.now() - start < 1000);
    assert.equal(check.checked, false);
    assert.match(formatDialogNote(check), /did not run/);
  });

  it('can be disabled with UEFN_TIMEOUT_DIALOG_CHECK=0', async () => {
    let called = false;
    const check = await checkDialogsAfterTimeout({ run: async () => { called = true; return {}; }, env: { UEFN_TIMEOUT_DIALOG_CHECK: '0' } });
    assert.equal(called, false);
    assert.equal(check.checked, false);
  });

  it('does not throw when the runner returns null or throws', async () => {
    const missing = await checkDialogsAfterTimeout({ run: async () => null, env: {} });
    assert.equal(missing.checked, false);
    assert.deepEqual(missing.dialogs, []);
    const boom = await checkDialogsAfterTimeout({ run: () => { throw new Error('boom'); }, env: {} });
    assert.equal(boom.checked, false);
    assert.match(boom.error, /boom/);
    assert.match(formatDialogNote(undefined), /did not run/);
    assert.match(formatDialogNote({ checked: true }), /no editor dialog is open/);
  });

  it('keeps one unwrapped editor process and window as lists', async () => {
    assert.deepEqual(asList({ pid: PID }), [{ pid: PID }]);
    const out = await getEditorDialogs({
      run: async () => ({
        ok: true,
        processes: { pid: PID, name: 'UnrealEditorFortnite-Win64-Shipping' },
        windows: win(100, 'Unreal Editor for Fortnite'),
      }),
    });
    assert.equal(out.editorRunning, true);
    assert.equal(out.dialogCount, 0);
    assert.equal(out.mainWindows.length, 1);
  });
});

describe('runDialogScript', () => {
  it('returns unsupported off Windows without spawning', async () => {
    let spawned = false;
    const out = await runDialogScript({ platform: 'linux', spawnFn: () => { spawned = true; } });
    assert.equal(out.ok, false);
    assert.equal(out.unsupported, true);
    assert.equal(spawned, false);
  });

  it('passes -EditorPid / -Raise / -Close and parses the JSON line', async () => {
    let seen;
    const spawnFn = (exe, args) => {
      seen = args;
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => {
        child.stdout.emit('data', Buffer.from(`${JSON.stringify({ ok: true, processes: [], windows: [] })}\r\n`));
        child.emit('close', 0);
      });
      return child;
    };
    const out = await runDialogScript({
      platform: 'win32', spawnFn, pid: 42, raise: [1, 2], close: [3], repoRoot: '/repo', exists: () => true, env: {},
    });
    assert.equal(out.ok, true);
    assert.ok(seen.includes('-File'));
    assert.deepEqual(seen.slice(seen.indexOf('-EditorPid'), seen.indexOf('-EditorPid') + 2), ['-EditorPid', '42']);
    assert.deepEqual(seen.slice(seen.indexOf('-Raise'), seen.indexOf('-Raise') + 2), ['-Raise', '1,2']);
    assert.deepEqual(seen.slice(seen.indexOf('-Close'), seen.indexOf('-Close') + 2), ['-Close', '3']);
    assert.ok(!seen.includes('-Command'));
  });

  it('unwraps PowerShell 5.1 one-element JSON values into arrays', async () => {
    const payload = {
      ok: true,
      processes: { pid: 7, name: 'UnrealEditorFortnite-Win64-Shipping' },
      windows: { hwnd: 1, title: 'Unreal Editor for Fortnite' },
      raised: 3,
      closed: 4,
      refused: { hwnd: 5, reason: 'not a known safe notice' },
    };
    const spawnFn = () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => {
        child.stdout.emit('data', Buffer.from(`${JSON.stringify(payload)}\n`));
        child.emit('close', 0);
      });
      return child;
    };
    const out = await runDialogScript({ platform: 'win32', spawnFn, repoRoot: '/repo', exists: () => true, env: {} });
    assert.ok(Array.isArray(out.processes));
    assert.ok(Array.isArray(out.windows));
    assert.deepEqual(out.raised, [3]);
    assert.deepEqual(out.closed, [4]);
    assert.equal(out.refused[0].reason, 'not a known safe notice');
  });
});

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

describe('runEditorPython attaches the dialog check to timeouts', () => {
  const stubCheck = (dialogs) => async () => ({ checked: true, editorRunning: true, dialogs });
  const cmd = { hwnd: 200, title: 'Custom Material Detected', id: 'custom-material-detected', blocking: false, autoDismiss: true, action: 'OK' };

  it('recognizes the relay reply', () => {
    assert.equal(isGameThreadTimeout('game-thread timeout'), true);
    assert.equal(isGameThreadTimeout('NameError'), false);
  });

  it('relay "game-thread timeout" reply gets dialogs + hint', async () => {
    const server = net.createServer((conn) => {
      conn.on('data', () => {
        conn.write(`${JSON.stringify({ ok: false, stdout: '', result: null, error: 'game-thread timeout' })}\n`);
        conn.end();
      });
    });
    const port = await listen(server);
    try {
      const out = await runEditorPython('RESULT = 1', { port, timeoutMs: 5000, dialogCheck: stubCheck([cmd]) });
      assert.equal(out.ok, false);
      assert.equal(out.error, 'game-thread timeout');
      assert.deepEqual(out.dialogs, [cmd]);
      assert.match(out.hint, /Custom Material Detected/);
    } finally {
      server.close();
    }
  });

  it('client-side timeout error names the dialogs and carries err.dialogs', async () => {
    const server = net.createServer();
    const port = await listen(server);
    try {
      await runEditorPython('RESULT = 1', {
        port,
        timeoutMs: 200,
        screenshotTimeoutMs: 100,
        screenshotTransport: async () => ({ ok: false, error: 'no display' }),
        dialogCheck: stubCheck([cmd]),
      });
      assert.fail('expected timeout');
    } catch (err) {
      assert.match(err.message, /Open editor dialog\(s\) are blocking the game thread: "Custom Material Detected"/);
      assert.deepEqual(err.dialogs, [cmd]);
    } finally {
      server.close();
    }
  });

  it('a normal reply never runs the dialog check', async () => {
    let checks = 0;
    const server = net.createServer((conn) => {
      conn.on('data', () => {
        conn.write(`${JSON.stringify({ ok: true, stdout: '', result: 7, error: null })}\n`);
        conn.end();
      });
    });
    const port = await listen(server);
    try {
      const out = await runEditorPython('RESULT = 7', { port, timeoutMs: 5000, dialogCheck: async () => { checks += 1; return {}; } });
      assert.equal(out.result, 7);
      assert.equal(checks, 0);
      assert.equal(out.dialogs, undefined);
    } finally {
      server.close();
    }
  });

  it('still settles when the dialog check returns null', async () => {
    const server = net.createServer();
    const port = await listen(server);
    try {
      await runEditorPython('RESULT = 1', {
        port,
        timeoutMs: 200,
        screenshotTimeoutMs: 50,
        screenshotTransport: async () => ({ ok: false, error: 'no display' }),
        dialogCheck: async () => null,
      });
      assert.fail('expected timeout');
    } catch (err) {
      assert.match(err.message, /Dialog check did not run/);
      assert.deepEqual(err.dialogs, []);
    } finally {
      server.close();
    }
  });
});

describe('server wiring', () => {
  it('instructions, compile_project and push_verse_changes carry the dialog check', async () => {
    const { readFileSync } = await import('fs');
    const serverJs = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
    assert.match(serverJs, /EDITOR DIALOGS:/);
    assert.match(serverJs, /get_skill\('uefn-editor-dialogs'\)/);
    assert.match(serverJs, /'get_editor_dialogs'/);
    assert.match(serverJs, /'dismiss_editor_dialog'/);
    // abort path + compile catch + push catch
    assert.ok((serverJs.match(/dialogsForFailure\(/g) || []).length >= 4, 'dialogsForFailure must be wired into abort, compile and push');
  });

  it('the client skill is a short hosted pointer and parents link the tools', async () => {
    const { readFileSync } = await import('fs');
    const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    const skill = read('skills/uefn-editor-dialogs/SKILL.md');
    assert.ok(skill.split('\n').length < 30);
    assert.match(skill, /get_skill\('uefn-editor-dialogs'\)/);
    assert.match(skill, /list_skills/);
    assert.match(skill, /call_hosted_mcp/);
    assert.match(skill, /Do not invent parallel flows/);
    assert.match(skill, /get_editor_dialogs/);
    assert.match(skill, /dismiss_editor_dialog/);
    assert.match(skill, /cu_screenshot/);
    assert.match(skill, /cu_click/);
    assert.match(skill, /get_verse_errors/);
    assert.match(skill, /Never answer/);
    assert.match(skill, /Verse Build Errors/);
    assert.match(skill, /Verse Validation Errors/);
    assert.match(skill, /Don't show this again/);
    assert.match(skill, /UEFN_TIMEOUT_DIALOG_CHECK=0/);
    assert.match(skill, /UEFN_EDITOR_PANEL_TITLES/);
    assert.doesNotMatch(skill, /BizaNator|Biloxi|VerseIsland|CityOfBrains|20\d\d-\d\d-\d\d|GameDev/i);
    assert.equal(read('plugins/uefnmcp/skills/uefn-editor-dialogs/SKILL.md'), skill);
    for (const rel of ['skills/uefn-mcp-connectivity/SKILL.md', 'skills/uefn-tool-contracts/SKILL.md']) {
      const parent = read(rel);
      assert.match(parent, /get_editor_dialogs/);
      assert.match(parent, /get_skill\('uefn-editor-dialogs'\)/);
      assert.ok(parent.split('\n').length < 30, rel);
      assert.equal(read(`plugins/uefnmcp/${rel}`), parent);
    }
    const ps1 = read('skills/uefn-editor-dialogs/scripts/editor_dialogs.ps1');
    assert.match(ps1, /CloseIfSafe/);
    assert.match(ps1, /"Custom Material Detected"/);
    const closeFn = ps1.slice(ps1.indexOf('public static string CloseIfSafe'));
    assert.ok(closeFn.indexOf('string.Equals') > 0);
    assert.ok(closeFn.indexOf('PostMessage') > closeFn.indexOf('string.Equals'));
    assert.equal((closeFn.match(/PostMessage\(/g) || []).length, 1);
    const closable = DIALOG_CATALOGUE.filter((d) => d.close === true);
    assert.deepEqual(closable.map((d) => d.id), ['custom-material-detected']);
    assert.equal(closable[0].match.test('Unreal Editor for Fortnite'), false);
    assert.equal(closable[0].match.test('Example - Unreal Editor for Fortnite'), false);
    assert.equal(closable[0].match.test('Verse Build Errors'), false);
    assert.equal(closable[0].match.test('Verse Validation Errors'), false);
    assert.equal(closable[0].match.test('Save Content'), false);
  });
});

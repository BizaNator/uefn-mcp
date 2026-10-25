import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// Log dirs are read when config.js loads, so point them at a fixture first and
// import log-parser dynamically below.
const LOGS = mkdtempSync(join(tmpdir(), 'vfb-logs-'));
process.env.UEFN_LOG_DIR = LOGS;
process.env.FORTNITE_LOG_DIR = LOGS;

const {
  checkVerseFileBudget, countVerseFiles, isCountedVerseFile, findTooManyStagedFiles, budgetStatus,
  pickStagedModule, DEFAULT_VERSE_FILE_BUDGET, TOO_MANY_STAGED_FILES,
} = await import('../src/verse-file-budget.js');
const { getSessionDiagnostics } = await import('../src/log-parser.js');
const { TOOLSETS } = await import('../src/toolsets.js');

const GUID = '7392c311-4fa5-adf9-34fa-4eb23563562b';
const REAL_LINE = `[2026.10.24-22.49.54:784][481]LogValkyrie: Error: FlowStep_ResolveSessionCandidates(): Candidate module [${GUID}] failed validation with error: [candidate_handler_too_many_staged_files][]`;

function touch(path, body = 'x := 1\n') {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, body);
}

function files(dir, n, prefix = 'f') {
  for (let i = 0; i < n; i++) touch(join(dir, `${prefix}${i}.verse`));
}

let island;
let local;
const env = () => ({ LOCALAPPDATA: local, UEFN_PROJECT_PATH: island });

before(() => {
  island = join(mkdtempSync(join(tmpdir(), 'vfb-island-')), 'SampleIsland');
  local = mkdtempSync(join(tmpdir(), 'vfb-local-'));
  touch(join(island, 'SampleIsland.uefnproject'), '{}');
  // Counted: 3 in island Content, 12 + 5 in the plugin Content.
  files(join(island, 'Content', 'Verse'), 3, 'root');
  const plug = join(island, 'Plugins', 'SampleIsland', 'Content');
  files(join(plug, 'Verse', 'Big'), 12);
  files(join(plug, 'Verse', 'Small'), 5);
  // Not counted.
  touch(join(plug, 'Verse', 'Assets.digest.verse'));
  touch(join(plug, 'Verse', 'Small', 'old_thing.verse.old'));
  touch(join(plug, 'Verse', 'Small', 'scratch.v'));
  touch(join(plug, 'Saved', 'x.verse'));
  touch(join(plug, 'Intermediate', 'y.verse'));
  touch(join(plug, '__ExternalActors__', 'z.verse'));
  // Island Docs/ is outside Content: never staged, never counted.
  files(join(island, 'Docs'), 40, 'doc');

  const staged = join(local, 'UnrealEditorFortnite', 'Intermediate', 'ValkyrieUploadTemp', GUID);
  touch(join(staged, `${GUID}.uplugin`), JSON.stringify({ FriendlyName: 'SampleIsland', VersePath: '/someone@fortnite.com/SampleIsland' }));
  files(join(staged, 'Content', 'Verse', 'Big'), 30);
  touch(join(staged, 'Content', 'Verse', 'Assets.digest.verse'));
  const other = join(local, 'UnrealEditorFortnite', 'Intermediate', 'ValkyrieUploadTemp', '00000000-0000-0000-0000-000000000000');
  touch(join(other, '00000000-0000-0000-0000-000000000000.uplugin'), '﻿' + JSON.stringify({ FriendlyName: 'OtherIsland' }));
  files(join(other, 'Content'), 2);
});

describe('verse file budget counting', () => {
  it('counts *.verse only', () => {
    assert.equal(isCountedVerseFile('a.verse'), true);
    assert.equal(isCountedVerseFile('A.VERSE'), true);
    assert.equal(isCountedVerseFile('Fortnite.digest.verse'), false);
    assert.equal(isCountedVerseFile('a.verse.old'), false);
    assert.equal(isCountedVerseFile('a.v'), false);
  });

  it('skips digests, .v, .verse.old, Saved, Intermediate and OFPA folders', async () => {
    const c = await countVerseFiles(join(island, 'Plugins', 'SampleIsland', 'Content'));
    assert.equal(c.count, 17);
    assert.equal(c.folders.get('Verse/Big'), 12);
    assert.equal(c.folders.get('Verse/Small'), 5);
  });

  it('status thresholds', () => {
    assert.equal(budgetStatus(10, 950), 'ok');
    assert.equal(budgetStatus(903, 950), 'warn');
    assert.equal(budgetStatus(950, 950), 'warn');
    assert.equal(budgetStatus(951, 950), 'over');
  });
});

describe('check_verse_file_budget', () => {
  it('project Content + plugin Content, staged copy matched by FriendlyName, largest folders', async () => {
    const r = await checkVerseFileBudget({ env: env() });
    assert.equal(r.ok, true);
    assert.equal(r.budget, DEFAULT_VERSE_FILE_BUDGET);
    assert.equal(r.project.count, 20);
    assert.equal(r.project.roots.length, 2);
    assert.equal(r.staged.module, GUID);
    assert.equal(r.staged.count, 30);
    // The higher of source and staged copy decides.
    assert.equal(r.count, 30);
    assert.match(r.status_basis, /staged/);
    assert.equal(r.status, 'ok');
    assert.equal(r.headroom, DEFAULT_VERSE_FILE_BUDGET - 30);
    assert.deepEqual(r.top_folders[0], { folder: 'Verse/Big', files: 30 });
    assert.ok(r.project.top_folders.length <= 10);
    assert.deepEqual(r.project.top_folders[0], { folder: 'Plugins/SampleIsland/Content/Verse/Big', files: 12 });
    assert.ok(!r.project.top_folders.some((f) => f.folder.startsWith('Docs')));
    assert.equal(r.observed_cap.cap_range, '969-987');
    assert.equal(r.observed_cap.report_ref, 'A2RV2O');
    assert.equal(r.observed_cap.epic_bug, undefined);
    assert.equal(r.observed_cap.source, 'community-measured; Epic forum report, no Epic ticket; Epic docs silent');
  });

  it('warn and over against a configurable budget', async () => {
    const warn = await checkVerseFileBudget({ env: env(), budget: 31 });
    assert.equal(warn.status, 'warn');
    assert.match(warn.advice, /Within 1/);
    const over = await checkVerseFileBudget({ env: env(), budget: 25 });
    assert.equal(over.status, 'over');
    assert.match(over.advice, new RegExp(TOO_MANY_STAGED_FILES));
    const srcOnly = await checkVerseFileBudget({ env: env(), budget: 25, includeStaged: false });
    assert.equal(srcOnly.count, 20);
    assert.equal(srcOnly.status, 'ok');
    assert.equal(srcOnly.staged, undefined);
  });

  it('explicit module id; unknown module lists what is staged', async () => {
    const r = await checkVerseFileBudget({ env: env(), module: '00000000-0000-0000-0000-000000000000' });
    assert.equal(r.staged.friendly_name, 'OtherIsland');
    const miss = await checkVerseFileBudget({ env: env(), module: 'nope' });
    assert.equal(miss.staged.found, false);
    assert.equal(miss.staged.modules.length, 2);
    assert.equal(miss.count, 20);
  });

  it('no project and nothing staged is an error, not a zero', async () => {
    const r = await checkVerseFileBudget({ env: { LOCALAPPDATA: join(local, 'missing') } });
    assert.equal(r.ok, false);
    assert.match(r.error, /UEFN_PROJECT_PATH/);
  });

  it('pickStagedModule never guesses without a name', () => {
    assert.equal(pickStagedModule([{ module: 'a', friendlyName: 'X' }], {}), null);
  });

  it('is a session toolset tool', () => {
    assert.ok(TOOLSETS.find((t) => t.id === 'session').tools.includes('check_verse_file_budget'));
  });
});

describe('Launch Session too_many_staged_files diagnostics', () => {
  it('parses the real FlowStep_ResolveSessionCandidates line', () => {
    const hits = findTooManyStagedFiles(['noise', REAL_LINE]);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].module, GUID);
    assert.equal(hits[0].at, '2026.10.24-22.49.54');
  });

  it('get_session_diagnostics names the cause and attaches the current count', async () => {
    const log = join(LOGS, 'UnrealEditorFortnite.log');
    writeFileSync(log, [
      '[2026.10.24-22.49.50:000][480]LogValkyrie: FlowStep_ResolveSessionCandidates()',
      REAL_LINE,
      '[2026.10.24-22.49.55:000][482]LogValkyrie: Display: something else',
    ].join('\n'));
    const now = new Date();
    utimesSync(log, now, now);
    const seen = [];
    const verseFileBudget = (opts) => { seen.push(opts); return checkVerseFileBudget({ ...opts, env: env() }); };
    const d = await getSessionDiagnostics({ verseFileBudget });
    assert.equal(d.summary.launchFailure, TOO_MANY_STAGED_FILES);
    assert.equal(d.launchFailure.error, TOO_MANY_STAGED_FILES);
    assert.equal(d.launchFailure.module, GUID);
    assert.match(d.launchFailure.explanation, /\.verse file-count cap/);
    assert.match(d.launchFailure.explanation, /measured cap between 969 and 987 \(community-measured; no Epic ticket or doc\)/);
    assert.doesNotMatch(d.launchFailure.explanation, /Epic bug/);
    assert.doesNotMatch(d.launchFailure.explanation, /A2RV2O/);
    assert.equal(d.launchFailure.verseFileBudget.count, 30);
    assert.equal(d.launchFailure.verseFileBudget.staged.module, GUID);
    assert.deepEqual(seen[0], { module: GUID });
    // Also listed as a validation line instead of being missed.
    assert.ok(d.sources.editor.validation.some((l) => l.includes('candidate_handler_too_many_staged_files')));
  });

  it('no launchFailure when the log is clean', async () => {
    writeFileSync(join(LOGS, 'UnrealEditorFortnite.log'), '[2026.10.24-22.49.50:000][480]LogValkyrie: FlowStep_ResolveSessionCandidates()\n');
    const d = await getSessionDiagnostics({ verseFileBudget: () => { throw new Error('must not be called'); } });
    assert.equal(d.launchFailure, undefined);
    assert.equal(d.summary.launchFailure, undefined);
  });
});

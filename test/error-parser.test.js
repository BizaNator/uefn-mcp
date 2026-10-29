import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, readFileSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const LOGS = mkdtempSync(join(tmpdir(), 'errparse-logs-'));
process.env.UEFN_LOG_DIR = LOGS;
process.env.FORTNITE_LOG_DIR = LOGS;
delete process.env.UEFN_PROJECT_PATH;

const { matchKnownLogIssues, findLoreBackup, IN_ISLAND_TRANSACTION_HINT } = await import('../src/error-parser.js');
const { getSessionDiagnostics } = await import('../src/log-parser.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKSTORE = 'loading fragment payload: Failed to load payload from local storage.: Failed reading from packstore file, read 0 of 6971 bytes';
const GFS = 'errors.com.epicgames.content-service.gamefeatureset_unavailable InnerErrorMessage: Gamefeatureset-related activities are unavailable for delmargfs. Raw: ContentBeaconV2.FailedToGenerateContentPackage.Host';

function touchLog(name, body) {
  const path = join(LOGS, name);
  writeFileSync(path, body);
  const now = new Date();
  utimesSync(path, now, now);
  return path;
}

describe('matchKnownLogIssues disk health', () => {
  it('maps 0xC000009C, 0xc0000006, and packstore reads to uefn-p4', () => {
    const lines = [
      'Unhandled Exception: 0xC000009C',
      'Unhandled Exception: 0xc0000006',
      PACKSTORE,
    ];
    for (const line of lines) {
      const [hit] = matchKnownLogIssues(line);
      assert.equal(hit.id, 'revision_control_disk_health');
      assert.equal(hit.skill, 'uefn-p4');
      assert.equal(hit.autoDelete, false);
      assert.match(hit.summary, /STATUS_DEVICE_DATA_ERROR/);
      assert.match(hit.summary, /get_skill\('uefn-p4'\)/);
      assert.ok(hit.guidance.some((step) => /chkdsk \/r/.test(step)));
      assert.match(hit.loreBackup, /human-gated/);
      assert.match(hit.forum, /2845194/);
      assert.doesNotMatch(hit.guidance.join('\n'), /Remove-Item|rm -rf/);
    }
    assert.deepEqual(matchKnownLogIssues('Unhandled Exception: 0xC000009C')[0].signals, ['0xC000009C']);
    assert.deepEqual(matchKnownLogIssues('Unhandled Exception: 0xc0000006')[0].signals, ['0xc0000006']);
    assert.deepEqual(matchKnownLogIssues('Unhandled Exception: 0xc0000006')[0].statuses, ['STATUS_IN_PAGE_ERROR']);
    assert.deepEqual(matchKnownLogIssues(PACKSTORE)[0].signals, ['packstore_read']);
  });

  it('does not treat a longer status or a Verse error as disk health', () => {
    assert.deepEqual(matchKnownLogIssues('status 0xC000009C0 extra'), []);
    assert.deepEqual(matchKnownLogIssues('status 0xC00000060 extra'), []);
    assert.deepEqual(matchKnownLogIssues('VerseBuild: Error: Script error 3506: Unknown member'), []);
    assert.deepEqual(matchKnownLogIssues(''), []);
  });
});

describe('matchKnownLogIssues gamefeatureset_unavailable', () => {
  it('explains retired delmargfs and offers no remediation', () => {
    const [hit] = matchKnownLogIssues(GFS);
    assert.equal(hit.id, 'gamefeatureset_unavailable');
    assert.equal(hit.skill, 'uefn-performance-audit');
    assert.match(hit.summary, /get_skill\('uefn-performance-audit'\)/);
    assert.doesNotMatch(hit.summary, /uefn-verse-pitfalls/);
    assert.equal(hit.remediation, null);
    assert.equal(hit.retired, true);
    assert.equal(hit.gameFeatureSet, 'delmargfs');
    assert.match(hit.summary, /retired Rocket Racing GameFeatureSet/);
    assert.match(hit.summary, /No client remediation/);
    assert.match(hit.forum, /2845811/);
    assert.ok(hit.signals.includes('FailedToGenerateContentPackage'));
    assert.ok(hit.signals.includes('gamefeatureset_unavailable'));
    assert.ok(hit.signals.includes('activities_unavailable'));
    assert.doesNotMatch(hit.summary, /chkdsk|migrate|reset the project|reinstall/i);
  });

  it('does not treat a bare content-package failure as a retired GameFeatureSet', () => {
    assert.deepEqual(matchKnownLogIssues('Raw: ContentBeaconV2.FailedToGenerateContentPackage.Host'), []);
  });

  it('still names the class when the set id is absent', () => {
    const [hit] = matchKnownLogIssues('gamefeatureset_unavailable: Gamefeatureset-related activities are unavailable for another set.');
    assert.equal(hit.id, 'gamefeatureset_unavailable');
    assert.equal(hit.skill, 'uefn-performance-audit');
    assert.equal(hit.retired, undefined);
    assert.match(hit.summary, /No client remediation/);
    assert.doesNotMatch(hit.summary, /Rocket Racing/);
  });
});

const RELEASE = "You can't create a new release with this version because it has in-island transaction errors";
const RELEASE_CURLY = 'You can\u2019t create a new release with this version because it has in-island transaction errors';

describe('matchKnownLogIssues in-island transactions', () => {
  it('maps both release wordings and a module processing timeout to the update skill', () => {
    const lines = [
      RELEASE,
      `Creator Portal: ${RELEASE}. Try again after the check finishes.`,
      RELEASE_CURLY,
      'Module Verse.Economy has exceeded the expected processing time. Please report this issue',
      'module abc-123 has exceeded the expected processing time.  Please report this issue.',
    ];
    for (const line of lines) {
      const [hit] = matchKnownLogIssues(line);
      assert.equal(hit.id, 'in_island_transactions');
      assert.equal(hit.skill, 'uefn-epic-update-troubleshooting');
      assert.equal(hit.hint, IN_ISLAND_TRANSACTION_HINT);
      assert.match(hit.summary, /get_skill\('uefn-epic-update-troubleshooting'\)/);
      assert.match(hit.summary, /upload a new private version and rerun the memory check/);
      assert.match(hit.summary, /versions uploaded during the outage are not reprocessed/);
      assert.match(hit.summary, /Do not delete transactions or change Verse/);
      assert.doesNotMatch(hit.summary, /Playtests|create a team/i);
    }
    assert.deepEqual(matchKnownLogIssues(RELEASE)[0].signals, ['in_island_transaction_errors']);
    assert.equal(matchKnownLogIssues(RELEASE)[0].moduleIds, undefined);
    const economy = matchKnownLogIssues('Module Verse.Economy has exceeded the expected processing time. Please report this issue')[0];
    assert.deepEqual(economy.signals, ['module_processing_time']);
    assert.deepEqual(economy.moduleIds, ['Verse.Economy']);
    assert.deepEqual(
      matchKnownLogIssues('module abc-123 has exceeded the expected processing time.  Please report this issue.')[0].moduleIds,
      ['abc-123'],
    );
  });

  it('keeps a release line and a module line as one issue when both are present', () => {
    const line = `${RELEASE} Module Verse.Shop has exceeded the expected processing time. Please report this issue`;
    const [hit] = matchKnownLogIssues(line);
    assert.deepEqual(hit.signals, ['in_island_transaction_errors', 'module_processing_time']);
    assert.deepEqual(hit.moduleIds, ['Verse.Shop']);
  });

  it('does not treat a partial phrase or a Verse error as this check', () => {
    assert.deepEqual(matchKnownLogIssues('in-island transaction errors'), []);
    assert.deepEqual(matchKnownLogIssues("You can't create a new release with this version"), []);
    assert.deepEqual(matchKnownLogIssues('Module Verse.Economy has exceeded the expected processing time'), []);
    assert.deepEqual(matchKnownLogIssues('Module has exceeded the expected processing time. Please report this issue'), []);
    assert.deepEqual(matchKnownLogIssues('VerseBuild: Error: Script error 3506: Unknown member'), []);
    const src = readFileSync(join(ROOT, 'src', 'error-parser.js'), 'utf8');
    assert.doesNotMatch(src, /Playtests|create a team/i);
    assert.doesNotMatch(src, /\b(EROS|HYDRA|BRAINZ)\b/);
    const tool = readFileSync(join(ROOT, 'src', 'server.js'), 'utf8');
    assert.match(tool, /Module <id> has exceeded the expected processing time/);
    assert.match(tool, /FORT-1181959/);
    assert.match(tool, /do not delete transactions or change Verse/);
  });
});

describe('findLoreBackup', () => {
  it('warns on a project .lore.backup and never deletes', () => {
    const island = mkdtempSync(join(tmpdir(), 'lore-island-'));
    mkdirSync(join(island, 'Content', 'Maps'), { recursive: true });
    mkdirSync(join(island, 'Saved', 'Logs'), { recursive: true });
    mkdirSync(join(island, '.lore.backup'));
    mkdirSync(join(island, 'Content', 'Maps', '.lore.backup'));
    mkdirSync(join(island, 'Saved', '.lore.backup'));
    writeFileSync(join(island, '.lore.backup', 'keep.txt'), 'keep');

    const found = findLoreBackup(island);
    assert.equal(found.ok, true);
    assert.equal(found.present, true);
    assert.equal(found.autoDelete, false);
    assert.equal(found.action, 'human-gated');
    assert.match(found.warning, /does not delete it/);
    assert.match(found.warning, /get_skill\('uefn-p4'\)/);
    assert.ok(found.paths.some((p) => p.endsWith(`${join('.lore.backup')}`) || p.endsWith('/.lore.backup') || p.endsWith('\\.lore.backup')));
    assert.ok(found.paths.some((p) => p.includes(`${join('Content', 'Maps', '.lore.backup')}`)));
    assert.equal(found.paths.some((p) => p.includes(`${join('Saved', '.lore.backup')}`)), false);
    assert.equal(readFileSync(join(island, '.lore.backup', 'keep.txt'), 'utf8'), 'keep');
  });

  it('skips a symlink and a missing project', () => {
    const island = mkdtempSync(join(tmpdir(), 'lore-link-'));
    const outside = mkdtempSync(join(tmpdir(), 'lore-outside-'));
    mkdirSync(join(outside, '.lore.backup'));
    symlinkSync(outside, join(island, 'linked'), 'dir');
    const found = findLoreBackup(island);
    assert.equal(found.present, false);
    assert.equal(found.autoDelete, false);
    assert.equal(findLoreBackup('').ok, false);
    assert.equal(findLoreBackup('').autoDelete, false);
  });

  it('the module has no delete API', () => {
    const src = readFileSync(join(ROOT, 'src', 'error-parser.js'), 'utf8');
    assert.doesNotMatch(src, /unlink|rmSync|rmdir|fs\.rm|child_process|Remove-Item/);
  });
});

describe('getSessionDiagnostics knownIssues', () => {
  it('merges disk signals, checks .lore.backup, and does not scan on a clean log', async () => {
    touchLog('UnrealEditorFortnite.log', 'LogVerse: Display: hello\n');
    const island = mkdtempSync(join(tmpdir(), 'diag-island-'));
    mkdirSync(join(island, '.lore.backup'));
    let scans = 0;
    const clean = await getSessionDiagnostics({
      projectPath: island,
      findLoreBackup: () => { scans += 1; throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.equal(clean.knownIssues, undefined);
    assert.equal(scans, 0);

    touchLog('UnrealRevisionControl.log', `noise\n${PACKSTORE}\nUnhandled Exception: 0xc0000006\n`);
    touchLog('UnrealEditorFortnite.log', `Unhandled Exception: 0xC000009C\n${GFS}\n`);
    const d = await getSessionDiagnostics({
      projectPath: island,
      findLoreBackup: (root) => {
        scans += 1;
        assert.equal(root, island);
        return { ok: true, present: true, paths: [join(root, '.lore.backup')], autoDelete: true, action: 'human-gated' };
      },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.equal(scans, 1);
    assert.deepEqual(d.summary.knownIssues.sort(), ['gamefeatureset_unavailable', 'revision_control_disk_health'].sort());
    const disk = d.knownIssues.find((issue) => issue.id === 'revision_control_disk_health');
    assert.equal(disk.autoDelete, false);
    assert.equal(disk.loreBackup.autoDelete, false);
    assert.equal(disk.loreBackup.present, true);
    assert.ok(disk.signals.includes('0xC000009C'));
    assert.ok(disk.signals.includes('0xc0000006'));
    assert.ok(disk.signals.includes('packstore_read'));
    const gfs = d.knownIssues.find((issue) => issue.id === 'gamefeatureset_unavailable');
    assert.equal(gfs.remediation, null);
    assert.equal(gfs.skill, 'uefn-performance-audit');
    assert.match(gfs.summary, /get_skill\('uefn-performance-audit'\)/);
    assert.equal(gfs.gameFeatureSet, 'delmargfs');
    assert.equal(d.sources.editor.knownHits, undefined);
  });

  it('merges in-island transaction strings onto uefn-epic-update-troubleshooting', async () => {
    touchLog('UnrealEditorFortnite.log', `noise\nCreator Portal: ${RELEASE}.\n`);
    touchLog('UnrealRevisionControl.log', [
      'Module abc-123 has exceeded the expected processing time. Please report this issue',
      'Module Verse.Economy has exceeded the expected processing time. Please report this issue',
    ].join('\n'));
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.deepEqual(d.summary.knownIssues, ['in_island_transactions']);
    const hit = d.knownIssues[0];
    assert.equal(hit.skill, 'uefn-epic-update-troubleshooting');
    assert.equal(hit.hint, IN_ISLAND_TRANSACTION_HINT);
    assert.match(hit.summary, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.deepEqual(hit.signals, ['in_island_transaction_errors', 'module_processing_time']);
    assert.deepEqual(hit.moduleIds, ['abc-123', 'Verse.Economy']);
    assert.equal(hit.autoDelete, undefined);
    assert.doesNotMatch(JSON.stringify(hit), /Playtests|create a team/i);
  });
});

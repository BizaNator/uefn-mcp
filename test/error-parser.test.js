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

const {
  matchKnownLogIssues,
  findLoreBackup,
  IN_ISLAND_TRANSACTION_HINT,
  LINUX_SERVER_VM_COOK_HINT,
  SERVER_SIDE_COOK_FAILURE_HINT,
  VERSE_VALIDATION_BUILD_INFO_RESOLVE_HINT,
  COOKPLUGIN_HEARTBEAT_TIMEOUT_HINT,
  PRODUCT_DISCOVERY_PENDING_HINT,
  VERSE_AWAITABLE_LISTENABLE_HINT,
  LORE_TEAM_PROJECT_LAUNCH_HINT,
  LORE_TEAM_PROJECT_LAUNCH_ID,
} = await import('../src/error-parser.js');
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

const MODULE_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const ARTIFACT_ID = '11111111-2222-3333-4444-555555555555';
const COOK_JOB_ID = '66666666-7777-8888-9999-aaaaaaaaaaaa';
const COOK_JOB_ID_2 = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
const MODULE_ID_2 = 'cccccccc-dddd-eeee-ffff-000000000000';

function cookLine({
  code = 'errors.com.epicgames.content-service.cook_failure',
  artifact = 'linux-server-vm',
  moduleId = MODULE_ID,
  cookJobId = COOK_JOB_ID,
  extra = '',
} = {}) {
  const job = cookJobId ? ` (cookJobId ${cookJobId})` : '';
  const mod = moduleId ? `failed to cook module ${moduleId} ` : '';
  return `${extra}${code} ${mod}(artifact ${ARTIFACT_ID}:${artifact})${job}`.trim();
}

describe('matchKnownLogIssues linux-server-vm cook failure', () => {
  it('maps each cook marker with linux-server-vm and captures cookJobId and module id', () => {
    const lines = [
      cookLine(),
      cookLine({ code: 'errors.com.epicgames.cookplugin.cookfailure' }),
      `ContentBeaconV2.FailedToBuildManifestServer.Host linux-server-vm failed to cook module ${MODULE_ID} (cookJobId ${COOK_JOB_ID})`,
      `LogMatchmaking: Error: Matchmaking Error 1.7 ${cookLine({
        code: 'errors.com.epicgames.content-service.cook_failure errors.com.epicgames.cookplugin.cookfailure ContentBeaconV2.FailedToBuildManifestServer',
      })}`,
      `CookJobId:${COOK_JOB_ID};${COOK_JOB_ID_2} errors.com.epicgames.cookplugin.cookfailure artifact ${ARTIFACT_ID}:linux-server-vm moduleId=${MODULE_ID}`,
    ];
    for (const line of lines) {
      const hits = matchKnownLogIssues(line);
      const [hit] = hits;
      assert.equal(hit.id, 'linux_server_vm_cook_failure');
      assert.equal(hits.some((item) => item.id === 'server_side_cook_failure'), false);
      assert.equal(hit.skill, 'uefn-epic-update-troubleshooting');
      assert.equal(hit.hint, LINUX_SERVER_VM_COOK_HINT);
      assert.match(hit.summary, /get_skill\('uefn-epic-update-troubleshooting'\)/);
      assert.match(hit.summary, /No project edit is known to fix this/);
      assert.match(hit.summary, /launch sessions may still cook/);
      assert.ok(hit.cookJobIds.includes(COOK_JOB_ID));
      assert.ok(hit.moduleIds.includes(MODULE_ID));
    }
    assert.deepEqual(matchKnownLogIssues(cookLine())[0].signals, ['content_service_cook_failure']);
    assert.deepEqual(
      matchKnownLogIssues(cookLine({ code: 'errors.com.epicgames.cookplugin.cookfailure' }))[0].signals,
      ['cookplugin_cookfailure'],
    );
    assert.deepEqual(
      matchKnownLogIssues(`ContentBeaconV2.FailedToBuildManifestServer linux-server-vm`)[0].signals,
      ['FailedToBuildManifestServer'],
    );
    const all = matchKnownLogIssues(lines[3])[0];
    assert.deepEqual(all.signals, [
      'content_service_cook_failure',
      'cookplugin_cookfailure',
      'FailedToBuildManifestServer',
    ]);
    assert.deepEqual(matchKnownLogIssues(lines[4])[0].cookJobIds, [COOK_JOB_ID, COOK_JOB_ID_2]);
    const bare = matchKnownLogIssues('errors.com.epicgames.content-service.cook_failure linux-server-vm')[0];
    assert.equal(bare.cookJobIds, undefined);
    assert.equal(bare.moduleIds, undefined);
  });

  it('does not match Matchmaking Error 1.7 alone or a cook that is not linux-server-vm', () => {
    assert.deepEqual(matchKnownLogIssues('Matchmaking Error 1.7'), []);
    assert.deepEqual(matchKnownLogIssues('LogMatchmaking: Error: Matchmaking Error 1.7'), []);
    assert.deepEqual(matchKnownLogIssues(cookLine({ artifact: 'linux-server' })), []);
    assert.deepEqual(matchKnownLogIssues(cookLine({ artifact: 'pc' })), []);
    assert.deepEqual(matchKnownLogIssues('errors.com.epicgames.content-service.cook_failure'), []);
    assert.equal(
      matchKnownLogIssues('errors.com.epicgames.cookplugin.versebuildscripterror')
        .some((hit) => hit.id === 'server_side_cook_failure'),
      false,
    );
    assert.deepEqual(matchKnownLogIssues('ContentBeaconV2.FailedToBuildManifestServer.Host'), []);
    assert.deepEqual(matchKnownLogIssues('FailedToBuildManifestServer linux-server-vm'), []);
    assert.deepEqual(matchKnownLogIssues('linux-server-vm'), []);
    assert.deepEqual(matchKnownLogIssues('VerseBuild: Error: Script error 3506: Unknown member'), []);
    const src = readFileSync(join(ROOT, 'src', 'error-parser.js'), 'utf8');
    assert.doesNotMatch(src, /\b(EROS|HYDRA|BRAINZ)\b/);
    const tool = readFileSync(join(ROOT, 'src', 'server.js'), 'utf8');
    assert.match(tool, /linux-server-vm/);
    assert.match(tool, /Matchmaking Error 1\.7 alone does not match/);
    assert.match(tool, /publishing_with_product_discovery_pending/);
  });
});

describe('matchKnownLogIssues publish / project-size cookplugin.cookfailure', () => {
  const JOB = '66666666-7777-8888-9999-aaaaaaaaaaaa';
  const JOB_2 = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
  const MODULE = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const PROJECT_SIZE = `[2026.11.16-15.02.03:123][ 12]LogValkyrie: Warning: Project Size failed: errors.com.epicgames.cookplugin.cookfailure (cookJobId ${JOB})`;
  const PUBLISH = `Upload failed: errors.com.epicgames.cookplugin.cookfailure cookJobId=${JOB};${JOB_2}`;
  const JOB_PATH = `errors.com.epicgames.cookplugin.cookfailure /api/content/v4/artifact/11111111-2222-3333-4444-555555555555/job/${JOB}/cooked-files`;

  it('labels a cookplugin failure as a server-side cook and extracts job ids', () => {
    for (const line of [PROJECT_SIZE, PUBLISH, JOB_PATH, 'errors.com.epicgames.cookplugin.cookfailure']) {
      const [hit] = matchKnownLogIssues(line);
      assert.equal(hit.id, 'server_side_cook_failure');
      assert.equal(hit.skill, 'uefn-performance-audit');
      assert.equal(hit.serverSide, true);
      assert.equal(hit.remediation, null);
      assert.equal(hit.hint, SERVER_SIDE_COOK_FAILURE_HINT);
      assert.match(hit.summary, /Not a local fix/);
      assert.match(hit.summary, /File an Epic bug/);
      assert.match(hit.summary, /get_skill\('uefn-performance-audit'\)/);
      assert.deepEqual(hit.signals, ['cookplugin_cookfailure']);
    }
    assert.deepEqual(matchKnownLogIssues(PROJECT_SIZE)[0].cookJobIds, [JOB]);
    assert.deepEqual(matchKnownLogIssues(PUBLISH)[0].cookJobIds, [JOB, JOB_2]);
    assert.deepEqual(matchKnownLogIssues(JOB_PATH)[0].cookJobIds, [JOB]);
    assert.equal(matchKnownLogIssues('errors.com.epicgames.cookplugin.cookfailure')[0].cookJobIds, undefined);
    const withModule = matchKnownLogIssues(
      `errors.com.epicgames.cookplugin.cookfailure failed to cook module ${MODULE} (cookJobId ${JOB})`,
    )[0];
    assert.deepEqual(withModule.cookJobIds, [JOB]);
    assert.equal(withModule.moduleIds, undefined);
  });

  it('does not treat a Verse script error code or a linux-server cook as this issue', () => {
    assert.deepEqual(matchKnownLogIssues('errors.com.epicgames.cookplugin.versebuildscripterror'), []);
    assert.deepEqual(matchKnownLogIssues('Project Size failed'), []);
    assert.equal(
      matchKnownLogIssues(`errors.com.epicgames.cookplugin.cookfailure linux-server-vm cookJobId ${JOB}`)
        .some((hit) => hit.id === 'server_side_cook_failure'),
      false,
    );
  });

  it('merges publish cook job ids through session diagnostics', async () => {
    touchLog('UnrealEditorFortnite.log', [PROJECT_SIZE, PUBLISH].join('\n'));
    touchLog('UnrealRevisionControl.log', 'ok\n');
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.deepEqual(d.summary.knownIssues, ['server_side_cook_failure']);
    const hit = d.knownIssues[0];
    assert.equal(hit.skill, 'uefn-performance-audit');
    assert.equal(hit.serverSide, true);
    assert.equal(hit.remediation, null);
    assert.equal(hit.hint, SERVER_SIDE_COOK_FAILURE_HINT);
    assert.deepEqual(hit.cookJobIds, [JOB, JOB_2]);
    assert.match(hit.summary, /Not a local fix/);
  });
});

describe('matchKnownLogIssues verse_validation_build_info_resolve_error', () => {
  const CODE = 'errors.com.epicgames.content-service.verse_validation_build_info_resolve_error';
  const PORTAL = `[DEP] Backend dependency returned unexpected error ${CODE}`;

  it('classifies Create Release as a transient backend error, not a Verse failure', () => {
    for (const line of [CODE, PORTAL, `Creator Portal Create Release: ${CODE}.`, CODE.toUpperCase()]) {
      const hits = matchKnownLogIssues(line);
      assert.equal(hits.length, 1, line);
      const hit = hits[0];
      assert.equal(hit.id, 'verse_validation_build_info_resolve_error');
      assert.equal(hit.skill, 'uefn-creator-publishing');
      assert.equal(hit.classification, 'transient_backend');
      assert.equal(hit.transient, true);
      assert.equal(hit.serverSide, true);
      assert.equal(hit.verseFailure, false);
      assert.equal(hit.remediation, 'retry_after_short_wait');
      assert.equal(hit.hint, VERSE_VALIDATION_BUILD_INFO_RESOLVE_HINT);
      assert.match(hit.summary, /Transient Epic content-service backend error/);
      assert.match(hit.summary, /Not a Verse compile or validation failure/);
      assert.match(hit.summary, /Retry Create Release after a short wait/);
      assert.match(hit.summary, /Do not edit Verse/);
      assert.match(hit.summary, /get_skill\('uefn-creator-publishing'\)/);
      assert.match(hit.forum, /2858603/);
      assert.doesNotMatch(hit.summary, /ask the user|tell the user|wait for the user/i);
      assert.doesNotMatch(`${hit.summary}\n${hit.line}`, /\b\d{4}-\d{4}-\d{4}\b/);
    }
  });

  it('does not treat a Verse compile line or a shorter content-service code as this error', () => {
    for (const line of [
      'VerseBuild: Error: Script error 3506: Unknown member',
      'Verse validation failed',
      'errors.com.epicgames.content-service.verse_validation',
      'errors.com.epicgames.content-service.verse_validation_build_info_resolve',
      `${CODE}_extra`,
      `${CODE}2`,
      'errors.com.epicgames.content-service.cook_failure',
      'errors.com.epicgames.cookplugin.versebuildscripterror',
      'errors.com.epicgames.content-service.module_not_found',
    ]) {
      assert.equal(
        matchKnownLogIssues(line).some((hit) => hit.id === 'verse_validation_build_info_resolve_error'),
        false,
        line,
      );
    }
  });

  it('keeps the transient classification through session diagnostics and off the Verse buckets', async () => {
    touchLog('UnrealEditorFortnite.log', `${PORTAL}\n`);
    touchLog('UnrealRevisionControl.log', 'ok\n');
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.equal(d.summary.verseErrorLines, 0);
    assert.equal(d.summary.validationLines, 0);
    assert.deepEqual(d.summary.knownIssues, ['verse_validation_build_info_resolve_error']);
    const hit = d.knownIssues[0];
    assert.equal(hit.skill, 'uefn-creator-publishing');
    assert.equal(hit.classification, 'transient_backend');
    assert.equal(hit.transient, true);
    assert.equal(hit.verseFailure, false);
    assert.equal(hit.serverSide, true);
    assert.equal(hit.remediation, 'retry_after_short_wait');
    assert.equal(hit.hint, VERSE_VALIDATION_BUILD_INFO_RESOLVE_HINT);
    assert.match(hit.summary, /get_skill\('uefn-creator-publishing'\)/);
    assert.doesNotMatch(hit.summary, /ask the user|tell the user|wait for the user/i);
    const tool = readFileSync(join(ROOT, 'src', 'server.js'), 'utf8');
    assert.match(tool, new RegExp(CODE.replace(/\./g, '\\.')));
    assert.match(tool, /transient Epic backend error/);
    assert.match(tool, /not a Verse compile or validation failure/);
    assert.match(tool, /retry after a short wait/i);
    assert.match(tool, /get_skill\(uefn-creator-publishing\)/);
    for (const rel of ['skills/uefn-creator-publishing/SKILL.md', 'plugins/uefnmcp/skills/uefn-creator-publishing/SKILL.md']) {
      const pointer = readFileSync(join(ROOT, rel), 'utf8');
      assert.match(pointer, new RegExp(CODE.replace(/\./g, '\\.')));
      assert.match(pointer, /transient Epic content-service backend error/);
      assert.match(pointer, /not a Verse compile or validation failure/);
      assert.match(pointer, /Retry Create Release after a short wait/);
      assert.match(pointer, /get_skill\('uefn-creator-publishing'\)/);
      assert.doesNotMatch(pointer, /ask the user|tell the user|wait for the user/i);
      assert.ok(pointer.split('\n').length < 30, rel);
    }
  });
});

describe('matchKnownLogIssues cookplugin.heartbeattimeout', () => {
  const CODE = 'errors.com.epicgames.cookplugin.heartbeattimeout';
  const PORTAL = `[DEP] Backend dependency returned unexpected error ${CODE}`;
  const VALIDATION = `Verse validation failed: ${CODE}`;

  it('classifies a private-version publish as an Epic cook/validation backend failure', () => {
    for (const line of [CODE, PORTAL, VALIDATION, `Upload failed ${CODE}.`, CODE.toUpperCase()]) {
      const hits = matchKnownLogIssues(line);
      const hit = hits.find((item) => item.id === 'cookplugin_heartbeattimeout');
      assert.ok(hit, line);
      assert.equal(hit.skill, 'uefn-creator-publishing');
      assert.equal(hit.also, 'uefn-epic-update-troubleshooting');
      assert.equal(hit.classification, 'epic_cook_validation_backend');
      assert.equal(hit.transient, undefined);
      assert.equal(hit.serverSide, true);
      assert.equal(hit.verseFailure, false);
      assert.equal(hit.remediation, 'retry_once_record_evidence');
      assert.equal(hit.ticket, 'FORT-1206359');
      assert.equal(hit.status, 'Unconfirmed');
      assert.equal(hit.hint, COOKPLUGIN_HEARTBEAT_TIMEOUT_HINT);
      assert.match(hit.summary, /Epic-side cook\/validation backend failure/);
      assert.match(hit.summary, /Not caused by Verse code/);
      assert.match(hit.summary, /Retry once and record the evidence/);
      assert.match(hit.summary, /Do not edit Verse/);
      assert.match(hit.summary, /escalated by Epic/);
      assert.match(hit.summary, /get_skill\('uefn-creator-publishing'\)/);
      assert.match(hit.summary, /get_skill\('uefn-epic-update-troubleshooting'\)/);
      assert.match(hit.forum, /2876033/);
      assert.equal(
        hits.some((item) => item.id === 'server_side_cook_failure' || item.id === 'verse_validation_build_info_resolve_error'),
        false,
        line,
      );
      assert.doesNotMatch(hit.summary, /ask the user|tell the user|wait for the user/i);
      assert.doesNotMatch(`${hit.summary}\n${hit.line}`, /\b\d{4}-\d{4}-\d{4}\b/);
    }
  });

  it('does not treat cookfailure, cook.timeout, or a longer token as this error', () => {
    for (const line of [
      'errors.com.epicgames.cookplugin.cookfailure',
      'errors.com.epicgames.cookplugin.versebuildscripterror',
      'cook.timeout',
      'heartbeattimeout',
      'errors.com.epicgames.cookplugin.heartbeat_timeout',
      'errors.com.epicgames.cookplugin.heartbeat-timeout',
      `${CODE}_extra`,
      `${CODE}2`,
      'errors.com.epicgames.content-service.verse_validation_build_info_resolve_error',
      'VerseBuild: Error: Script error 3506: Unknown member',
    ]) {
      assert.equal(
        matchKnownLogIssues(line).some((hit) => hit.id === 'cookplugin_heartbeattimeout'),
        false,
        line,
      );
    }
  });

  it('keeps the backend classification through session diagnostics and off the Verse buckets', async () => {
    touchLog('UnrealEditorFortnite.log', `${PORTAL}\n`);
    touchLog('UnrealRevisionControl.log', 'ok\n');
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.equal(d.summary.verseErrorLines, 0);
    assert.equal(d.summary.validationLines, 0);
    assert.deepEqual(d.summary.knownIssues, ['cookplugin_heartbeattimeout']);
    const hit = d.knownIssues[0];
    assert.equal(hit.skill, 'uefn-creator-publishing');
    assert.equal(hit.also, 'uefn-epic-update-troubleshooting');
    assert.equal(hit.classification, 'epic_cook_validation_backend');
    assert.equal(hit.verseFailure, false);
    assert.equal(hit.serverSide, true);
    assert.equal(hit.transient, undefined);
    assert.equal(hit.remediation, 'retry_once_record_evidence');
    assert.equal(hit.ticket, 'FORT-1206359');
    assert.equal(hit.status, 'Unconfirmed');
    assert.equal(hit.hint, COOKPLUGIN_HEARTBEAT_TIMEOUT_HINT);
    assert.match(hit.summary, /get_skill\('uefn-creator-publishing'\)/);
    assert.match(hit.summary, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.doesNotMatch(hit.summary, /ask the user|tell the user|wait for the user/i);
    const tool = readFileSync(join(ROOT, 'src', 'server.js'), 'utf8');
    assert.match(tool, new RegExp(CODE.replace(/\./g, '\\.')));
    assert.match(tool, /Epic-side cook\/validation backend failure/);
    assert.match(tool, /Not caused by Verse code/);
    assert.match(tool, /Retry once and record the evidence/);
    assert.match(tool, /get_skill\(\\?'uefn-creator-publishing\\?'\)/);
    assert.match(tool, /get_skill\(\\?'uefn-epic-update-troubleshooting\\?'\)/);
  });
});

describe('matchKnownLogIssues product discovery pending stall', () => {
  it('maps the processing-time sentence plus publishing_with_product_discovery_pending', () => {
    const lines = [
      `Module Verse.Economy has exceeded the expected processing time. Please report this issue. publishing_with_product_discovery_pending`,
      'module abc-123 has exceeded the expected processing time publishing_with_product_discovery_pending',
      'Module has exceeded the expected processing time publishing_with_product_discovery_pending',
    ];
    for (const line of lines) {
      const hits = matchKnownLogIssues(line);
      assert.equal(hits.length, 1);
      assert.equal(hits[0].id, 'product_discovery_pending_stall');
      assert.equal(hits[0].skill, 'uefn-epic-update-troubleshooting');
      assert.equal(hits[0].hint, PRODUCT_DISCOVERY_PENDING_HINT);
      assert.match(hits[0].summary, /get_skill\('uefn-epic-update-troubleshooting'\)/);
      assert.match(hits[0].summary, /Upload one new private version/);
      assert.deepEqual(hits[0].signals, ['module_processing_time', 'publishing_with_product_discovery_pending']);
    }
    assert.deepEqual(matchKnownLogIssues(lines[0])[0].moduleIds, ['Verse.Economy']);
    assert.deepEqual(matchKnownLogIssues(lines[1])[0].moduleIds, ['abc-123']);
    assert.equal(matchKnownLogIssues(lines[2])[0].moduleIds, undefined);
  });

  it('keeps the in-island issue when that string is also present', () => {
    const line = `${RELEASE} Module Verse.Shop has exceeded the expected processing time. Please report this issue publishing_with_product_discovery_pending`;
    const curly = `${RELEASE_CURLY} publishing_with_product_discovery_pending Module Verse.Shop has exceeded the expected processing time. Please report this issue`;
    for (const text of [line, curly]) {
      const hits = matchKnownLogIssues(text);
      assert.equal(hits.length, 1);
      assert.equal(hits[0].id, 'in_island_transactions');
      assert.equal(hits[0].hint, IN_ISLAND_TRANSACTION_HINT);
      assert.deepEqual(hits[0].moduleIds, ['Verse.Shop']);
      assert.ok(hits[0].signals.includes('in_island_transaction_errors'));
    }
  });

  it('does not treat a partial marker or the failed discovery code as this stall', () => {
    assert.deepEqual(matchKnownLogIssues('publishing_with_product_discovery_pending'), []);
    assert.deepEqual(matchKnownLogIssues('Module has exceeded the expected processing time'), []);
    const failed = matchKnownLogIssues(
      'Module Verse.Economy has exceeded the expected processing time. Please report this issue publishing_with_product_discovery_failed',
    );
    assert.equal(failed.length, 1);
    assert.equal(failed[0].id, 'in_island_transactions');
    assert.deepEqual(matchKnownLogIssues('Matchmaking Error 1.7'), []);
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

  it('merges linux-server-vm cook job ids and module ids', async () => {
    touchLog('UnrealEditorFortnite.log', [
      'noise',
      cookLine(),
      `ContentBeaconV2.FailedToBuildManifestServer linux-server-vm failed to cook module ${MODULE_ID_2} (cookJobId ${COOK_JOB_ID_2})`,
    ].join('\n'));
    touchLog('UnrealRevisionControl.log', 'ok\n');
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.deepEqual(d.summary.knownIssues, ['linux_server_vm_cook_failure']);
    const hit = d.knownIssues[0];
    assert.equal(hit.skill, 'uefn-epic-update-troubleshooting');
    assert.equal(hit.hint, LINUX_SERVER_VM_COOK_HINT);
    assert.deepEqual(hit.cookJobIds, [COOK_JOB_ID, COOK_JOB_ID_2]);
    assert.deepEqual(hit.moduleIds, [MODULE_ID, MODULE_ID_2]);
    assert.ok(hit.signals.includes('content_service_cook_failure'));
    assert.ok(hit.signals.includes('FailedToBuildManifestServer'));
  });

  it('keeps a product-discovery stall off the in-island issue', async () => {
    touchLog('UnrealEditorFortnite.log', [
      'Module Verse.Economy has exceeded the expected processing time. Please report this issue publishing_with_product_discovery_pending',
    ].join('\n'));
    touchLog('UnrealRevisionControl.log', 'ok\n');
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.deepEqual(d.summary.knownIssues, ['product_discovery_pending_stall']);
    assert.equal(d.knownIssues[0].hint, PRODUCT_DISCOVERY_PENDING_HINT);
    assert.deepEqual(d.knownIssues[0].moduleIds, ['Verse.Economy']);
  });
});

describe('Lore team-project Launch Session role', () => {
  const ASK = /ask the user|tell the user|wait for the user/i;
  const STAGE = 'LogValkyrie: Error: Failed to stage project for upload';
  const AUTH = 'LogValkyrie: Error: Could not authenticate with Lore servers';
  const DENY = 'LogValkyrie: Error: Not authorized to access repository';

  it('classifies each phrase and ignores nearby wording', () => {
    for (const line of [STAGE, AUTH, DENY]) {
      const [hit] = matchKnownLogIssues(line);
      assert.equal(hit.id, LORE_TEAM_PROJECT_LAUNCH_ID);
      assert.equal(hit.skill, 'uefn-epic-update-troubleshooting');
      assert.equal(hit.also, undefined);
      assert.equal(hit.blocks, false);
      assert.equal(hit.policyGate, true);
      assert.deepEqual(hit.roleNeeded, ['Owner', 'Administrator']);
      assert.equal(hit.hint, LORE_TEAM_PROJECT_LAUNCH_HINT);
      assert.match(hit.summary, /ValkyrieUploadTemp alone did not fix it/);
      assert.match(hit.summary, /Read the member's Creator Portal role/);
      assert.match(hit.summary, /Owner or Administrator is the role to report as needed/);
      assert.match(hit.summary, /Collaborator or Publisher-only can fail Launch Session or push/);
      assert.match(hit.summary, /policy gate/);
      assert.doesNotMatch(hit.summary, /uefn-lore/);
      assert.doesNotMatch(hit.summary, /Collaborator or Admin/);
      assert.match(hit.summary, /get_skill\('uefn-epic-update-troubleshooting'\)/);
      assert.doesNotMatch(hit.summary, ASK);
    }
    assert.deepEqual(matchKnownLogIssues(STAGE).map((hit) => hit.signals[0]), ['failed_to_stage_project']);
    assert.deepEqual(matchKnownLogIssues(AUTH).map((hit) => hit.signals[0]), ['lore_authenticate']);
    assert.deepEqual(matchKnownLogIssues(DENY).map((hit) => hit.signals[0]), ['lore_not_authorized']);
    const both = matchKnownLogIssues(`${STAGE}; ${AUTH}`);
    assert.equal(both.length, 1);
    assert.deepEqual(both[0].signals, ['failed_to_stage_project', 'lore_authenticate']);
    for (const line of [
      'Failed to stage content for upload',
      'Could not authenticate with Epic servers',
      'Not authorized to access the project',
      'delete ValkyrieUploadTemp and retry',
      'candidate_handler_too_many_staged_files',
    ]) {
      assert.equal(matchKnownLogIssues(line).some((hit) => hit.id === LORE_TEAM_PROJECT_LAUNCH_ID), false, line);
    }
  });

  it('merges split log lines without a launchFailure', async () => {
    touchLog('UnrealEditorFortnite.log', `${STAGE}\n${AUTH}\n`);
    touchLog('UnrealRevisionControl.log', `${DENY}\n`);
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.deepEqual(d.summary.knownIssues, [LORE_TEAM_PROJECT_LAUNCH_ID]);
    assert.equal(d.summary.launchFailure, undefined);
    assert.equal(d.launchFailure, undefined);
    assert.equal(d.summary.likelyHang, false);
    const hit = d.knownIssues[0];
    assert.equal(hit.blocks, false);
    assert.equal(hit.policyGate, true);
    assert.equal(hit.also, undefined);
    assert.deepEqual(hit.roleNeeded, ['Owner', 'Administrator']);
    assert.deepEqual(hit.signals.sort(), ['failed_to_stage_project', 'lore_authenticate', 'lore_not_authorized'].sort());
    assert.match(hit.remediation, /Owner or Administrator is the role to report as needed/);
    assert.match(hit.remediation, /Collaborator or Publisher-only can fail Launch Session or push/);
    assert.match(hit.remediation, /policy gate/);
    assert.doesNotMatch(hit.remediation, /uefn-lore/);
    assert.doesNotMatch(JSON.stringify(hit), ASK);
  });
});

describe('matchKnownLogIssues 43.00 publish blockers', () => {
  const FORBIDDEN = 'LogValkyrieMemoryCalculation: Warning: Memory calculation not reported: ContentServiceFailure errors.com.epicgames.content-service.forbidden \u201cMissing required permission \u2018content-service:profiling UPDATE\u2019\u201d POST /api/content/v4/add-profile/link/0000-0000-0000v1';
  const NOT_FOUND = 'LogValkyrieMemoryCalculation: Warning: Memory calculation failed: Valkyrie::MemoryCalculation::Errors::ContentServiceFailure: [Content service request failed: Could not find the requested resource, (errors.com.epicgames.content-service.module_not_found: { "path": "/api/content/v4/artifact/e777747b-f386-4960-af25-0774fb922553%3Apc-sm6/job/c85b3f9d-3885-4ab5-a493-1ecaddb77a32/cooked-files/owner/debug/MemoryManifest.json" })]';
  const E3587 = "VerseBuild: Error: C:/build/FortniteGame/Plugins/GameFeatures/00000000-0000-0000-0000-000000000000/Content/quest_manager_component.verse(5,9, 5,31): Script error 3587: The identifier 'Progression' in /Verse.org does not refer to a logical scope. Possible segments are Verse, Native, SceneGraph errors.com.epicgames.cookplugin.versebuildscripterror";
  const AMBIG = 'Module 00000000-0000-0000-0000-000000000000 in candidate link 0000-0000-0000?v=1 has error: \u201cAmbiguous identifier; could be ( /creator@example.com /ExampleProject/RankSystem:)Textures or ( /creator@example.com /ExampleProject/VIP:)Textures\u201d in file: \u201cC:/build/FortniteGame/Plugins/GameFeatures/x/sys/published/Content/VIP/Shop.verse\u201d at line: 25 verse_validate_publish_error';

  it('memory calc 403 profiling permission', () => {
    const [hit] = matchKnownLogIssues(FORBIDDEN);
    assert.equal(hit.id, 'memory_calc_profiling_forbidden');
    assert.equal(hit.ticket, 'FORT-1185415');
    assert.ok(hit.signals.includes('missing_profiling_permission'));
    assert.ok(hit.signals.includes('add_profile_link'));
  });

  it('memory calc module_not_found with MemoryManifest variant', () => {
    const [hit] = matchKnownLogIssues(NOT_FOUND);
    assert.equal(hit.id, 'memory_calc_module_not_found');
    assert.ok(hit.signals.includes('memory_manifest'));
    assert.equal(hit.artifactId, 'e777747b-f386-4960-af25-0774fb922553');
    assert.equal(hit.cookJobId, 'c85b3f9d-3885-4ab5-a493-1ecaddb77a32');
  });

  it('Script error 3587 on /Verse.org/Progression', () => {
    const [hit] = matchKnownLogIssues(E3587);
    assert.equal(hit.id, 'verse_progression_scope_3587');
    assert.equal(hit.skill, 'uefn-verse-pitfalls');
  });

  it('ambiguous identifier in publish validation, live release', () => {
    const [hit] = matchKnownLogIssues(AMBIG);
    assert.equal(hit.id, 'publish_ambiguous_identifier');
    assert.equal(hit.liveRelease, true);
    assert.deepEqual(hit.identifiers, ['Textures']);
  });

  it('keeps ticket, artifact, cook job, and live-release through session diagnostics', async () => {
    touchLog('UnrealEditorFortnite.log', [FORBIDDEN, NOT_FOUND, E3587, AMBIG].join('\n'));
    touchLog('UnrealRevisionControl.log', 'ok\n');
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    const byId = Object.fromEntries(d.knownIssues.map((hit) => [hit.id, hit]));
    assert.equal(byId.memory_calc_profiling_forbidden.ticket, 'FORT-1185415');
    assert.equal(byId.memory_calc_module_not_found.ticket, 'FORT-1185425');
    assert.deepEqual(byId.memory_calc_module_not_found.artifactIds, ['e777747b-f386-4960-af25-0774fb922553']);
    assert.deepEqual(byId.memory_calc_module_not_found.cookJobIds, ['c85b3f9d-3885-4ab5-a493-1ecaddb77a32']);
    assert.equal(byId.verse_progression_scope_3587.skill, 'uefn-verse-pitfalls');
    assert.equal(byId.verse_progression_scope_3587.ticket, 'FORT-1185445');
    assert.equal(byId.publish_ambiguous_identifier.liveRelease, true);
    assert.deepEqual(byId.publish_ambiguous_identifier.identifiers, ['Textures']);
  });

  it('live release is false unless every ambiguous line is under sys/published', async () => {
    const uploaded = 'verse_validate_publish_error Ambiguous identifier; could be (/ExampleProject/A:)Textures or (/ExampleProject/B:)Textures in Content/VIP/Shop.verse';
    touchLog('UnrealEditorFortnite.log', [AMBIG, uploaded].join('\n'));
    touchLog('UnrealRevisionControl.log', 'ok\n');
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.equal(d.knownIssues.length, 1);
    assert.equal(d.knownIssues[0].liveRelease, false);
    assert.deepEqual(d.knownIssues[0].identifiers, ['Textures']);
  });

  it('matches the compact publish path with no spaces', () => {
    const line = 'Ambiguous identifier; could be (/creator@example.com/ExampleProject/RankSystem:)Textures or (/creator@example.com/ExampleProject/VIP:)Textures in C:/build/FortniteGame/Plugins/GameFeatures/x/sys/published/Content/VIP/Shop.verse (verse_validate_publish_error)';
    const [hit] = matchKnownLogIssues(line);
    assert.equal(hit.id, 'publish_ambiguous_identifier');
    assert.equal(hit.liveRelease, true);
    assert.deepEqual(hit.identifiers, ['Textures']);
  });

  it('generic strings do not match', () => {
    for (const line of [
      'errors.com.epicgames.content-service.forbidden',
      'Missing required permission',
      'Memory calculation failed: timeout',
      'errors.com.epicgames.content-service.module_not_found',
      "VerseBuild: Error: a.verse(1,1, 1,2): Script error 3587: The identifier 'EpicGames' in / does not refer to a logical scope",
      'Script error 3587',
      'CONTENT DOWNLOAD ERROR ( #2 ) [1.7.11]',
      'VerseBuild: Error: a.verse(1,1, 1,2): Script error 3100: Ambiguous identifier; could be (/a:)X or (/b:)X',
      'verse_validate_publish_error Unknown identifier Foo',
    ]) {
      assert.deepEqual(matchKnownLogIssues(line), [], line);
    }
  });
});

describe('matchKnownLogIssues 43.00 awaitable(true) vs listenable', () => {
  const EDITOR = "VerseBuild: Error: C:/Projects/ExampleProject/Plugins/ExampleProject/Content/event_device.verse(12,5, 12,60): This variable expects to be initialized with a value of type awaitable(true), but this initializer is an incompatible value of type listenable(tuple(player,logic)).";
  const PORTAL = 'Module 00000000-0000-0000-0000-000000000000 in candidate link 0000-0000-0000?v=1 has error: \u201cThis variable expects to be initialized with a value of type awaitable(true), but this initializer is an incompatible value of type listenable(tuple(player,logic)).\u201d in file: \u201cC:/build/FortniteGame/Plugins/GameFeatures/x/sys/published/Content/ExampleProject/event_device.verse\u201d at line: 10';
  const STRAIGHT = 'Module 00000000-0000-0000-0000-000000000000 in candidate link 0000-0000-0000?v=1 has error: "This variable expects to be initialized with a value of type awaitable(true), but this initializer is an incompatible value of type listenable(tuple(player, logic))." in file: "C:/build/FortniteGame/Plugins/GameFeatures/x/sys/published/Content/ExampleProject/event_device.verse" at line: 10';
  const WINDOWS = 'Module 00000000-0000-0000-0000-000000000000 has error: "This variable expects to be initialized with a value of type awaitable(true), but this initializer is an incompatible value of type listenable(tuple(option(player),logic))." in file: "C:\\build\\FortniteGame\\Plugins\\GameFeatures\\x\\sys\\published\\Content\\ExampleProject\\event_device.verse" at line: 10';
  const NESTED = 'VerseBuild: Error: C:/Projects/ExampleProject/Content/event_device.verse(4,1, 4,40): This variable expects to be initialized with a value of type awaitable(true), but this initializer is an incompatible value of type listenable(tuple(option(map(agent,int)),logic)).';

  it('matches the editor compile error', () => {
    const hits = matchKnownLogIssues(EDITOR);
    assert.deepEqual(hits.map((hit) => hit.id), ['verse_awaitable_listenable_43']);
    const hit = hits[0];
    assert.equal(hit.skill, 'uefn-verse-pitfalls');
    assert.equal(hit.forum, 'https://forums.unrealengine.com/t/2849206');
    assert.equal(hit.ticket, 'FORT-1186985');
    assert.equal(hit.liveRelease, false);
    assert.equal(hit.liveTested, false);
    assert.deepEqual(hit.signals, ['awaitable_true', 'listenable_payload']);
    assert.equal(hit.sourceType, 'listenable(tuple(player,logic))');
    assert.equal(hit.hint, VERSE_AWAITABLE_LISTENABLE_HINT);
    assert.match(hit.hint, /awaitable\(any\)/);
    assert.match(hit.hint, /awaitable\(<payload type>\)/);
    assert.match(hit.hint, /get_symbol/);
    assert.match(hit.hint, /compile_check/);
    assert.match(hit.hint, /get_skill\('uefn-verse-pitfalls'\)/);
    assert.doesNotMatch(hit.hint, /get_verse_symbol/);
    const smoke = readFileSync(join(ROOT, 'scripts/smoke.js'), 'utf8');
    assert.match(smoke, /'get_symbol'/);
    assert.match(smoke, /'compile_check'/);
    assert.match(smoke, /'call_hosted_mcp'/);
  });

  it('flags curly-quote forward-slash sys/published lines', () => {
    const hits = matchKnownLogIssues(PORTAL);
    assert.deepEqual(hits.map((hit) => hit.id), ['verse_awaitable_listenable_43']);
    assert.equal(hits[0].liveRelease, true);
    assert.ok(hits[0].signals.includes('sys_published'));
    assert.equal(hits[0].sourceType, 'listenable(tuple(player,logic))');
  });

  it('keeps a spaced type inside straight quotes', () => {
    const [hit] = matchKnownLogIssues(STRAIGHT);
    assert.equal(hit.id, 'verse_awaitable_listenable_43');
    assert.equal(hit.liveRelease, true);
    assert.equal(hit.sourceType, 'listenable(tuple(player, logic))');
  });

  it('flags Windows sys\\published paths and one level of nesting', () => {
    const [hit] = matchKnownLogIssues(WINDOWS);
    assert.equal(hit.liveRelease, true);
    assert.equal(hit.sourceType, 'listenable(tuple(option(player),logic))');
  });

  it('captures listenable types nested past one paren level', () => {
    const hits = matchKnownLogIssues(NESTED);
    assert.deepEqual(hits.map((hit) => hit.id), ['verse_awaitable_listenable_43']);
    assert.equal(hits[0].liveRelease, false);
    assert.equal(hits[0].sourceType, 'listenable(tuple(option(map(agent,int)),logic))');
  });

  it('does not match either half, or the event(tuple()) Await false-error', () => {
    assert.deepEqual(matchKnownLogIssues('expects to be initialized with a value of type awaitable(true)'), []);
    assert.deepEqual(matchKnownLogIssues('incompatible value of type listenable(agent)'), []);
    assert.deepEqual(matchKnownLogIssues('incompatible value of type listenable'), []);
    assert.deepEqual(
      matchKnownLogIssues("This function returns a value of type awaitable(true), but the function body's result is an incompatible value of type event(tuple())."),
      [],
    );
  });

  it('keeps ticket, source types, and liveTested through session diagnostics', async () => {
    touchLog('UnrealEditorFortnite.log', [EDITOR, PORTAL].join('\n'));
    touchLog('UnrealRevisionControl.log', 'ok\n');
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    const hit = d.knownIssues.find((issue) => issue.id === 'verse_awaitable_listenable_43');
    assert.equal(hit.skill, 'uefn-verse-pitfalls');
    assert.equal(hit.ticket, 'FORT-1186985');
    assert.equal(hit.liveTested, false);
    assert.equal(hit.liveRelease, false);
    assert.equal(hit.forum, 'https://forums.unrealengine.com/t/2849206');
    assert.deepEqual(hit.sourceTypes, ['listenable(tuple(player,logic))']);
    assert.equal(d.summary.knownIssues.includes('verse_awaitable_listenable_43'), true);
  });

  it('live release stays true when every awaitable line is under sys/published', async () => {
    touchLog('UnrealEditorFortnite.log', [PORTAL, WINDOWS].join('\n'));
    touchLog('UnrealRevisionControl.log', 'ok\n');
    const d = await getSessionDiagnostics({
      projectPath: undefined,
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    const hit = d.knownIssues.find((issue) => issue.id === 'verse_awaitable_listenable_43');
    assert.equal(hit.liveRelease, true);
    assert.deepEqual(hit.sourceTypes, [
      'listenable(tuple(player,logic))',
      'listenable(tuple(option(player),logic))',
    ]);
  });
});

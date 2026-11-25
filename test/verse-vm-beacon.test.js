import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  VERSE_VM_BEACON_ID,
  VERSE_VM_BEACON_TICKET,
  VERSE_VM_BEACON_WINDOW_MS,
  VERSE_VM_BEACON_SUMMARY,
  findVerseVmBeaconIssue,
} from '../src/verse-vm-beacon.js';

const LOGS = mkdtempSync(join(tmpdir(), 'verse-vm-beacon-'));
process.env.UEFN_LOG_DIR = LOGS;
process.env.FORTNITE_LOG_DIR = LOGS;
delete process.env.UEFN_PROJECT_PATH;

const { getSessionDiagnostics } = await import('../src/log-parser.js');

function stamp(second, ms = 0) {
  const whole = String(second).padStart(2, '0');
  const frac = String(ms).padStart(3, '0');
  return `[2026.11.24-18.00.${whole}:${frac}]`;
}

function cook(second = 0) {
  return `${stamp(second)}[  1]LogCook: Display: Cooking ... finished`;
}

function beacon(second, phrase = 'Failed to connect to beacon') {
  return `${stamp(second)}[  2]LogValkyrie: Error: ${phrase}`;
}

const AUTONOMY = /ask the user|tell the user|wait for the user/i;

describe('FORT-1202789 Verse VM beacon', () => {
  it('flags a beacon failure within 60 s after Cooking finished', () => {
    for (const phrase of ['Failed to connect to beacon', 'Server connection lost']) {
      const hit = findVerseVmBeaconIssue([
        cook(0),
        'LogVerse: Display: idle',
        beacon(30, phrase),
      ]);
      assert.equal(hit.id, VERSE_VM_BEACON_ID);
      assert.equal(hit.ticket, VERSE_VM_BEACON_TICKET);
      assert.equal(hit.status, 'Needs Triage');
      assert.equal(hit.skill, 'uefn-epic-update-troubleshooting');
      assert.deepEqual(hit.signals, ['beacon_after_cook']);
      assert.equal(hit.deltaMs, 30_000);
      assert.equal(hit.action.method, 'computer_use');
      assert.equal(hit.action.then, 'retry_launch_or_push');
      assert.deepEqual([...hit.action.record], ['use_verse_vm_off', 'retried']);
      assert.match(hit.remediation, /Turn Use Verse VM off/);
      assert.match(hit.remediation, /no direct tool/);
      assert.match(hit.remediation, /retry the launch or push/i);
      assert.match(hit.remediation, /Record use_verse_vm off/);
      assert.match(hit.summary, /get_skill\('uefn-epic-update-troubleshooting'\)/);
      assert.doesNotMatch(hit.summary, AUTONOMY);
      assert.doesNotMatch(hit.remediation, AUTONOMY);
    }
    assert.equal(VERSE_VM_BEACON_WINDOW_MS, 60_000);
    const edge = findVerseVmBeaconIssue([cook(0), beacon(60)]);
    assert.equal(edge.signals[0], 'beacon_after_cook');
    assert.equal(edge.deltaMs, 60_000);
  });

  it('does not flag beacon text without a preceding cook-finished line', () => {
    assert.equal(findVerseVmBeaconIssue([
      beacon(10),
      'LogNet: Warning: Server connection lost while browsing',
    ]), null);
    assert.equal(findVerseVmBeaconIssue([
      beacon(10),
      cook(40),
    ]), null);
    assert.equal(findVerseVmBeaconIssue([
      cook(0),
      beacon(61),
    ]), null);
    assert.equal(findVerseVmBeaconIssue([
      'LogCook: Display: still cooking',
      beacon(5),
    ]), null);
    assert.equal(findVerseVmBeaconIssue([
      `${stamp(0)}[  1]LogCook: Display: Cooking ... finished`,
      'LogValkyrie: Error: Failed to connect to beacon',
    ]), null);
  });

  it('flags the client processing error on its own', () => {
    const line = `${stamp(12)}[  4]LogNet: Error: Network Connection Lost (errors.com.epicgames.common.processing)`;
    const hit = findVerseVmBeaconIssue([line]);
    assert.equal(hit.id, VERSE_VM_BEACON_ID);
    assert.equal(hit.ticket, 'FORT-1202789');
    assert.deepEqual(hit.signals, ['common_processing']);
    assert.equal(hit.deltaMs, undefined);
    assert.equal(hit.summary, VERSE_VM_BEACON_SUMMARY);
    assert.equal(hit.action.id, 'disable_use_verse_vm');
    assert.doesNotMatch(`${hit.summary}\n${hit.line}`, /[A-Za-z]:\\|GameDev|CityOfBrains/);
    assert.equal(findVerseVmBeaconIssue([
      'errors.com.epicgames.common.processing_extra',
    ]), null);
  });

  it('session diagnostics returns the remediation and leaves a beacon-only log unmarked', async () => {
    const editor = join(LOGS, 'UnrealEditorFortnite.log');
    writeFileSync(editor, `${cook(0)}\n${beacon(30)}\n`);
    utimesSync(editor, new Date(), new Date());
    const flagged = await getSessionDiagnostics({
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.deepEqual(flagged.summary.knownIssues, [VERSE_VM_BEACON_ID]);
    const issue = flagged.knownIssues[0];
    assert.equal(issue.ticket, 'FORT-1202789');
    assert.equal(issue.action.method, 'computer_use');
    assert.match(issue.remediation, /Record use_verse_vm off/);
    assert.doesNotMatch(issue.remediation, AUTONOMY);

    writeFileSync(editor, `${beacon(10)}\n`);
    utimesSync(editor, new Date(), new Date());
    const plain = await getSessionDiagnostics({
      findLoreBackup: () => { throw new Error('must not scan'); },
      verseFileBudget: () => { throw new Error('must not count'); },
    });
    assert.equal(plain.knownIssues, undefined);
    assert.ok(plain.sources.editor.disconnects.some((line) => /Failed to connect to beacon/.test(line)));
  });
});

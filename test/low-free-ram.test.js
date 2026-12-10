import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  LOW_FREE_RAM_BYTES,
  LOW_FREE_RAM_WARNING,
  lowFreeRamPreflight,
  lowFreeRamWarning,
  readFreePhysicalRam,
} from '../src/low-free-ram.js';
import { projectPreflight } from '../src/project-preflight.js';
import { guardUpload, moderationGate } from '../src/moderation-gate.js';

const GB = 1024 * 1024 * 1024;

describe('low free RAM preflight', () => {
  it('names an 8 GB threshold and warns only below it', () => {
    assert.equal(LOW_FREE_RAM_BYTES, 8 * GB);
    const low = lowFreeRamWarning(LOW_FREE_RAM_BYTES - 1);
    assert.equal(low.blocks, false);
    assert.equal(low.severity, 'warning');
    assert.equal(low.id, 'low_free_ram');
    assert.equal(low.message, LOW_FREE_RAM_WARNING);
    assert.match(low.message, /get_skill\("uefn-creator-publishing"\)/);
    assert.doesNotMatch(low.message, /ask the user|tell the user|wait for the user/i);
    assert.equal(lowFreeRamWarning(LOW_FREE_RAM_BYTES), null);
    assert.equal(lowFreeRamWarning(LOW_FREE_RAM_BYTES + 1), null);
    assert.equal(lowFreeRamWarning(null), null);
    assert.equal(lowFreeRamWarning(Number.NaN), null);
  });

  it('reads free physical RAM through an OS freemem mock', () => {
    assert.equal(readFreePhysicalRam({ freemem: () => 3 * GB }), 3 * GB);
    assert.equal(readFreePhysicalRam({ freemem: () => -1 }), null);
    assert.equal(readFreePhysicalRam({ freemem: () => Number.NaN }), null);
    const report = lowFreeRamPreflight({ readFree: () => 3 * GB });
    assert.equal(report.ok, true);
    assert.equal(report.blocks, false);
    assert.equal(report.warnings.length, 1);
    assert.equal(report.warnings[0].message, LOW_FREE_RAM_WARNING);
    const clear = lowFreeRamPreflight({ readFree: () => 8 * GB });
    assert.deepEqual(clear.warnings, []);
    assert.equal(clear.ok, true);
    assert.equal(clear.blocks, false);
    const unread = lowFreeRamPreflight({ readFree: () => { throw new Error('no api'); } });
    assert.equal(unread.ok, true);
    assert.equal(unread.blocks, false);
    assert.equal(unread.skipped, 'unreadable');
    assert.deepEqual(unread.warnings, []);
  });

  it('project_preflight keeps ok and attaches the warning', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'low-ram-preflight-'));
    try {
      await writeFile(join(dir, 'main.verse'), 'hello');
      const deps = { runCommand: async () => { throw new Error('unavailable'); } };
      const low = await projectPreflight({ projectPath: dir, files: ['main.verse'] }, { ...deps, readFreeRam: () => 512 * 1024 * 1024 });
      const high = await projectPreflight({ projectPath: dir, files: ['main.verse'] }, { ...deps, readFreeRam: () => LOW_FREE_RAM_BYTES });
      assert.equal(low.ok, true);
      assert.equal(high.ok, true);
      assert.equal(low.ok, high.ok);
      const hit = low.warnings.find((warning) => warning.id === 'low_free_ram');
      assert.ok(hit);
      assert.equal(hit.blocks, false);
      assert.equal(hit.message, LOW_FREE_RAM_WARNING);
      assert.equal(high.warnings.some((warning) => warning.id === 'low_free_ram'), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('upload guard and moderation check stay non-blocking', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'low-ram-gate-'));
    await mkdir(join(dir, 'Logs'));
    const env = {
      UEFN_LOG_DIR: join(dir, 'Logs'),
      UEFN_MODERATION_LOG_STATE: join(dir, 'state.json'),
      UEFN_MODERATION_P4: '0',
      UEFN_PROJECT_PATH: dir,
    };
    try {
      const low = guardUpload({ env: { ...env, UEFN_MODERATION_GATE: '0' }, log: () => {}, readFreeRam: () => 1 });
      const high = guardUpload({ env: { ...env, UEFN_MODERATION_GATE: '0' }, log: () => {}, readFreeRam: () => LOW_FREE_RAM_BYTES });
      assert.equal(low.ok, true);
      assert.equal(high.ok, true);
      assert.equal(low.code, undefined);
      assert.equal(low.warnings[0].blocks, false);
      assert.match(low.note, /Low free RAM \(<8 GB\)/);
      assert.equal(high.warnings, undefined);
      assert.doesNotMatch(high.note, /Low free RAM/);

      const blockedLow = guardUpload({ env: { ...env, UEFN_MODERATION_GATE: 'strict' }, log: () => {}, readFreeRam: () => 1 });
      const blockedHigh = guardUpload({ env: { ...env, UEFN_MODERATION_GATE: 'strict' }, log: () => {}, readFreeRam: () => 32 * GB });
      assert.equal(blockedLow.ok, false);
      assert.equal(blockedHigh.ok, false);
      assert.equal(blockedLow.code, 'moderation_gate');
      assert.equal(blockedLow.warnings[0].blocks, false);
      assert.doesNotMatch(blockedLow.error, /Low free RAM/);
      assert.equal(blockedHigh.warnings, undefined);

      const check = await moderationGate({
        action: 'check',
        projectPath: dir,
        env: { ...env, UEFN_MODERATION_GATE: '0' },
        log: () => {},
        readFreeRam: () => 2 * GB,
      });
      assert.equal(check.verdict, 'PASS');
      assert.equal(check.ok, true);
      assert.equal(check.warnings[0].blocks, false);
      assert.equal(check.warnings[0].message, LOW_FREE_RAM_WARNING);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('doctor warns and does not fail the run', () => {
    const doctor = readFileSync(new URL('../client/doctor.ps1', import.meta.url), 'utf8');
    const section = doctor.slice(doctor.indexOf('# BEGIN low-free-ram'), doctor.indexOf('# END low-free-ram'));
    assert.match(section, /low-free-ram\.js/);
    assert.match(section, /--json/);
    assert.match(section, /Caution 'low-free-ram'/);
    assert.doesNotMatch(section, /Fault 'low-free-ram'/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { DEFAULT_PS1_FILES, lintPs1Source } from '../scripts/check-ps1-parse.mjs';
import {
  CHECK_NAME,
  SCRIPT_REL,
  SKILL_POINTER,
  SYMPTOM,
  TICKET,
  defaultPaths,
  inspectFortniteStudioComponents,
  resolveCheckPaths,
} from '../src/fortnite-studio-components.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = SCRIPT_REL;
const MODULE = 'src/fortnite-studio-components.js';

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function studioItem(extra = {}) {
  return {
    AppName: 'Fortnite_Studio',
    AppVersionString: '++Fortnite+Release-1.0-CL-1-Windows',
    bIsIncompleteInstall: false,
    InstallLocation: 'D:\\apps\\example',
    ManifestHash: 'hash-example',
    InstallComponents: ['COMP0001', 'COMP0002'],
    ...extra,
  };
}

function mainItem() {
  return {
    AppName: 'Fortnite',
    AppVersionString: '++Fortnite+Release-1.0-CL-1-Windows',
    bIsIncompleteInstall: false,
    InstallLocation: 'D:\\apps\\example',
    ManifestHash: 'hash-main',
    InstallComponents: ['COMP0001', 'COMP0002'],
  };
}

function studioLog({ form = 'bare', dash = ' - ' } = {}) {
  const id = 'fn:example:Fortnite_Studio:++Fortnite+Release-1.0-CL-1-Windows';
  const components = form === 'brackets' ? ' []' : '';
  return [
    `LogEoshPatcher: Warning: StartTask: BinaryId [${id}]${dash}dropped 2 stale DesiredComponents: [COMP0001,COMP0002]`,
    `LogEoshPatcher: StartTask: BinaryId [${id}]${dash}using default components:${components}`,
    `LogEoshPatcher: StartTask: BinaryId [${id}]${dash}resolved tags:`,
  ].join('\n') + '\n';
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'studio-components-'));
  const manifests = join(dir, 'manifests');
  mkdirSync(manifests);
  const log = join(dir, 'launcher.log');
  return { dir, manifests, log };
}

function writeItem(dir, name, value) {
  const file = join(dir, name);
  const body = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
  writeFileSync(file, body);
  return file;
}

function snapshot(dir) {
  const out = [];
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const abs = join(current, name);
      const st = statSync(abs);
      if (st.isDirectory()) walk(abs);
      else {
        const buf = readFileSync(abs);
        out.push({
          abs,
          mtimeMs: st.mtimeMs,
          size: st.size,
          sha: createHash('sha256').update(buf).digest('hex'),
        });
      }
    }
  };
  walk(dir);
  return out;
}

function inspect(manifests, log, extra = {}) {
  return inspectFortniteStudioComponents({
    manifestDir: manifests,
    launcherLog: log,
    ...extra,
  });
}

describe('fortnite-studio-components', () => {
  it('names the doctor check and the hosted alias', () => {
    assert.equal(CHECK_NAME, 'fortnite-studio-components');
    assert.equal(SKILL_POINTER, "get_skill('fortnite-studio-components')");
    assert.equal(TICKET, 'FORT-1152398');
    assert.equal(SYMPTOM, 'Failed to open descriptor file FortniteGame.uproject');
  });

  it('builds the standard launcher paths without reading them', () => {
    const paths = defaultPaths({
      userProfile: 'C:\\Users\\example',
      programData: 'C:\\ProgramData',
    });
    assert.equal(paths.manifestDir, 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests');
    assert.equal(
      paths.launcherLog,
      'C:\\Users\\example\\AppData\\Local\\EpicGamesLauncher\\Saved\\Logs\\EpicGamesLauncher.log',
    );
    const resolved = resolveCheckPaths({
      useDefaults: true,
      userProfile: 'C:\\Users\\example',
      programData: 'C:\\ProgramData',
    });
    assert.equal(resolved.manifestDir, paths.manifestDir);
    assert.equal(resolved.launcherLog, paths.launcherLog);
    assert.equal(resolveCheckPaths({ manifestDir: '', launcherLog: '' }).manifestDir, '');
  });

  it('fails when the Fortnite_Studio manifest has no components and the log agrees', () => {
    const fx = fixture();
    try {
      writeItem(fx.manifests, 'main.item', mainItem());
      writeItem(fx.manifests, 'studio.item', studioItem({
        ManifestHash: '',
        InstallComponents: [],
      }));
      writeFileSync(fx.log, studioLog());
      const before = snapshot(fx.dir);
      const result = inspect(fx.manifests, fx.log);
      assert.deepEqual(snapshot(fx.dir), before);
      assert.equal(result.status, 'fail');
      assert.equal(result.check, 'fortnite-studio-components');
      assert.equal(result.readOnly, true);
      assert.equal(result.writesFiles, false);
      assert.equal(result.stopsProcesses, false);
      assert.match(result.detail, /empty InstallComponents list/);
      assert.match(result.detail, /ManifestHash is empty/);
      assert.match(result.detail, /dropped stale DesiredComponents/);
      assert.match(result.detail, /using default components is empty/);
      assert.match(result.detail, /FORT-1152398/);
      assert.match(result.detail, /Failed to open descriptor file FortniteGame\.uproject/);
      assert.match(result.detail, /get_skill\('fortnite-studio-components'\)/);
      assert.equal(result.log.matched, true);
      assert.doesNotMatch(result.detail, /COMP0001/);
      assert.doesNotMatch(result.detail, /D:\\apps\\example/);
      assert.doesNotMatch(result.detail, /fn:example/);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('accepts an empty bracket list and an em dash in the launcher log', () => {
    const fx = fixture();
    try {
      writeItem(fx.manifests, 'studio.item', studioItem({
        InstallComponents: null,
        ManifestHash: '',
      }));
      writeFileSync(fx.log, studioLog({ form: 'brackets', dash: ' \u2014 ' }));
      const result = inspect(fx.manifests, fx.log);
      assert.equal(result.status, 'fail');
      assert.equal(result.log.matched, true);
      assert.equal(result.log.emptyDefault, true);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('passes when Fortnite_Studio lists components, even if an older log line matches', () => {
    const fx = fixture();
    try {
      writeItem(fx.manifests, 'studio.item', studioItem());
      writeFileSync(fx.log, studioLog());
      const result = inspect(fx.manifests, fx.log);
      assert.equal(result.status, 'ok');
      assert.match(result.detail, /lists 2 install components/);
      assert.equal(result.log.matched, true);
      assert.doesNotMatch(result.detail, /FORT-1152398/);
      assert.doesNotMatch(result.detail, /no components/);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('does not treat the main Fortnite app or a Pending manifest as Fortnite_Studio', () => {
    const fx = fixture();
    try {
      writeItem(fx.manifests, 'main.item', mainItem());
      const pending = join(fx.manifests, 'Pending');
      mkdirSync(pending);
      writeItem(pending, 'studio.item', studioItem({ InstallComponents: [], ManifestHash: '' }));
      writeFileSync(fx.log, [
        'LogEoshPatcher: StartTask: BinaryId [fn:example:Fortnite:++Fortnite+Release-1.0-CL-1-Windows] - dropped 2 stale DesiredComponents: [COMP0001,COMP0002]',
        'LogEoshPatcher: StartTask: BinaryId [fn:example:Fortnite:++Fortnite+Release-1.0-CL-1-Windows] - using default components:',
      ].join('\n'));
      const result = inspect(fx.manifests, fx.log);
      assert.equal(result.status, 'skip');
      assert.match(result.detail, /No Fortnite_Studio manifest/);
      assert.equal(result.log.matched, false);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('skips when the manifest directory and launcher log are missing', () => {
    const missing = join(tmpdir(), 'studio-components-missing', 'no-such-dir');
    const result = inspect(missing, join(missing, 'launcher.log'));
    assert.equal(result.status, 'skip');
    assert.equal(result.readOnly, true);
    assert.match(result.detail, /not found/);
    assert.doesNotMatch(result.detail, /installed with no components/);
  });

  it('skips when no paths are provided and does not throw', () => {
    const result = inspectFortniteStudioComponents({ manifestDir: '', launcherLog: '' });
    assert.equal(result.status, 'skip');
    assert.match(result.detail, /not provided/);
  });

  it('still reports an empty manifest when the log is missing or does not corroborate', () => {
    const fx = fixture();
    try {
      writeItem(fx.manifests, 'studio.item', studioItem({ InstallComponents: [], ManifestHash: '' }));
      const absent = inspect(fx.manifests, join(fx.dir, 'missing.log'));
      assert.equal(absent.status, 'fail');
      assert.match(absent.detail, /launcher log was not found/);
      assert.match(absent.detail, /get_skill\('fortnite-studio-components'\)/);

      writeFileSync(fx.log, 'LogEoshPatcher: StartTask: using default components: [COMP0001]\n');
      const other = inspect(fx.manifests, fx.log);
      assert.equal(other.status, 'fail');
      assert.equal(other.log.matched, false);
      assert.match(other.detail, /does not show that drop/);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('warns when only the launcher log shows the empty-component install', () => {
    const fx = fixture();
    try {
      writeFileSync(fx.log, studioLog({ form: 'brackets' }));
      const result = inspect(join(fx.dir, 'missing-manifests'), fx.log);
      assert.equal(result.status, 'warn');
      assert.match(result.detail, /no Fortnite_Studio \.item/);
      assert.match(result.detail, /get_skill\('fortnite-studio-components'\)/);
      assert.match(result.detail, /FORT-1152398/);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('ignores null-filled and unparseable items, a BOM, and trailing null padding', () => {
    const fx = fixture();
    try {
      writeItem(fx.manifests, 'blank.item', Buffer.alloc(16));
      writeItem(fx.manifests, 'broken.item', '{');
      const json = JSON.stringify(studioItem({ InstallComponents: '', ManifestHash: '' }));
      writeItem(fx.manifests, 'studio.item', Buffer.concat([
        Buffer.from('\uFEFF' + json, 'utf8'),
        Buffer.from([0, 0, 0]),
      ]));
      writeFileSync(fx.log, studioLog());
      const result = inspect(fx.manifests, fx.log);
      assert.equal(result.status, 'fail');
      assert.equal(result.manifest.nullFilled, 1);
      assert.equal(result.manifest.unparseable, 1);
      assert.equal(result.manifest.studioCount, 1);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('does not treat an incomplete Fortnite_Studio install as this failure', () => {
    const fx = fixture();
    try {
      writeItem(fx.manifests, 'studio.item', studioItem({
        bIsIncompleteInstall: true,
        InstallComponents: [],
        ManifestHash: '',
      }));
      writeFileSync(fx.log, studioLog());
      const result = inspect(fx.manifests, fx.log);
      assert.equal(result.status, 'skip');
      assert.match(result.detail, /incomplete install/);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('fails a completed empty manifest beside an incomplete one', () => {
    const fx = fixture();
    try {
      writeItem(fx.manifests, 'partial.item', studioItem({
        bIsIncompleteInstall: true,
        InstallComponents: [],
        ManifestHash: '',
      }));
      writeItem(fx.manifests, 'studio.item', studioItem({
        InstallComponents: [],
        ManifestHash: '',
      }));
      writeFileSync(fx.log, '');
      const result = inspect(fx.manifests, fx.log);
      assert.equal(result.status, 'fail');
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('fails when the components field is absent, the hash is empty, and the log matches', () => {
    const fx = fixture();
    try {
      const item = studioItem({ ManifestHash: '' });
      delete item.InstallComponents;
      writeItem(fx.manifests, 'studio.item', item);
      writeFileSync(fx.log, studioLog());
      const matched = inspect(fx.manifests, fx.log);
      assert.equal(matched.status, 'fail');
      assert.match(matched.detail, /does not list InstallComponents/);

      writeFileSync(fx.log, 'launcher started\n');
      const quiet = inspect(fx.manifests, fx.log);
      assert.equal(quiet.status, 'skip');
      assert.match(quiet.detail, /not confirmed/);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('only scans the requested log tail', () => {
    const fx = fixture();
    try {
      const noise = Array.from({ length: 30 }, () => 'LogEoshPatcher: idle').join('\n');
      writeFileSync(fx.log, `${studioLog()}${noise}\n`);
      const hidden = inspect(join(fx.dir, 'missing-manifests'), fx.log, { tail: 5 });
      assert.equal(hidden.status, 'skip');
      assert.equal(hidden.log.matched, false);

      writeFileSync(fx.log, `${noise}\n${studioLog()}`);
      const visible = inspect(join(fx.dir, 'missing-manifests'), fx.log, { tail: 5 });
      assert.equal(visible.status, 'warn');
      assert.equal(visible.log.matched, true);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('skips a bad tail and an unreadable manifest directory', () => {
    const bad = inspectFortniteStudioComponents({ manifestDir: 'D:\\apps\\example', launcherLog: '', tail: 0 });
    assert.equal(bad.status, 'skip');
    assert.match(bad.detail, /tail must be an integer/);

    const denied = inspectFortniteStudioComponents({
      manifestDir: 'D:\\apps\\example',
      launcherLog: '',
      io: {
        stat() { const err = new Error('denied'); err.code = 'EACCES'; throw err; },
        listDir() { return []; },
        readFile() { return Buffer.from(''); },
        readLog() { return { text: '', partial: false }; },
      },
    });
    assert.equal(denied.status, 'skip');
    assert.match(denied.detail, /could not be read/);
  });

  it('reads one .item file path and ignores a non-empty default component list', () => {
    const fx = fixture();
    try {
      const file = writeItem(fx.dir, 'studio.item', studioItem({ InstallComponents: [], ManifestHash: '' }));
      const id = 'fn:example:Fortnite_Studio:++Fortnite+Release-1.0-CL-1-Windows';
      writeFileSync(fx.log, `LogEoshPatcher: StartTask: BinaryId [${id}] - dropped 1 stale DesiredComponents: [COMP0001]\nLogEoshPatcher: StartTask: BinaryId [${id}] - using default components: [COMP0001]\n`);
      const result = inspect(file, fx.log);
      assert.equal(result.status, 'fail');
      assert.equal(result.log.matched, false);
      assert.equal(result.manifest.studioCount, 1);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('CLI prints JSON and does not write the fixture', () => {
    const fx = fixture();
    try {
      writeItem(fx.manifests, 'studio.item', studioItem({ InstallComponents: [], ManifestHash: '' }));
      writeFileSync(fx.log, studioLog());
      const before = snapshot(fx.dir);
      const run = spawnSync(process.execPath, [
        join(ROOT, MODULE),
        '--manifest-dir', fx.manifests,
        '--launcher-log', fx.log,
        '--json',
      ], { encoding: 'utf8' });
      assert.deepEqual(snapshot(fx.dir), before);
      assert.equal(run.status, 3);
      const body = JSON.parse(run.stdout);
      assert.equal(body.status, 'fail');
      assert.equal(body.writesFiles, false);
      assert.match(body.detail, /get_skill\('fortnite-studio-components'\)/);

      writeItem(fx.manifests, 'studio.item', studioItem());
      const ok = spawnSync(process.execPath, [
        join(ROOT, MODULE),
        '--manifest-dir', fx.manifests,
        '--launcher-log', fx.log,
      ], { encoding: 'utf8' });
      assert.equal(ok.status, 0);
      assert.equal(JSON.parse(ok.stdout).status, 'ok');
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('script and module are read-only, ASCII, and wired into doctor', () => {
    const js = read(MODULE);
    const ps1 = read(SCRIPT);
    assert.deepEqual([...Buffer.from(ps1)].filter((b) => b > 127), []);
    assert.deepEqual(lintPs1Source(ps1, SCRIPT), []);
    assert.ok(DEFAULT_PS1_FILES.includes(SCRIPT));
    assert.match(ps1, /fortnite-studio-components/);
    assert.match(ps1, /get_skill\('fortnite-studio-components'\)/);
    assert.match(ps1, /fortnite-studio-components\.js/);
    assert.match(ps1, /does not edit, move, or delete/);
    assert.doesNotMatch(ps1, /\b(Stop-Process|Remove-Item|Set-Content|Out-File|Add-Content|New-Item|Clear-Content|Move-Item|Rename-Item|Start-Process|taskkill|schtasks)\b/);
    assert.doesNotMatch(js, /\b(writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rmSync|renameSync|mkdirSync|copyFile|truncate)\b/);
    assert.match(js, /openSync\(file, 'r'\)/);
    assert.doesNotMatch(js, /openSync\([^)]*'[wa]/);

    const doctor = read('client/doctor.ps1');
    const section = doctor.slice(
      doctor.indexOf('# BEGIN fortnite-studio-components'),
      doctor.indexOf('# END fortnite-studio-components'),
    );
    assert.match(section, /Get-FortniteStudioComponents\.ps1/);
    assert.match(section, /-File/);
    assert.match(section, /-Json/);
    assert.match(section, /Fault 'fortnite-studio-components'/);
    assert.match(section, /Pass 'fortnite-studio-components'/);
    assert.match(section, /Note 'fortnite-studio-components'/);
    assert.match(section, /Caution 'fortnite-studio-components'/);
    assert.match(section, /get_skill\('fortnite-studio-components'\)/);
    assert.doesNotMatch(section, /-Command/);
    assert.doesNotMatch(section, /\b(Remove-Item|Set-Content|Out-File|Move-Item|Rename-Item|Stop-Process)\b/);

    for (const rel of [
      'skills/uefn-epic-update-troubleshooting/SKILL.md',
      'plugins/uefnmcp/skills/uefn-epic-update-troubleshooting/SKILL.md',
    ]) {
      const skill = read(rel);
      assert.ok(skill.split('\n').length < 30, rel);
      assert.match(skill, /get_skill\('fortnite-studio-components'\)/);
      assert.match(skill, /fortnite-studio-components/);
      assert.match(skill, /FORT-1152398/);
      assert.match(skill, /Failed to open descriptor file FortniteGame\.uproject/);
      assert.doesNotMatch(skill, /DesiredComponents/);
      assert.doesNotMatch(skill, /InstallComponents/);
    }
  });
});

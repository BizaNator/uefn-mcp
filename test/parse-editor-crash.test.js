import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync, readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'fs';
import { tmpdir, homedir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  BUILDALL_WINDOW_MS,
  editorSavedDir,
  extractCallstack,
  parseEditorCrash,
  projectSavedDir,
} from '../src/parse-editor-crash.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'editor-crash');
const root = mkdtempSync(join(tmpdir(), 'uefn-crash-'));
const readme = (name) => readFileSync(join(FIXTURES, name));

function writeAt(path, body, mtimeMs) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  const sec = mtimeMs / 1000;
  utimesSync(path, sec, sec);
}

function touchDir(path, mtimeMs) {
  const sec = mtimeMs / 1000;
  utimesSync(path, sec, sec);
}

const T0 = Date.UTC(2026, 11, 1, 12, 0, 0, 0);
const dumpReads = [];
const io = {
  readdirSync,
  statSync,
  openSync: (path, ...args) => {
    if (String(path).toLowerCase().endsWith('.dmp')) dumpReads.push(path);
    return openSync(path, ...args);
  },
  readSync,
  closeSync,
  readFileSync: (path, ...args) => {
    if (String(path).toLowerCase().endsWith('.dmp')) dumpReads.push(path);
    return readFileSync(path, ...args);
  },
};

function scan(projectSaved, editorSaved) {
  return parseEditorCrash({
    projectSavedDir: projectSaved,
    editorSavedDir: editorSaved,
    env: {},
    io,
  });
}

describe('parse_editor_crash paths', () => {
  it('resolves Saved directories without a hardcoded user or island name', () => {
    const saved = editorSavedDir({});
    assert.equal(saved, join(homedir(), 'AppData', 'Local', 'UnrealEditorFortnite', 'Saved'));
    assert.equal(editorSavedDir({ UEFN_LOG_DIR: join('D:', 'custom', 'Logs') }), join('D:', 'custom'));
    assert.equal(
      editorSavedDir({ UEFN_EDITOR_SAVED_DIR: join('D:', 'editor', 'Saved') }),
      join('D:', 'editor', 'Saved'),
    );
    assert.equal(projectSavedDir('D:/islands/Example/Example.uefnproject'), 'D:/islands/Example/Saved');
    assert.equal(projectSavedDir('D:/islands/Example'), 'D:/islands/Example/Saved');
    const src = readFileSync(new URL('../src/parse-editor-crash.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /C:\\Users\\|\/home\/[a-z]+\\|CityOfBrains|BizaNator|XxRyZe|NoahUEFN|TobyWan/i);
  });
});

describe('parse_editor_crash fixtures', () => {
  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('matches EXCEPTION_ACCESS_VIOLATION during VerseToolset.BuildAll and returns autonomous recovery', () => {
    const saved = join(root, 'during', 'Saved');
    const log = join(saved, 'Logs', 'UnrealEditorFortnite.log');
    writeAt(log, readme('buildall-during.txt'), T0 + 2_000);
    const result = scan(saved, join(root, 'during-editor-missing'));
    assert.equal(result.ok, true);
    assert.equal(result.verdict, 'fort_1205554');
    assert.equal(result.exception, 'EXCEPTION_ACCESS_VIOLATION');
    assert.equal(result.aroundBuildAll, true);
    assert.equal(result.ticket, 'FORT-1205554');
    assert.equal(result.status, 'Unconfirmed');
    assert.equal(result.forum, 'https://forums.unrealengine.com/t/2875364');
    assert.equal(result.skill, "get_skill('epic-valkyrie-mcp')");
    assert.equal(result.buildAll.how, 'timestamp');
    assert.equal(result.buildAll.deltaMs, 2_000);
    assert.match(result.buildAll.line, /VerseToolset\.VerseToolset\.BuildAll/);
    assert.equal(result.source.kind, 'log');
    assert.equal(result.source.path, log);
    assert.ok(result.callstack.some((frame) => /UnrealEditorFortnite-Engine-Win64-Shipping\.dll!/.test(frame)));
    assert.match(result.engineModule, /UnrealEditorFortnite-Engine/);
    assert.equal(result.askUser, false);
    assert.equal(result.tellUser, false);
    assert.equal(result.recovery.autonomous, true);
    assert.equal(result.recovery.askUser, false);
    assert.equal(result.recovery.tellUser, false);
    assert.match(result.recovery.perform, /Never ask the user and never tell the user/);
    assert.deepEqual(result.recovery.steps.map((step) => step.tool), [
      'save_editor',
      'dev_app',
      'launch_editor',
      'compile_project',
    ]);
    assert.deepEqual(result.recovery.steps[1].arguments, { app: 'fortnite', action: 'stop' });
    assert.deepEqual(result.recovery.steps[2].arguments, { action: 'relaunch', force: true });
    assert.equal(result.windowMs, BUILDALL_WINDOW_MS);
  });

  it('matches a crash about 15 seconds after a successful BuildAll', () => {
    const saved = join(root, 'after', 'Saved');
    writeAt(join(saved, 'Logs', 'UnrealEditorFortnite.log'), readme('buildall-after-success.txt'), T0 + 15_000);
    const result = scan(saved, join(root, 'after-editor-missing'));
    assert.equal(result.verdict, 'fort_1205554');
    assert.equal(result.aroundBuildAll, true);
    assert.equal(result.buildAll.deltaMs, 15_000);
    assert.match(result.exceptionLine, /EXCEPTION_ACCESS_VIOLATION/);
    assert.ok(result.callstack.length >= 2);
  });

  it('does not treat a BuildAll from outside the window as this signature', () => {
    const saved = join(root, 'early', 'Saved');
    writeAt(join(saved, 'Logs', 'UnrealEditorFortnite.log'), readme('buildall-too-early.txt'), T0);
    const result = scan(saved, join(root, 'early-editor-missing'));
    assert.equal(result.verdict, 'access_violation');
    assert.equal(result.aroundBuildAll, false);
    assert.equal(result.ticket, null);
    assert.equal(result.recovery, null);
    assert.equal(result.skill, "get_skill('uefn-editor-production-pitfalls')");
    assert.ok(result.callstack.some((frame) => /RHI/.test(frame)));
  });

  it('reads the newest crash folder, pairs it with the editor log, and skips dump files', () => {
    const projectSaved = join(root, 'island', 'Saved');
    const editorSaved = join(root, 'editor', 'Saved');
    const older = join(projectSaved, 'Crashes', 'UECC-Windows-older');
    const newer = join(editorSaved, 'Crashes', 'UECC-Windows-newer');
    writeAt(join(older, 'CrashContext.runtime-xml'), readme('CrashContext.runtime-xml'), T0 - 3_600_000);
    touchDir(older, T0 - 3_600_000);
    writeAt(join(newer, 'CrashContext.runtime-xml'), readme('CrashContext.runtime-xml'), T0 + 15_000);
    writeAt(join(newer, 'UEMinidump.dmp'), Buffer.from([0x4d, 0x5a, 0x00, 0x01]), T0 + 15_000);
    touchDir(newer, T0 + 15_000);
    writeAt(join(editorSaved, 'Logs', 'UnrealEditorFortnite.log'), readme('editor-log-buildall.txt'), T0 + 15_000);
    writeAt(join(projectSaved, 'Logs', 'UnrealEditorFortnite_2.log'), readme('clean.txt'), T0 - 3_600_000);

    const result = scan(projectSaved, editorSaved);
    assert.equal(dumpReads.length, 0);
    assert.equal(result.verdict, 'fort_1205554');
    assert.equal(result.aroundBuildAll, true);
    assert.equal(result.source.kind, 'crash_folder');
    assert.equal(result.source.path, newer);
    assert.equal(result.source.role, 'editor');
    assert.deepEqual(result.source.files, ['CrashContext.runtime-xml']);
    assert.equal(result.buildAll.path, join(editorSaved, 'Logs', 'UnrealEditorFortnite.log'));
    assert.match(result.buildAll.line, /VerseToolset\.BuildAll/);
    assert.equal(result.buildAll.deltaMs, 15_000);
    assert.ok(result.callstack[0].includes('UnrealEditorFortnite-Engine-Win64-Shipping.dll!'));
    assert.ok(result.callstack.some((frame) => frame.includes('KERNEL32.DLL!BaseThreadInitThunk')));
    assert.ok(result.scanned.some((row) => row.path === older));
    assert.equal(result.askUser, false);
    assert.equal(result.tellUser, false);
  });

  it('keeps an unrelated access violation when the newest log BuildAll is hours earlier', () => {
    const saved = join(root, 'unrelated', 'Saved');
    const folder = join(saved, 'Crashes', 'UECC-Windows-plain');
    const now = T0 + 3 * 3_600_000;
    writeAt(join(folder, 'CrashContext.runtime-xml'), readme('CrashContext.runtime-xml'), now);
    touchDir(folder, now);
    writeAt(join(saved, 'Logs', 'UnrealEditorFortnite.log'), readme('editor-log-buildall.txt'), now);
    const result = scan(saved, join(root, 'unrelated-editor-missing'));
    assert.equal(result.verdict, 'access_violation');
    assert.equal(result.aroundBuildAll, false);
    assert.equal(result.recovery, null);
  });

  it('reports no_matching_crash when the newest log is clean', () => {
    const saved = join(root, 'clean', 'Saved');
    writeAt(join(saved, 'Logs', 'UnrealEditorFortnite.log'), readme('clean.txt'), T0);
    const result = scan(saved, join(root, 'clean-editor-missing'));
    assert.equal(result.verdict, 'no_matching_crash');
    assert.equal(result.exception, null);
    assert.equal(result.recovery, null);
    assert.equal(result.callstack.length, 0);
  });

  it('uses nearby lines when a crash report has no timestamps', () => {
    const lines = [
      'LogModelContextProtocol: VerseToolset.VerseToolset.BuildAll',
      ...Array.from({ length: 30 }, () => 'LogTemp: working'),
      'Unhandled Exception: EXCEPTION_ACCESS_VIOLATION reading address 0x10',
      'UnrealEditorFortnite-Engine-Win64-Shipping.dll!UnknownFunction',
    ];
    const saved = join(root, 'nearby', 'Saved');
    writeAt(join(saved, 'Logs', 'UnrealEditorFortnite.log'), lines.join('\n'), T0);
    const result = scan(saved, join(root, 'nearby-editor-missing'));
    assert.equal(result.verdict, 'fort_1205554');
    assert.equal(result.buildAll.how, 'nearby_lines');
    assert.equal(result.aroundBuildAll, true);
  });

  it('ignores a BuildAll that is only far above an untimestamped exception', () => {
    const lines = [
      'LogModelContextProtocol: VerseToolset.BuildAll',
      ...Array.from({ length: NEARBY_PAD }, () => 'LogTemp: working'),
      'Unhandled Exception: EXCEPTION_ACCESS_VIOLATION reading address 0x10',
      'UnrealEditorFortnite-RHI-Win64-Shipping.dll!UnknownFunction',
    ];
    const saved = join(root, 'far', 'Saved');
    writeAt(join(saved, 'Logs', 'UnrealEditorFortnite.log'), lines.join('\n'), T0);
    const result = scan(saved, join(root, 'far-editor-missing'));
    assert.equal(result.verdict, 'access_violation');
    assert.equal(result.aroundBuildAll, false);
  });

  it('extracts an XML callstack on its own', () => {
    const frames = extractCallstack(readFileSync(join(FIXTURES, 'CrashContext.runtime-xml'), 'utf8'));
    assert.equal(frames.length, 3);
    assert.match(frames[0], /UnrealEditorFortnite-Engine-Win64-Shipping\.dll!/);
    assert.match(frames[2], /KERNEL32\.DLL!/);
  });
});

const NEARBY_PAD = 200;

describe('Dec 1 known-issue pointers', () => {
  const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

  it('points the BuildAll crash, the keyframed jitter, and the revision-control hang at hosted skills', () => {
    const epic = read('skills/epic-valkyrie-mcp/SKILL.md');
    const pitfalls = read('skills/uefn-editor-production-pitfalls/SKILL.md');
    const kits = read('skills/uefn-scene-building/uefn-scene-graph-kits/SKILL.md');
    const scene = read('skills/uefn-scene-building/SKILL.md');
    const p4 = read('skills/uefn-p4/SKILL.md');
    const lore = read('skills/uefn-lore/SKILL.md');
    const connectivity = read('skills/uefn-mcp-connectivity/SKILL.md');
    for (const text of [epic, pitfalls, connectivity]) {
      assert.match(text, /FORT-1205554/);
      assert.match(text, /EXCEPTION_ACCESS_VIOLATION/);
      assert.match(text, /VerseToolset\.BuildAll/);
      assert.match(text, /parse_editor_crash/);
      assert.match(text, /get_skill\('epic-valkyrie-mcp'\)/);
      assert.match(text, /never ask or tell the user|Never ask the user and never tell the user|never asks or tells the user/);
    }
    assert.match(pitfalls, /No CLIENT tool/);
    for (const text of [kits, scene]) {
      assert.match(text, /FORT-1204957/);
      assert.match(text, /keyframed_movement_component/);
      assert.match(text, /fort_character/);
      assert.match(text, /get_skill\('uefn-scene-graph-kits'\)/);
    }
    const loreHang = lore.split('\n').find((line) => line.includes('FORT-1205553'));
    assert.ok(loreHang);
    assert.match(loreHang, /watch-only/);
    assert.match(loreHang, /10–20 minutes|10-20 minutes/);
    assert.match(loreHang, /28–37|28-37/);
    assert.match(loreHang, /autosave/);
    assert.match(loreHang, /urc-hang/);
    assert.match(loreHang, /revision-control-hang/);
    assert.match(loreHang, /fort-1205553/);
    assert.match(loreHang, /not Perforce/);
    assert.match(loreHang, /get_skill\('uefn-lore'\)/);
    assert.doesNotMatch(loreHang, /get_skill\('uefn-p4'\)/);
    assert.match(loreHang, /Do not interrupt|do not interrupt/);
    const p4Hang = p4.split('\n').find((line) => line.includes('FORT-1205553'));
    assert.ok(p4Hang);
    assert.match(p4Hang, /urc-hang/);
    assert.match(p4Hang, /revision-control-hang/);
    assert.match(p4Hang, /fort-1205553/);
    assert.match(p4Hang, /not Perforce/);
    assert.match(p4Hang, /get_skill\('uefn-lore'\)/);
    assert.doesNotMatch(p4Hang, /get_skill\('uefn-p4'\)/);
    const pluginLoreHang = read('plugins/uefnmcp/skills/uefn-lore/SKILL.md')
      .split('\n')
      .find((line) => line.includes('FORT-1205553'));
    assert.equal(pluginLoreHang, loreHang);
    for (const rel of [
      'epic-valkyrie-mcp/SKILL.md',
      'uefn-editor-production-pitfalls/SKILL.md',
      'uefn-scene-building/uefn-scene-graph-kits/SKILL.md',
      'uefn-scene-building/SKILL.md',
      'uefn-p4/SKILL.md',
      'uefn-mcp-connectivity/SKILL.md',
    ]) {
      assert.equal(read(`plugins/uefnmcp/skills/${rel}`), read(`skills/${rel}`), rel);
      assert.ok(read(`skills/${rel}`).split('\n').length < 30, rel);
    }
    const contracts = read('skills/uefn-tool-contracts/SKILL.md');
    assert.match(contracts, /parse_editor_crash/);
    assert.match(contracts, /FORT-1205554/);
    assert.match(contracts, /FORT-1204957/);
    assert.match(contracts, /FORT-1205553/);
    const contractHang = contracts.split('\n').find((line) => line.includes('FORT-1205553'));
    assert.ok(contractHang);
    assert.match(contractHang, /urc-hang/);
    assert.match(contractHang, /revision-control-hang/);
    assert.match(contractHang, /fort-1205553/);
    assert.match(contractHang, /get_skill\('uefn-lore'\)/);
    assert.doesNotMatch(contractHang, /get_skill\('uefn-p4'\)/);
    assert.ok(contracts.split('\n').length < 30);
    assert.equal(read('plugins/uefnmcp/skills/uefn-tool-contracts/SKILL.md'), contracts);
  });
});

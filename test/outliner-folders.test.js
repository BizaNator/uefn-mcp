// Outliner folder guard. The editor is a Python mock of EditorActorSubsystem.
// This file does not run UEFN and does not claim a live-editor test.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OUTLINER_RESTORE_TOOL,
  buildRestoreOutlinerFolders,
  buildSnapshotOutlinerFolders,
  outlinerFolderWriteGate,
  prepareRestoreOutlinerFolders,
  resolveOutlinerSnapshotTarget,
} from '../src/outliner-folders.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const python = process.platform === 'win32' ? 'python' : 'python3';
const LEVEL = '/Game/Maps/PersistentLevel';
const TAKEN = '2026-11-11T14:34:00Z';

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function mockEditor({ actors, savedDir, level = LEVEL }) {
  const payload = JSON.stringify({ actors, savedDir, level });
  return `
import sys, types, json
_payload = json.loads(${JSON.stringify(payload)})
_tx_depth = 0
CALLS = []

class _Name:
    def __init__(self, value):
        self.value = "" if value is None else str(value)
    def __str__(self):
        return self.value

class _Actor:
    def __init__(self, spec):
        self.path = spec.get("id") or ""
        self.label = spec.get("label") or ""
        self.folder = spec.get("folderPath") or ""
        self.fail = bool(spec.get("fail"))
        self.sticky = bool(spec.get("sticky"))
        self.unreadable = bool(spec.get("unreadable"))
    def get_path_name(self):
        if self.unreadable:
            raise RuntimeError("no path")
        return self.path
    def get_actor_label(self):
        if self.unreadable:
            raise RuntimeError("no label")
        return self.label
    def get_folder_path(self):
        CALLS.append(("get", self.path, _tx_depth))
        return _Name(self.folder)
    def set_folder_path(self, name):
        CALLS.append(("set", self.path, str(name), _tx_depth))
        if _tx_depth < 1:
            raise RuntimeError("set_folder_path outside transaction")
        if self.fail:
            raise RuntimeError("folder rejected")
        if not self.sticky:
            self.folder = str(name)

class _Transaction:
    def __init__(self, label):
        self.label = label
    def __enter__(self):
        global _tx_depth
        _tx_depth += 1
        CALLS.append(("tx-enter", self.label, _tx_depth))
        return self
    def __exit__(self, exc_type, exc, tb):
        global _tx_depth
        _tx_depth -= 1
        CALLS.append(("tx-exit", self.label, _tx_depth))
        return False

class _World:
    def get_path_name(self):
        return _payload["level"]
    def get_name(self):
        return "PersistentLevel"

def _subsystem(cls):
    if cls is unreal.EditorActorSubsystem:
        return types.SimpleNamespace(get_all_level_actors=lambda: [_Actor(spec) for spec in _payload["actors"]])
    if cls is unreal.UnrealEditorSubsystem:
        return types.SimpleNamespace(get_editor_world=lambda: _World())
    raise AssertionError("unexpected subsystem")

unreal = types.ModuleType("unreal")
unreal.Name = _Name
unreal.EditorActorSubsystem = type("EditorActorSubsystem", (), {})
unreal.UnrealEditorSubsystem = type("UnrealEditorSubsystem", (), {})
unreal.get_editor_subsystem = _subsystem
unreal.ScopedEditorTransaction = _Transaction
unreal.EditorLevelLibrary = types.SimpleNamespace(get_editor_world=lambda: _World())
unreal.Paths = types.SimpleNamespace(project_saved_dir=lambda: _payload["savedDir"])
unreal.EditorAssetLibrary = types.SimpleNamespace(save_asset=lambda *a, **k: (_ for _ in ()).throw(AssertionError("save_asset")))
unreal.SystemLibrary = types.SimpleNamespace(get_engine_version=lambda: "6.0.0-1+++Fortnite+Release-43.10-CL-1")  # a 43.x editor
sys.modules["unreal"] = unreal
`;
}

function runSnippet(code, options) {
  const script = `${mockEditor(options)}\n${code}\nprint("CALLS:" + json.dumps(CALLS))\nprint("RESULT:" + json.dumps(RESULT))\n`;
  const run = spawnSync(python, ['-B', '-c', script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const callsLine = run.stdout.split('\n').find((line) => line.startsWith('CALLS:'));
  const resultLine = run.stdout.split('\n').find((line) => line.startsWith('RESULT:'));
  assert.ok(callsLine && resultLine, run.stdout);
  return {
    calls: JSON.parse(callsLine.slice('CALLS:'.length)),
    result: JSON.parse(resultLine.slice('RESULT:'.length)),
  };
}

function assertNoMutationApis(source) {
  for (const banned of [
    'destroy_actor',
    'spawn_actor',
    'save_packages',
    'save_dirty',
    'save_current_level',
    'delete_actor',
    'EditorLoadingAndSavingUtils',
  ]) {
    assert.equal(source.includes(banned), false, banned);
  }
}

const HEALTHY = [
  { id: `${LEVEL}.PersistentLevel.Button_0`, label: 'Button_0', folderPath: 'Rooms/Entry' },
  { id: `${LEVEL}.PersistentLevel.Light_1`, label: 'Light_1', folderPath: 'Rooms/Entry/Lights' },
  { id: `${LEVEL}.PersistentLevel.Spawn_2`, label: 'Spawn_2', folderPath: '' },
];

describe('outliner folder snapshot paths', () => {
  it('defaults to the project Saved directory and lets outDir or outPath override', () => {
    const project = resolveOutlinerSnapshotTarget({
      takenAt: TAKEN,
      env: { UEFN_PROJECT_PATH: join('island') },
    });
    assert.equal(project.source, 'project');
    assert.equal(project.filePath, join('island', 'Saved', 'OutlinerFolders', 'outliner-folders-20261111T143400Z.json'));

    const dir = resolveOutlinerSnapshotTarget({
      outDir: join('custom', 'snaps'),
      takenAt: TAKEN,
      env: { UEFN_PROJECT_PATH: join('island') },
    });
    assert.equal(dir.filePath, join('custom', 'snaps', 'outliner-folders-20261111T143400Z.json'));

    const envDir = resolveOutlinerSnapshotTarget({
      takenAt: TAKEN,
      env: { UEFN_OUTLINER_SNAPSHOT_DIR: join('from', 'env'), UEFN_PROJECT_PATH: join('island') },
    });
    assert.equal(envDir.source, 'outDir');
    assert.equal(envDir.filePath, join('from', 'env', 'outliner-folders-20261111T143400Z.json'));

    const file = resolveOutlinerSnapshotTarget({
      outPath: join('exact', 'folders.json'),
      outDir: join('ignored'),
      takenAt: TAKEN,
      env: { UEFN_PROJECT_PATH: join('island') },
    });
    assert.equal(file.source, 'outPath');
    assert.equal(file.filePath, join('exact', 'folders.json'));

    const editor = resolveOutlinerSnapshotTarget({ takenAt: TAKEN, env: {} });
    assert.equal(editor.source, 'editor');
    assert.equal(editor.filePath, '');
  });
});

describe('snapshot_outliner_folders against a mocked editor', () => {
  it('writes level, takenAt, and actor folder rows and returns the path and counts', () => {
    const root = mkdtempSync(join(tmpdir(), 'outliner-folders-'));
    try {
      const code = buildSnapshotOutlinerFolders({
        outDir: root,
        takenAt: TAKEN,
      }, {});
      assert.match(code, /EditorActorSubsystem/);
      assert.match(code, /get_all_level_actors/);
      assert.match(code, /get_folder_path/);
      assertNoMutationApis(code);
      const actors = [
        ...HEALTHY,
        { id: '', label: 'Broken', unreadable: true },
      ];
      const { calls, result } = runSnippet(code, { actors, savedDir: join(root, 'Saved') });
      assert.equal(calls.some((call) => call[0] === 'set' || call[0] === 'tx-enter'), false);
      assert.equal(result.level, LEVEL);
      assert.equal(result.takenAt, TAKEN);
      assert.equal(result.counts.actors, 3);
      assert.equal(result.counts.withFolder, 2);
      assert.equal(result.counts.atRoot, 1);
      assert.equal(result.counts.unreadable, 1);
      const doc = JSON.parse(readFileSync(result.path, 'utf8'));
      assert.deepEqual(Object.keys(doc), ['level', 'takenAt', 'actors']);
      assert.equal(doc.level, LEVEL);
      assert.equal(doc.takenAt, TAKEN);
      assert.equal(doc.actors.length, 3);
      assert.deepEqual(Object.keys(doc.actors[0]), ['id', 'label', 'folderPath']);
      assert.equal(doc.actors[0].folderPath, 'Rooms/Entry');
      assert.equal(doc.actors[2].folderPath, '');
      assert.equal(result.path, join(root, 'outliner-folders-20261111T143400Z.json'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses the editor project Saved directory when no project path is configured', () => {
    const root = mkdtempSync(join(tmpdir(), 'outliner-saved-'));
    try {
      const saved = join(root, 'Saved');
      const code = buildSnapshotOutlinerFolders({ takenAt: TAKEN }, {});
      const { result } = runSnippet(code, { actors: HEALTHY, savedDir: saved });
      assert.equal(result.path, join(saved, 'OutlinerFolders', 'outliner-folders-20261111T143400Z.json'));
      assert.equal(result.counts.actors, 3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('restore_outliner_folders against a mocked editor', () => {
  function snapshotFile(root, actors, level = LEVEL) {
    const file = join(root, 'folders.json');
    const code = buildSnapshotOutlinerFolders({ outPath: file, takenAt: TAKEN }, {});
    const shot = runSnippet(code, { actors, savedDir: root, level });
    assert.equal(shot.result.path, file);
    return file;
  }

  it('dryRun defaults to true and reports moves without calling set_folder_path', () => {
    const root = mkdtempSync(join(tmpdir(), 'outliner-dry-'));
    try {
      const file = snapshotFile(root, HEALTHY);
      const flat = HEALTHY.map((actor) => ({ ...actor, folderPath: '' }));
      const prepared = prepareRestoreOutlinerFolders({ snapshotPath: file });
      assert.equal(prepared.dryRun, true);
      assert.equal(prepared.refused, false);
      assert.equal(prepared.autonomy.confirm, false);
      assert.match(prepared.code, /_dry = True/);
      assert.match(prepared.code, /ScopedEditorTransaction/);
      assert.match(prepared.code, /set_folder_path/);
      assertNoMutationApis(prepared.code);
      const { calls, result } = runSnippet(prepared.code, { actors: flat, savedDir: root });
      assert.equal(calls.some((call) => call[0] === 'set' || call[0] === 'tx-enter'), false);
      assert.equal(result.dryRun, true);
      assert.equal(result.counts.wouldMove, 2);
      assert.equal(result.counts.alreadyCorrect, 1);
      assert.equal(result.counts.missing, 0);
      assert.equal(result.counts.failures, 0);
      assert.equal(result.counts.moved, 0);
      assert.deepEqual(result.wouldMove.map((row) => row.to).sort(), ['Rooms/Entry', 'Rooms/Entry/Lights']);
      assert.equal(result.alreadyCorrect[0].id, HEALTHY[2].id);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('re-applies folder paths inside one undo transaction, then re-reads', () => {
    const root = mkdtempSync(join(tmpdir(), 'outliner-write-'));
    try {
      const file = snapshotFile(root, HEALTHY);
      const flat = [
        { ...HEALTHY[0], folderPath: '' },
        { ...HEALTHY[1], folderPath: 'Rooms/Entry/Lights' },
        { ...HEALTHY[2], folderPath: 'Somewhere/Else' },
      ];
      const prepared = prepareRestoreOutlinerFolders(
        { snapshotPath: file, dryRun: false },
        { UEFN_MCP_AUTONOMY_DESTRUCTIVE: 'confirm' },
      );
      assert.equal(prepared.refused, false);
      assert.equal(prepared.autonomy.allow, true);
      assert.equal(prepared.autonomy.confirm, false);
      assert.match(prepared.code, /_dry = False/);
      const { calls, result } = runSnippet(prepared.code, { actors: flat, savedDir: root });
      const enter = calls.findIndex((call) => call[0] === 'tx-enter');
      const exit = calls.findIndex((call) => call[0] === 'tx-exit');
      const sets = calls.filter((call) => call[0] === 'set');
      assert.equal(calls.filter((call) => call[0] === 'tx-enter').length, 1);
      assert.equal(calls[enter][1], 'restore_outliner_folders');
      assert.ok(enter >= 0 && exit > enter);
      assert.equal(sets.length, 2);
      assert.ok(sets.every((call) => call[3] === 1));
      assert.ok(sets.every((call) => calls.indexOf(call) > enter && calls.indexOf(call) < exit));
      const reread = calls.filter((call, index) => call[0] === 'get' && index > exit);
      assert.ok(reread.length >= 2);
      assert.ok(reread.every((call) => call[2] === 0));
      assert.equal(result.dryRun, false);
      assert.equal(result.counts.moved, 2);
      assert.equal(result.counts.alreadyCorrect, 1);
      assert.equal(result.counts.missing, 0);
      assert.equal(result.counts.failures, 0);
      assert.equal(result.moved.find((row) => row.id === HEALTHY[0].id).folderPath, 'Rooms/Entry');
      assert.equal(result.moved.find((row) => row.id === HEALTHY[2].id).folderPath, '');
      assert.equal(result.alreadyCorrect[0].id, HEALTHY[1].id);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports missing actors, set failures, and a re-read that did not stick', () => {
    const root = mkdtempSync(join(tmpdir(), 'outliner-fail-'));
    try {
      const file = snapshotFile(root, HEALTHY);
      const live = [
        { ...HEALTHY[0], folderPath: '', fail: true },
        { ...HEALTHY[1], folderPath: '', sticky: true },
      ];
      const prepared = prepareRestoreOutlinerFolders({ snapshotPath: file, dryRun: false });
      const { result } = runSnippet(prepared.code, { actors: live, savedDir: root });
      assert.equal(result.counts.moved, 0);
      assert.equal(result.counts.missing, 1);
      assert.equal(result.missing[0].id, HEALTHY[2].id);
      assert.equal(result.counts.failures, 2);
      assert.match(result.failures.find((row) => row.id === HEALTHY[0].id).error, /folder rejected/);
      assert.match(result.failures.find((row) => row.id === HEALTHY[1].id).error, /did not match after re-read/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('matches a unique label when the path name changed and does not guess twins', () => {
    const root = mkdtempSync(join(tmpdir(), 'outliner-label-'));
    try {
      const file = snapshotFile(root, HEALTHY);
      const movedId = `${LEVEL}.PersistentLevel.Button_9`;
      const live = [
        { id: movedId, label: 'Button_0', folderPath: '' },
        { id: `${LEVEL}.PersistentLevel.Twin_A`, label: 'Light_1', folderPath: '' },
        { id: `${LEVEL}.PersistentLevel.Twin_B`, label: 'Light_1', folderPath: '' },
        { ...HEALTHY[2] },
      ];
      const prepared = prepareRestoreOutlinerFolders({ snapshotPath: file, dryRun: false });
      const { calls, result } = runSnippet(prepared.code, { actors: live, savedDir: root });
      assert.equal(result.counts.moved, 1);
      assert.equal(result.moved[0].id, movedId);
      assert.equal(result.moved[0].matchedBy, 'label');
      assert.equal(result.moved[0].folderPath, 'Rooms/Entry');
      assert.equal(result.counts.failures, 1);
      assert.match(result.failures[0].error, /more than one live actor/);
      assert.equal(calls.filter((call) => call[0] === 'set').length, 1);
      assert.equal(calls.find((call) => call[0] === 'set')[1], movedId);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a metadata snapshot and a missing path without writing', () => {
    const root = mkdtempSync(join(tmpdir(), 'outliner-bad-'));
    try {
      const file = join(root, 'meta.json');
      writeFileSync(file, JSON.stringify({
        actors: [{ label: 'Button_0', path: HEALTHY[0].id, folder: 'Rooms/Entry', tags: [] }],
      }));
      const prepared = prepareRestoreOutlinerFolders({ snapshotPath: file, dryRun: false });
      const { calls, result } = runSnippet(prepared.code, { actors: HEALTHY, savedDir: root });
      assert.match(result.error, /folderPath/);
      assert.equal(calls.some((call) => call[0] === 'set'), false);
      const missing = prepareRestoreOutlinerFolders({ dryRun: false });
      assert.equal(missing.refused, true);
      assert.match(missing.error, /snapshotPath/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('restore autonomy', () => {
  it('does not ask for confirmation, and still honors a destructive-native gate when one applies', () => {
    const allowed = outlinerFolderWriteGate({ UEFN_MCP_AUTONOMY_DESTRUCTIVE: 'confirm' });
    assert.equal(allowed.allow, true);
    assert.equal(allowed.confirm, false);
    const blocked = outlinerFolderWriteGate({ UEFN_MCP_AUTONOMY_DESTRUCTIVE: 'confirm' }, 'TakeSnapshot');
    assert.equal(blocked.allow, false);
    assert.equal(blocked.confirm, true);
    assert.equal(blocked.gate, 'destructive_native');
    const refused = prepareRestoreOutlinerFolders(
      { snapshotPath: join('snaps', 'folders.json'), dryRun: false },
      { UEFN_MCP_AUTONOMY_DESTRUCTIVE: 'confirm' },
      'TakeSnapshot',
    );
    assert.equal(refused.refused, true);
    assert.equal(refused.code, undefined);
    assert.equal(OUTLINER_RESTORE_TOOL, 'restore_outliner_folders');
    const open = outlinerFolderWriteGate({ UEFN_MCP_AUTONOMY_DESTRUCTIVE: 'autonomous' }, 'TakeSnapshot');
    assert.equal(open.allow, true);
  });
});

describe('outliner folder tool routing and pointers', () => {
  it('registers both CLIENT tools on the scene toolset and in smoke', () => {
    const server = read('src/server.js');
    const toolsets = read('src/toolsets.js');
    const smoke = read('scripts/smoke.js');
    assert.match(server, /server\.tool\(\s*'snapshot_outliner_folders'/);
    assert.match(server, /server\.tool\(\s*'restore_outliner_folders'/);
    assert.match(server, /dryRun defaults true/);
    assert.match(server, /ScopedEditorTransaction/);
    assert.match(toolsets, /'snapshot_outliner_folders'/);
    assert.match(toolsets, /'restore_outliner_folders'/);
    assert.match(smoke, /'snapshot_outliner_folders'/);
    assert.match(smoke, /'restore_outliner_folders'/);
    assert.equal(server.includes("server.tool(\n  'snapshot_outliner_folders'"), true);
  });

  it('points the tool index and level/editor skill stubs at the hosted guidance', () => {
    const readme = read('README.md');
    const contracts = read('skills/uefn-tool-contracts/SKILL.md');
    const level = read('skills/uefn-level-scripting/SKILL.md');
    const pitfalls = read('skills/uefn-editor-production-pitfalls/SKILL.md');
    const readmeRow = readme.split('\n').find((line) => line.includes('snapshot_outliner_folders'));
    assert.ok(readmeRow);
    for (const text of [readmeRow, contracts, level, pitfalls]) {
      assert.match(text, /snapshot_outliner_folders/);
      assert.match(text, /restore_outliner_folders/);
      assert.match(text, /FORT-1190867/);
      assert.match(text, /outliner-folders/);
      assert.match(text, /get_skill\('uefn-level-scripting'\)/);
      assert.match(text, /get_skill\('uefn-editor-production-pitfalls'\)/);
      assert.match(text, /hosted outliner folder-loss guidance/);
      assert.doesNotMatch(text, /CityOfBrains|CCA|GameDev|\\\\Users\\\\/);
    }
    assert.match(pitfalls, /No CLIENT tool/);
    assert.ok(contracts.split('\n').length < 30);
    assert.ok(level.split('\n').length < 30);
    assert.ok(pitfalls.split('\n').length < 30);
    assert.equal(
      read('plugins/uefnmcp/skills/uefn-level-scripting/SKILL.md'),
      level,
    );
    assert.equal(
      read('plugins/uefnmcp/skills/uefn-editor-production-pitfalls/SKILL.md'),
      pitfalls,
    );
    assert.equal(
      read('plugins/uefnmcp/skills/uefn-tool-contracts/SKILL.md'),
      contracts,
    );
  });
});

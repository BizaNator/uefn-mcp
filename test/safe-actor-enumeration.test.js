// FORT-1209377: UEFN 44.00 crashes (access violation 0x28) when editor Python
// enumerates every actor of a large level. The editor is a Python mock whose
// whole-level calls hard-exit the process, so a pass proves they are never made
// on 44.x. This does not run UEFN and does not claim a live-editor test.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildListLevelActors, buildGetActorDetails } from '../src/editor-tools.js';
import { buildGetLevelInfo } from '../src/get-level-info.js';
import { withEditorPrelude } from '../src/editor-prelude.js';
import { safeActorsPython, actorEnumMode } from '../src/safe-actors.js';
import { buildSnapshotOutlinerFolders } from '../src/outliner-folders.js';
import { buildConvertMeshToVcol } from '../src/vcol-convert.js';
import { buildEditorSurveyPython } from '../src/verse-graph/bootstrap.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const python = process.platform === 'win32' ? 'python' : 'python3';
const BUILD_44 = '6.0.0-61084164+++Fortnite+Release-44.00-CL-61084164';
const BUILD_43 = '6.0.0-60803671+++Fortnite+Release-43.11-CL-60803671';

function mockEditor({ build, selected = [] }) {
  return `
import sys, os, types, json
CALLS = []
CRASH = ${build === BUILD_43 ? 'False' : 'True'}

class Actor:
    def __init__(self, path, label):
        self.path, self.label = path, label
    def get_path_name(self): return self.path
    def get_actor_label(self): return self.label
    def get_name(self): return self.path.rsplit('.', 1)[-1]
    def get_class(self): return types.SimpleNamespace(_cls=type(self), get_name=lambda: type(self).__name__, get_path_name=lambda: '/Script/Mock.' + type(self).__name__)
class StaticMeshActor(Actor): pass
class EntityProxyActor(Actor): pass
class Device_Button_C(Actor): pass
class Unregistered_C(Actor): pass

LEVEL = [
    StaticMeshActor('/Proj/Maps/L.L:PersistentLevel.Mesh_1', 'Mesh_1'),
    EntityProxyActor('/Proj/Maps/L.L:PersistentLevel.Proxy_1', 'Proxy_1'),
    Device_Button_C('/Proj/Maps/L.L:PersistentLevel.Button_1', 'Button_1'),
    Device_Button_C('/Proj/Maps/L.L:PersistentLevel.TRASH_Button_2', 'Button_2'),
    Unregistered_C('/Proj/Maps/L.L:PersistentLevel.Odd_1', 'Odd_1'),
]
SELECTED = [a for a in LEVEL if a.label in ${JSON.stringify(selected)}]

def _exit(code, name):
    os.write(2, ("FORBIDDEN CALL " + name + "\\n").encode())
    os._exit(code)

class _EASCls:
    def get_all_level_actors(self):
        CALLS.append('get_all_level_actors')
        if CRASH: _exit(78, 'get_all_level_actors')
        return [a for a in LEVEL if not isinstance(a, EntityProxyActor)]
    def get_selected_level_actors(self): return list(SELECTED)

class _World:
    def get_outermost(self): return types.SimpleNamespace(get_name=lambda: '/Proj/Maps/L')
    def get_name(self): return 'L'
    def get_path_name(self): return '/Proj/Maps/L.L'

class _Asset:
    def __init__(self, pkg, name):
        self.asset_class_path = types.SimpleNamespace(package_name=pkg, asset_name=name)

class _Registry:
    def get_assets_by_path(self, path, recursive=True, include_only_on_disk_assets=False):
        CALLS.append('registry:' + path)
        return [_Asset('/Game/Devices/Device_Button', 'Device_Button_C')] * 3

def _statics(world, cls):
    cls = getattr(cls, '_cls', cls)
    CALLS.append('of_class:' + cls.__name__)
    if cls is Actor and CRASH: _exit(77, 'get_all_actors_of_class(Actor)')
    return [a for a in LEVEL if isinstance(a, cls)]

unreal = types.ModuleType('unreal')
unreal.Actor = Actor
unreal.StaticMeshActor = StaticMeshActor
unreal.EntityProxyActor = EntityProxyActor
unreal.EditorActorSubsystem = type('EAS', (), {})
unreal.UnrealEditorSubsystem = type('UES', (), {})
_world = _World()
unreal.get_editor_subsystem = lambda cls: _EASCls() if cls is unreal.EditorActorSubsystem else types.SimpleNamespace(get_editor_world=lambda: _world)
unreal.EditorLevelLibrary = types.SimpleNamespace(get_editor_world=lambda: _world)
unreal.GameplayStatics = types.SimpleNamespace(get_all_actors_of_class=_statics)
unreal.AssetRegistryHelpers = types.SimpleNamespace(get_asset_registry=lambda: _Registry())
unreal.load_class = lambda outer, path: {'/Game/Devices/Device_Button.Device_Button_C': Device_Button_C}.get(path)
unreal.find_object = lambda outer, path: next((a for a in LEVEL if a.path == path), None)
unreal.SystemLibrary = types.SimpleNamespace(get_engine_version=lambda: ${JSON.stringify(build)})
unreal.Paths = types.SimpleNamespace(project_saved_dir=lambda: '/tmp')
sys.modules['unreal'] = unreal
`;
}

function run(code, options) {
  const script = `${mockEditor(options)}\n${code}\nprint("CALLS:" + json.dumps(CALLS))\nprint("RESULT:" + json.dumps(RESULT))\n`;
  const out = spawnSync(python, ['-B', '-c', script], { encoding: 'utf8' });
  assert.equal(out.status, 0, `${out.stderr || out.stdout}`);
  const get = (tag) => JSON.parse(out.stdout.split('\n').find((l) => l.startsWith(tag)).slice(tag.length));
  return { calls: get('CALLS:'), result: get('RESULT:') };
}

describe('level actor listing on UEFN 44.00 (FORT-1209377)', () => {
  it('never calls get_all_level_actors or get_all_actors_of_class(Actor)', () => {
    const { calls, result } = run(buildListLevelActors({}), { build: BUILD_44 });
    assert.equal(calls.includes('get_all_level_actors'), false);
    assert.equal(calls.includes('of_class:Actor'), false);
    assert.ok(calls.includes('of_class:EntityProxyActor'));
    assert.ok(calls.includes('registry:/Proj/__ExternalActors__'));
    const labels = result.actors.map((a) => a.label).sort();
    // Scene Graph proxies, seeded classes and the external-actor asset class are found;
    // the TRASH_ leftover is dropped; an unregistered class is the documented gap.
    assert.deepEqual(labels, ['Button_1', 'Mesh_1', 'Proxy_1']);
  });

  it('adds the current selection so a missed class can still be reached', () => {
    const { result } = run(buildListLevelActors({}), { build: BUILD_44, selected: ['Odd_1'] });
    assert.ok(result.actors.some((a) => a.label === 'Odd_1'));
  });

  it('reports how it enumerated in get_level_info', () => {
    const { result } = run(buildGetLevelInfo(), { build: BUILD_44 });
    assert.equal(result.actor_count, 3);
    assert.equal(result.actor_enumeration.mode, 'classwise');
    assert.equal(result.actor_enumeration.build, '44.00');
    assert.match(result.actor_enumeration.note, /FORT-1209377/);
  });

  it('treats an unreadable build as affected', () => {
    const { calls } = run(buildListLevelActors({}), { build: 'unknown' });
    assert.equal(calls.includes('get_all_level_actors'), false);
  });

  it('keeps the original enumeration on 43.x', () => {
    const { calls, result } = run(buildListLevelActors({}), { build: BUILD_43 });
    assert.ok(calls.includes('get_all_level_actors'));
    assert.ok(calls.includes('of_class:Actor'));
    assert.equal(result.actors.length, 4); // incl. the Scene Graph proxy; TRASH_ dropped
  });

  it('honours UEFN_MCP_ACTOR_ENUM in both directions', () => {
    assert.equal(actorEnumMode({ UEFN_MCP_ACTOR_ENUM: 'LEGACY' }), 'legacy');
    assert.equal(actorEnumMode({ UEFN_MCP_ACTOR_ENUM: 'bogus' }), 'auto');
    assert.match(safeActorsPython({ UEFN_MCP_ACTOR_ENUM: 'legacy' }), /^_UEFN_ACTOR_ENUM_MODE = "legacy"/m);
    assert.match(safeActorsPython({ UEFN_MCP_ACTOR_ENUM: 'classwise' }), /^_UEFN_ACTOR_ENUM_MODE = "classwise"/m);
  });

  it('resolves an actor by object path with no enumeration at all', () => {
    const id = '/Proj/Maps/L.L:PersistentLevel.Odd_1';
    const { calls, result } = run(withEditorPrelude(`RESULT = {"found": _find_actor(${JSON.stringify(id)}).get_actor_label()}`), { build: BUILD_44 });
    assert.equal(result.found, 'Odd_1');
    assert.deepEqual(calls.filter((c) => c.startsWith('of_class') || c === 'get_all_level_actors'), []);
  });
});

describe('other tools that listed every actor', () => {
  it('outliner snapshot, vcol convert and the Verse survey use the safe helper', () => {
    for (const code of [
      buildSnapshotOutlinerFolders({ outPath: '/tmp/x.json' }),
      buildConvertMeshToVcol({ meshPath: '/Game/M', dryRun: true }),
      buildEditorSurveyPython([]),
    ]) {
      assert.match(code, /def _uefn_level_actors\(/);
      assert.equal(code.replace(safeActorsPython(), '').includes('get_all_level_actors()'), false);
    }
  });

  it('no source file calls a whole-level enumeration outside the helper', () => {
    const files = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === 'data') continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(js|mjs|py|ps1)$/.test(name)) files.push(full);
      }
    };
    walk(join(ROOT, 'src'));
    walk(join(ROOT, 'client'));
    const offenders = [];
    for (const file of files) {
      const rel = relative(ROOT, file).replaceAll('\\', '/');
      if (rel === 'client/uefn_safe_actors.py' || /test_/.test(rel)) continue;
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(#|\/\/|\*|\/\*)/.test(line)) return;
        if (/get_all_level_actors\s*\(|get_all_actors_of_class\s*\(\s*\w+\s*,\s*(unreal\.)?Actor\s*\)/.test(line)) {
          offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
        }
      });
    }
    assert.deepEqual(offenders, []);
  });
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import {
  buildBindVerseEditableReferenceArray,
  isArrayItemWrapperClass,
} from '../src/verse-editable-tools.js';

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const devicePath = '/Island/Island.Island:PersistentLevel.VerseDevice_C_Closure';
const COMP = devicePath + '.Verse-Scripts-RideSystem-carnival_closure_device_0';
const PROP_BP = '/Island/Props/CP_Butterflies.CP_Butterflies_C';
const ITEM = '/VerseDevices/_Verse/VNI/VerseDevices.Devices_creative_prop';
const props = [0, 1, 2].map((i) => `/Island/Island.Island:PersistentLevel.CP_Butterflies_C_${i}`);

// Executes the real generated code against fake editor objects. The fake DeviceToolset
// mirrors the live behaviour measured 2026-10-30: SetDeviceProperty accepts only
// WRAPPER paths (actor paths leave the array empty).
const harness = String.raw`
import sys, json, types
item_class, initial, source = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3]
calls = []
objs = {}
class Object:
    def __init__(self, path, cls, outer=None):
        self.path, self.cls, self.outer = path, cls, outer
        objs[path] = self
    def get_path_name(self): return self.path
    def get_class(self): return Object(self.cls, '/Script/CoreUObject.Class')
    def get_outer(self): return self.outer
    def modify(self): calls.append('modify')
class Actor(Object):
    def get_actor_label(self): return self.path.rsplit('.', 1)[-1]
    def get_world(self): return world
class Wrapper(Object):
    saved = None
    def get_editor_property(self, name):
        assert name == 'savedActor'
        return self.saved
    def set_editor_property(self, name, value):
        assert name == 'savedActor'
        self.saved = value
world = Object('/Island/Island.Island', '/Script/Engine.World')
pad = Actor(${JSON.stringify(devicePath)}, '/CRD_VerseDevices/VerseDevice.VerseDevice_C')
comp = Object(${JSON.stringify(COMP)}, '/Island/_Verse.Verse-Scripts-RideSystem-carnival_closure_device', pad)
loader = Wrapper(comp.path + '.__verse_0x1_Loader', '/CRD_CinematicSequence/_Verse.cinematic_sequence_device', comp)
targets = [Actor(p, ${JSON.stringify(PROP_BP)}) for p in ${JSON.stringify(props)}]
other = Actor('/Island/Island.Island:PersistentLevel.Light_1', '/Script/Engine.PointLight')
array = []
for i, p in enumerate(initial):
    w = Wrapper(comp.path + '.Old_%02d' % i, item_class, comp); w.saved = objs[p]; array.append(w.path)

fake = types.ModuleType('unreal')
fake.Actor = Actor
for name in ('EditorActorSubsystem', 'UnrealEditorSubsystem', 'LevelEditorSubsystem'):
    setattr(fake, name, type(name, (), {}))
class Subsystem:
    def get_all_level_actors(self): return [pad, other] + targets
    def get_editor_world(self): return world
    def save_current_level(self):
        calls.append('save'); return True
fake.get_editor_subsystem = lambda cls: Subsystem()
fake.find_object = lambda outer, path: objs.get(path)
fake.load_class = lambda outer, path: Object(path, '/Script/CoreUObject.Class')
def new_object(type=None, outer=None, name=None):
    calls.append('new_object')
    return Wrapper(outer.path + '.' + name, type.path, outer)
fake.new_object = new_object
class SystemLibrary:
    @staticmethod
    def is_object_of_soft_class(obj, cls): return obj.cls == cls.path
fake.SystemLibrary = SystemLibrary
class Transaction:
    def __init__(self, name): pass
    def __enter__(self): calls.append('transaction')
    def __exit__(self, *a): return False
fake.ScopedEditorTransaction = Transaction
class Tool:
    def call_method(self, name, args):
        global array
        if name == 'ListDeviceProperties':
            return json.dumps({'loader': {'type': 'object', 'title': '/CRD_CinematicSequence/_Verse.cinematic_sequence_device'},
                               'hideOnClose': {'type': 'array', 'items': {'type': 'object', 'title': item_class}},
                               'closeCue': {}})
        if name == 'GetDeviceProperties':
            f = args[1][0]
            if f == 'loader': return json.dumps({'loader': {'refPath': loader.path}})
            return json.dumps({f: [{'refPath': p} for p in array]})
        if name == 'SetDeviceProperty':
            calls.append('set_array')
            vals = json.loads(args[2])
            array = [v for v in vals if isinstance(objs.get(v), Wrapper)]   # actor paths are dropped, like live
            return None
        raise AssertionError(name)
class DeviceToolset:
    @staticmethod
    def get_default_object(): return Tool()
fake.DeviceToolset = DeviceToolset
if not hasattr(fake, 'SystemLibrary'): fake.SystemLibrary = types.SimpleNamespace()
fake.SystemLibrary.get_engine_version = staticmethod(lambda: '6.0.0-1+++Fortnite+Release-43.10-CL-1')  # a 43.x editor: original enumeration
sys.modules['unreal'] = fake
ns = {}
try:
    exec(compile(source, '<real-bind-array>', 'exec'), ns)
    print(json.dumps({'result': ns['RESULT'], 'calls': calls}))
except Exception as exc:
    print(json.dumps({'error': str(exc), 'calls': calls}))
`;

function run(opts = {}, { itemClass = ITEM, initial = [] } = {}) {
  const code = buildBindVerseEditableReferenceArray({
    devicePath, field: 'hideOnClose', targetPaths: props, expectedTargetClass: PROP_BP, ...opts,
  });
  const r = spawnSync(python, ['-B', '-c', harness, itemClass, JSON.stringify(initial), code], { encoding: 'utf8', timeout: 10_000 });
  assert.ifError(r.error);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

describe('array item wrapper classes', () => {
  it('accepts native device roots and Epic VNI wrappers, rejects project classes', () => {
    for (const ok of [ITEM, '/CreativeCoreDevices/_Verse.trigger_device', '/CRD_Switch/_Verse.switch_device'])
      assert.equal(isArrayItemWrapperClass(ok), true, ok);
    for (const bad of ['/Island/_Verse.Verse-Scripts-X-y', '/Script/Engine.Actor', '', null])
      assert.equal(isArrayItemWrapperClass(bad), false, String(bad));
  });
});

describe('bindVerseEditableReferenceArray', () => {
  it('fills an empty array with wrapper paths and verifies every entry', () => {
    const out = run();
    assert.equal(out.error, undefined, out.error);
    assert.deepEqual(out.result.targets_after, props);
    assert.equal(out.result.verified_by_readback, true);
    assert.equal(out.result.level_saved, true);
    assert.equal(out.result.component, COMP);
    assert.equal(out.result.wrappers_created.length, 3);
    assert.deepEqual(out.calls, ['transaction', 'modify', 'modify', 'new_object', 'new_object', 'new_object', 'set_array', 'save']);
  });

  it('is idempotent when the array already holds the targets', () => {
    const out = run({}, { initial: props });
    assert.equal(out.error, undefined, out.error);
    assert.equal(out.result.already_bound, true);
    assert.equal(out.result.wrote, false);
    assert.equal(out.result.level_saved, null);
    assert.deepEqual(out.calls, []);
  });

  it('refuses to replace a different non-empty array without force, appends with append', () => {
    const refused = run({ targetPaths: props.slice(1) }, { initial: props.slice(0, 1) });
    assert.match(refused.error, /already holds 1 entries/);
    assert.deepEqual(refused.calls, []);
    const dry = run({ targetPaths: props.slice(1), dryRun: true }, { initial: props.slice(0, 1) });
    assert.match(dry.error, /already holds 1 entries/);
    assert.deepEqual(dry.calls, []);
    const appended = run({ targetPaths: props.slice(1), append: true, save: false }, { initial: props.slice(0, 1) });
    assert.equal(appended.error, undefined, appended.error);
    assert.deepEqual(appended.result.targets_after, props);
    assert.equal(appended.result.wrappers_created.length, 2);
    assert.equal(appended.result.level_saved, null);
    assert.equal(appended.calls.includes('save'), false);
    const replaced = run({ targetPaths: props.slice(1), force: true, save: false }, { initial: props.slice(0, 1) });
    assert.equal(replaced.error, undefined, replaced.error);
    assert.deepEqual(replaced.result.targets_after, props.slice(1));
    assert.equal(replaced.result.wrote, true);
    assert.equal(replaced.result.verified_by_readback, true);
    assert.equal(replaced.result.level_saved, null);
    assert.equal(replaced.result.wrappers_created.length, 2);
    assert.equal(replaced.calls.includes('save'), false);
  });

  it('dry run validates and writes nothing', () => {
    const out = run({ dryRun: true });
    assert.equal(out.error, undefined, out.error);
    assert.equal(out.result.wrote, false);
    assert.deepEqual(out.calls, []);
  });

  it('rejects a target of the wrong class before writing', () => {
    const out = run({ targetPaths: [props[0], '/Island/Island.Island:PersistentLevel.Light_1'] });
    assert.match(out.error, /Target class mismatch/);
    assert.deepEqual(out.calls, []);
  });

  it('rejects a project Verse item class', () => {
    const out = run({}, { itemClass: '/Island/_Verse.Verse-Scripts-X-row' });
    assert.match(out.error, /not a native device\/VNI wrapper/);
  });

  it('requires expectedTargetClass and a target list', () => {
    assert.throws(() => buildBindVerseEditableReferenceArray({ devicePath, field: 'f', targetPaths: props }), /expectedTargetClass/);
    assert.throws(() => buildBindVerseEditableReferenceArray({ devicePath, field: 'f', expectedTargetClass: PROP_BP }), /targetPaths or targetLabels/);
    assert.throws(() => buildBindVerseEditableReferenceArray({
      devicePath, field: 'f', targetPaths: props, targetLabels: ['A'], expectedTargetClass: PROP_BP,
    }), /not both/);
    assert.throws(() => buildBindVerseEditableReferenceArray({
      devicePath, field: 'props\'); import os', targetPaths: props, expectedTargetClass: PROP_BP,
    }), /field must be/);
    assert.throws(() => buildBindVerseEditableReferenceArray({
      devicePath, field: 'props', targetPaths: [''], expectedTargetClass: PROP_BP,
    }), /non-empty strings/);
    assert.throws(() => buildBindVerseEditableReferenceArray({
      devicePath, field: 'props', targetPaths: props, expectedTargetClass: PROP_BP, save: 'false',
    }), /save must be a boolean/);
  });

  it('rejects a verseComponentPath that does not resolve', () => {
    const out = run({ verseComponentPath: devicePath + '.Missing_0' });
    assert.match(out.error, /verseComponentPath not found/);
    assert.deepEqual(out.calls, []);
  });

  it('embeds paths and classes as Python string data', () => {
    const nasty = "'); raise Exception('INJECTED')\nprint('PWNED')";
    const byClass = run({ expectedTargetClass: nasty });
    assert.match(byClass.error, /Target class mismatch/);
    assert.notEqual(byClass.error, 'INJECTED');
    assert.equal(byClass.calls.includes('set_array'), false);
    const byPath = run({ targetPaths: [nasty] });
    assert.match(byPath.error, /^Target not found by path:/);
    assert.equal(byPath.calls.includes('set_array'), false);
    const byDevice = run({ devicePath: nasty });
    assert.match(byDevice.error, /^Device not found by path:/);
    assert.equal(byDevice.calls.includes('new_object'), false);
  });
});

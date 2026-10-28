import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import {
  buildBindVerseEditableReference,
  isNativeDeviceWrapperClass,
} from '../src/verse-editable-tools.js';

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const devicePath = '/Island/Island.Island:PersistentLevel.VerseDevice_C_Phone';
const targetPath = '/Island/Island.Island:PersistentLevel.BP_Creative_Switch_C_1';
const SWITCH_BP = '/CRD_Switch/Devices/BP_Creative_Switch.BP_Creative_Switch_C';

// Execute the real generated bind code against fake native objects. The wrapper
// class comes from argv so one harness covers every wrapper root.
const harness = String.raw`
import sys, json, types
wrapper_class, source = sys.argv[1:]
calls = []
class Object:
    def __init__(self, path, cls): self.path, self.cls = path, cls
    def get_path_name(self): return self.path
    def get_class(self): return Object(self.cls, '/Script/CoreUObject.Class')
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
        calls.append('set_savedActor')
        self.saved = value
world = Object('/Island/Island.Island', '/Script/Engine.World')
pad = Actor(${JSON.stringify(devicePath)}, '/CRD_VerseDevices/VerseDevice.VerseDevice_C')
target = Actor(${JSON.stringify(targetPath)}, ${JSON.stringify(SWITCH_BP)})
refpath = pad.path + '.phone_controller_0.__verse_0x1_Switch'
wrapper = Wrapper(refpath, wrapper_class)

fake = types.ModuleType('unreal')
fake.Actor = Actor
for name in ('EditorActorSubsystem', 'UnrealEditorSubsystem', 'LevelEditorSubsystem'):
    setattr(fake, name, type(name, (), {}))
class Subsystem:
    def get_all_level_actors(self): return [pad, target]
    def get_editor_world(self): return world
    def save_current_level(self):
        calls.append('save')
        return True
fake.get_editor_subsystem = lambda cls: Subsystem()
def find_object(outer, path):
    return {pad.path: pad, target.path: target, refpath: wrapper}.get(path)
fake.find_object = find_object
fake.load_class = lambda outer, path: Object(path, '/Script/CoreUObject.Class')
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
        assert name == 'GetDeviceProperties'
        return json.dumps({args[1][0]: {'refPath': refpath}})
class DeviceToolset:
    @staticmethod
    def get_default_object(): return Tool()
fake.DeviceToolset = DeviceToolset
sys.modules['unreal'] = fake
namespace = {}
try:
    exec(compile(source, '<real-bind>', 'exec'), namespace)
    print(json.dumps({'result': namespace['RESULT'], 'calls': calls}))
except Exception as exc:
    print(json.dumps({'error': str(exc), 'calls': calls}))
`;

function bind(wrapperClass, opts = {}) {
  const code = buildBindVerseEditableReference({
    devicePath,
    field: 'Switch',
    targetPath,
    expectedTargetClass: SWITCH_BP,
    ...opts,
  });
  const run = spawnSync(python, ['-B', '-c', harness, wrapperClass, code], { encoding: 'utf8', timeout: 10_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

describe('native Creative device wrapper roots', () => {
  it('accepts /CreativeCoreDevices and /CRD_* wrappers, rejects project Verse classes', () => {
    for (const ok of [
      '/CreativeCoreDevices/_Verse.trigger_device',
      '/CreativeCoreDevices/_Verse.hud_message_device',
      '/CRD_Switch/_Verse.switch_device',
      '/CRD_HUDController/_Verse.hud_controller_device',
    ]) assert.equal(isNativeDeviceWrapperClass(ok), true, ok);
    for (const bad of [
      '/Island/_Verse.Verse-Scripts-PhoneSystem-phone_controller',
      '/CRD_VerseDevices/VerseDevice.VerseDevice_C',
      '/CRD_Switch/_VerseXswitch_device',
      '/Script/Engine.Actor',
      '',
      null,
    ]) assert.equal(isNativeDeviceWrapperClass(bad), false, String(bad));
  });
});

describe('bindVerseEditableReference wrapper check', () => {
  it('binds a /CRD_Switch/_Verse.switch_device field (write, read-back, save)', () => {
    const out = bind('/CRD_Switch/_Verse.switch_device');
    assert.equal(out.error, undefined, out.error);
    assert.equal(out.result.wrapper_class, '/CRD_Switch/_Verse.switch_device');
    assert.equal(out.result.wrote, true);
    assert.equal(out.result.verified_by_readback, true);
    assert.equal(out.result.level_saved, true);
    assert.deepEqual(out.calls, ['transaction', 'modify', 'modify', 'set_savedActor', 'save']);
  });

  for (const wrapperClass of ['/CreativeCoreDevices/_Verse.hud_message_device', '/CRD_HUDMessage/_Verse.hud_message_device']) {
    it(`accepts hud_message_device under ${wrapperClass.split('/')[1]} (dry run writes nothing)`, () => {
      const out = bind(wrapperClass, { dryRun: true });
      assert.equal(out.error, undefined, out.error);
      assert.equal(out.result.dry_run, true);
      assert.equal(out.result.wrote, false);
      assert.deepEqual(out.calls, []);
    });
  }

  it('still requires expectedTargetClass for a wrapper with no known mapping', () => {
    const out = bind('/CRD_Switch/_Verse.switch_device', { expectedTargetClass: null });
    assert.match(out.error, /No known target class for wrapper \/CRD_Switch\/_Verse\.switch_device/);
    assert.deepEqual(out.calls, []);
  });

  it('refuses a project Verse class and writes nothing', () => {
    const out = bind('/Island/_Verse.Verse-Scripts-PhoneSystem-phone_controller');
    assert.match(out.error, /is not a native Creative device wrapper/);
    assert.deepEqual(out.calls, []);
  });
});

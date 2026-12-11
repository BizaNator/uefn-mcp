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
if not hasattr(fake, 'SystemLibrary'): fake.SystemLibrary = types.SimpleNamespace()
fake.SystemLibrary.get_engine_version = staticmethod(lambda: '6.0.0-1+++Fortnite+Release-43.10-CL-1')  # a 43.x editor: original enumeration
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

// This fixture models the observed reflected scalar schema and null value. Only
// Unreal is faked: discovery, validation, creation and readback run generated Python.
const nullHarness = String.raw`
import sys, json, types
scenario, source = sys.argv[1:]
calls, made = [], []
class Object:
    def __init__(self, path, cls, outer=None): self.path, self.cls, self.outer = path, cls, outer
    def get_path_name(self): return self.path
    def get_class(self): return Object(self.cls, '/Script/CoreUObject.Class')
    def get_outer(self): return self.outer
    def modify(self): calls.append('modify:'+self.path)
class Actor(Object):
    def get_actor_label(self): return self.path.rsplit('.', 1)[-1]
    def get_world(self): return foreign_world if self is target and scenario == 'target_wrong_world' else world
    def get_editor_property(self, name):
        assert name == 'script'
        calls.append('read_script')
        return None if scenario == 'null_script' else script
class Wrapper(Object):
    saved = None
    def get_editor_property(self, name):
        assert name == 'savedActor'
        calls.append('read_saved:'+self.path)
        return self.saved
    def set_editor_property(self, name, value):
        assert name == 'savedActor'
        calls.append('set_saved:'+self.path)
        self.saved = None if scenario == 'target_readback_missing' else value
world = Object('/Island/Island.Island', '/Script/Engine.World')
foreign_world = Object('/Other/Other.Other', '/Script/Engine.World')
pad = Actor(${JSON.stringify(devicePath)}, '/CRD_VerseDevices/VerseDevice.VerseDevice_C')
target = Actor('/Island/Island.Island:PersistentLevel.BP_Creative_Trigger_C_1', '/Game/Creative/Devices/Trigger/BP_Creative_Trigger.BP_Creative_Trigger_C')
other = Actor('/Island/Island.Island:PersistentLevel.BP_Creative_Trigger_C_2', target.cls)
if scenario == 'target_nonactor': target = Object(target.path, target.cls)
if scenario == 'target_wrong_class': target.cls = '/Script/Engine.Actor'
script = Object(pad.path+'.Verse-Scripts-phone_controller_0', '/Island/_Verse.Verse-Scripts-phone_controller', pad)
if scenario == 'foreign_script': script.path, script.outer = other.path+'.Verse-Scripts-phone_controller_0', other
if scenario == 'spoofed_script_outer': script.outer = other
wrapper_class = '/CreativeCoreDevices/_Verse.trigger_device'
if scenario == 'unsupported_wrapper': wrapper_class = '/CreativeCoreDevices/_Verse.unknown_device'
schema_field = {'type':'object', 'title':wrapper_class, 'properties':{'refPath':{'type':'string'}}, 'required':['refPath']}
if scenario == 'schema_array': schema_field['type'] = 'array'
if scenario == 'schema_custom': schema_field['title'] = '/Island/_Verse.Verse-Scripts-phone_controller'
if scenario == 'schema_bad_title': schema_field['title'] = 42
if scenario == 'schema_no_ref': schema_field['properties'] = {}
if scenario == 'schema_bad_ref': schema_field['properties']['refPath']['type'] = 'number'
schema = {'type':'object', 'properties':{'startTrigger':schema_field}}
if scenario == 'schema_missing': schema['properties'] = {}
existing = Wrapper(script.path+'.__verse_0x1_StartTrigger', wrapper_class, script)
wrong = Wrapper(script.path+'.OtherWrapper', wrapper_class, script)
wrong.saved = target
attached = {'refPath':existing.path} if scenario.startswith('existing') else None
if scenario == 'existing_bound': existing.saved = target
if scenario == 'existing_other': existing.saved = other
if scenario == 'raw_actor': attached = {'refPath':target.path}
objects = {obj.path:obj for obj in [pad, target, other, script, existing, wrong]}
fake = types.ModuleType('unreal')
fake.Actor = Actor
for name in ('EditorActorSubsystem', 'UnrealEditorSubsystem', 'LevelEditorSubsystem'):
    setattr(fake, name, type(name, (), {}))
class Subsystem:
    def get_all_level_actors(self): return [pad, target, other]
    def get_editor_world(self): return world
    def save_current_level(self): calls.append('save'); return True
fake.get_editor_subsystem = lambda cls: Subsystem()
def find_object(outer, path):
    assert outer is None
    calls.append('find:'+path)
    return None if scenario == 'target_missing' and path == target.path else objects.get(path)
fake.find_object = find_object
fake.load_class = lambda outer, path: Object(path, '/Script/CoreUObject.Class')
class SystemLibrary:
    @staticmethod
    def is_object_of_soft_class(obj, cls): return obj.cls == cls.path
fake.SystemLibrary = SystemLibrary
def new_object(type, outer, name=None):
    assert outer is script, 'new wrapper must be owned by actor.script'
    assert type.path == wrapper_class, 'new wrapper must use the reflected native class'
    calls.append('new_object')
    obj = Wrapper(outer.path+'.'+(name or 'CreatedTrigger_0'), type.path, outer)
    objects[obj.path] = obj
    made.append(obj)
    return obj
fake.new_object = new_object
class Transaction:
    def __init__(self, name): pass
    def __enter__(self): calls.append('transaction')
    def __exit__(self, *args): return False
fake.ScopedEditorTransaction = Transaction
class Tool:
    def call_method(self, name, args):
        global attached
        assert args[0] is pad
        if name == 'ListDeviceProperties': return json.dumps(schema)
        if name == 'GetDeviceProperties':
            assert args[1] == ['startTrigger']
            calls.append('read_field')
            return json.dumps({'startTrigger':attached})
        assert name == 'SetDeviceProperty' and args[1] == 'startTrigger'
        value = json.loads(args[2])
        assert isinstance(value, dict) and list(value) == ['refPath'], 'scalar attachment requires JSON {refPath:wrapperPath}'
        assert value['refPath'] in objects and isinstance(objects[value['refPath']], Wrapper), 'raw actor cannot be attached'
        calls.append('attach')
        attached = None if scenario == 'attachment_missing' else {'refPath':wrong.path} if scenario == 'attachment_wrong' else value
        return True
class DeviceToolset:
    @staticmethod
    def get_default_object(): return Tool()
fake.DeviceToolset = DeviceToolset
if not hasattr(fake, 'SystemLibrary'): fake.SystemLibrary = types.SimpleNamespace()
fake.SystemLibrary.get_engine_version = staticmethod(lambda: '6.0.0-1+++Fortnite+Release-43.10-CL-1')  # a 43.x editor: original enumeration
sys.modules['unreal'] = fake
namespace = {}
output = {}
try:
    exec(compile(source, '<real-null-bind>', 'exec'), namespace)
    output['result'] = namespace['RESULT']
except Exception as exc:
    output.update(error=str(exc), error_type=type(exc).__name__)
output.update(calls=calls, attachment=attached, created=[{'path':w.path, 'class':w.cls, 'outer':w.outer.path, 'savedActor':None if w.saved is None else w.saved.path} for w in made])
print(json.dumps(output))
`;

const triggerPath = '/Island/Island.Island:PersistentLevel.BP_Creative_Trigger_C_1';
const scriptPath = `${devicePath}.Verse-Scripts-phone_controller_0`;
function bindNull(scenario = 'null', options = {}) {
  const code = buildBindVerseEditableReference({ devicePath, field: 'startTrigger', targetPath: triggerPath, ...options });
  const run = spawnSync(python, ['-B', '-c', nullHarness, scenario, code], { encoding: 'utf8', timeout: 10_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
const mutations = out => out.calls.filter(call => /^(transaction|modify:|new_object|set_saved:|attach|save)/.test(call));

describe('initializing a null native scalar editable', () => {
  it('creates the reflected wrapper under actor.script and independently verifies attachment and target before save', () => {
    const out = bindNull();
    assert.equal(out.error, undefined, out.error);
    assert.equal(out.created.length, 1);
    const created = out.created[0];
    assert.equal(created.class, '/CreativeCoreDevices/_Verse.trigger_device');
    assert.equal(created.outer, scriptPath);
    assert.equal(created.savedActor, triggerPath);
    assert.deepEqual(out.attachment, { refPath: created.path });
    assert.equal(out.result.wrapper, created.path);
    assert.equal(out.result.verified_by_readback, true);
    assert.equal(out.result.level_saved, true);
    const attach = out.calls.indexOf('attach'), readField = out.calls.indexOf('read_field', attach + 1);
    const resolve = out.calls.indexOf(`find:${created.path}`, readField + 1);
    const readTarget = out.calls.indexOf(`read_saved:${created.path}`, resolve + 1);
    assert.ok(attach >= 0 && readField > attach && resolve > readField && readTarget > resolve && out.calls.indexOf('save') > readTarget, 'Attachment and savedActor must be freshly resolved before saving');
  });

  it('validates a null field in dry-run without creating, attaching, mutating or saving objects', () => {
    const out = bindNull('null', { dryRun: true });
    assert.equal(out.error, undefined, out.error);
    assert.equal(out.result.dry_run, true);
    assert.equal(out.result.wrote, false);
    assert.equal(out.result.verified_by_readback, false);
    assert.deepEqual(mutations(out), []);
    assert.equal(out.attachment, null);
  });

  for (const [scenario, reason] of [
    ['schema_missing', /editable|schema|field/i], ['schema_array', /scalar|object|schema|array/i],
    ['schema_custom', /native|wrapper/i], ['schema_bad_title', /title|class|schema/i],
    ['schema_no_ref', /refPath|schema/i], ['schema_bad_ref', /refPath|schema/i],
    ['null_script', /script|component/i], ['foreign_script', /script|device|owned|outer/i],
    ['spoofed_script_outer', /script|device|owned|outer/i], ['unsupported_wrapper', /target class/i],
    ['target_nonactor', /not an Actor/i], ['target_wrong_world', /world/i],
    ['target_wrong_class', /class mismatch/i], ['target_missing', /not found/i],
    ['raw_actor', /native|wrapper/i],
  ]) {
    it(`rejects ${scenario} before any mutation`, () => {
      const out = bindNull(scenario);
      assert.match(out.error || '', reason);
      assert.notEqual(out.error_type, 'TypeError', 'Validation must report an actionable error');
      assert.deepEqual(mutations(out), []);
    });
  }

  it('preserves the existing wrapper path and does not create or reattach it', () => {
    const out = bindNull('existing');
    assert.equal(out.error, undefined, out.error);
    assert.equal(out.result.wrapper, `${scriptPath}.__verse_0x1_StartTrigger`);
    assert.equal(out.result.savedActor_after, triggerPath);
    assert.equal(out.result.verified_by_readback, true);
    assert.deepEqual(out.created, []);
    assert.ok(!out.calls.includes('attach'));
  });

  it('keeps already-bound requests mutation-free and refuses to clobber a different target', () => {
    const already = bindNull('existing_bound');
    assert.equal(already.error, undefined, already.error);
    assert.equal(already.result.already_bound, true);
    assert.deepEqual(mutations(already), []);
    const other = bindNull('existing_other');
    assert.match(other.error, /already bound|replace|force/i);
    assert.deepEqual(mutations(other), []);
  });

  for (const scenario of ['attachment_missing', 'attachment_wrong', 'target_readback_missing']) {
    it(`refuses to save after ${scenario}, even when the setter reports success`, () => {
      const out = bindNull(scenario);
      assert.match(out.error || '', /read.?back|attach|savedActor|verify/i);
      assert.equal(out.created.length, 1, 'Failure occurs after the requested wrapper creation');
      assert.ok(out.calls.includes('attach'), 'Attachment was attempted');
      assert.ok(!out.calls.includes('save'), 'An unverifiable binding must not be saved');
      assert.equal(out.result, undefined);
    });
  }
});

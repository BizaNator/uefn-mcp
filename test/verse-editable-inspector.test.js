import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { buildInspectVerseEditableReference } from '../src/verse-editable-tools.js';

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const actorPath = '/CityOfBrains/CityOfBrains.CityOfBrains:PersistentLevel.VerseDevice_C_Interaction';

// Execute the real generated inspector against strict fake native objects. Any
// custom savedActor access, property write, load or level save must fail the test.
const harness = String.raw`
import sys, json, types
scenario, source = sys.argv[1:]
calls = []
class Object:
    def __init__(self, path, cls, outer=None):
        self.path, self.cls, self.outer = path, cls, outer
    def get_path_name(self): return self.path
    def get_class(self): return Object(self.cls, '/Script/CoreUObject.Class')
    def get_outer(self):
        calls.append('get_outer')
        return self.outer
    def get_editor_property(self, name):
        raise AssertionError('custom/unknown object property access: '+name)
    def set_editor_property(self, *args): raise AssertionError('mutation')
    def modify(self, *args): raise AssertionError('mutation')
class Actor(Object):
    def get_actor_label(self): return self.path.rsplit('.',1)[-1]
class Wrapper(Object):
    def get_editor_property(self, name):
        assert name == 'savedActor'
        calls.append('savedActor')
        if scenario == 'native_read_error': raise RuntimeError('native savedActor failed')
        return None if scenario == 'native_unbound' else target
    def get_outer(self): raise AssertionError('native wrapper outer must not be queried')
pad = Actor('/CityOfBrains/CityOfBrains.CityOfBrains:PersistentLevel.VerseDevice_C_Interaction',
            '/CRD_VerseDevices/VerseDevice.VerseDevice_C')
target = Actor('/CityOfBrains/CityOfBrains.CityOfBrains:PersistentLevel.VerseDevice_C_Tag',
               '/CRD_VerseDevices/VerseDevice.VerseDevice_C')
actors = [pad, target]
refpath = target.path+'.Verse-Scripts-TagSystem-tag_controller_0'
reference = Object(refpath, '/CityOfBrains/_Verse.Verse-Scripts-TagSystem-tag_controller', target)
if scenario.startswith('native'):
    refpath = pad.path+'.Verse-Scripts-InteractionSystem-interaction_controller_0.__verse_0xABC_Trigger'
    reference = Wrapper(refpath, '/CreativeCoreDevices/_Verse.trigger_device')
elif scenario == 'self':
    refpath = pad.path+'.Verse-Scripts-TagSystem-tag_controller_0'
    reference.path, reference.outer = refpath, pad
elif scenario == 'unloaded': actors = [pad]
elif scenario == 'unknown': reference.cls = '/Script/Other.RefObject'
elif scenario == 'raw_actor': refpath, reference = target.path, target
elif scenario == 'stale': reference.cls = '/CityOfBrains/_Verse.VERSE_DEAD_Verse-Scripts-TagSystem-tag_controller'
elif scenario == 'no_actor': reference.outer = Object('/Temp/Package', '/Script/CoreUObject.Package')
elif scenario == 'cycle': reference.outer = reference
elif scenario == 'no_get_outer': reference.get_outer = None
elif scenario == 'path_mismatch': reference.path = refpath+'_Different'
elif scenario == 'limit':
    outer = target
    for step in range(20): outer = Object('/Temp/Nested'+str(step), '/Script/CoreUObject.Object', outer)
    reference.outer = outer

fake = types.ModuleType('unreal')
fake.Actor, fake.EditorActorSubsystem = Actor, type('EditorActorSubsystem', (), {})
class Subsystem:
    def get_all_level_actors(self):
        calls.append('level_actors')
        return actors
fake.get_editor_subsystem = lambda cls: Subsystem()
def find_object(outer, path):
    assert outer is None
    calls.append('find_object')
    if path == pad.path: return pad
    if path == refpath: return None if scenario == 'unresolved' else reference
    raise AssertionError('unexpected object lookup: '+path)
fake.find_object = find_object
class Tool:
    def call_method(self, name, args):
        if name == 'ListDeviceProperties':
            assert scenario == 'null' and args == (pad,)
            calls.append('ListDeviceProperties')
            return json.dumps({'type':'object', 'properties':{'startTrigger':{'type':'object', 'title':'/CreativeCoreDevices/_Verse.trigger_device', 'properties':{'refPath':{'type':'string'}}, 'required':['refPath']}}})
        assert name == 'GetDeviceProperties' and args[0] is pad and len(args[1]) == 1
        calls.append('GetDeviceProperties')
        if scenario == 'null_root': return 'null'
        if scenario == 'missing_refpath': return json.dumps({args[1][0]: {}})
        if scenario == 'invalid_refpath': return json.dumps({args[1][0]: {'refPath': 42}})
        return json.dumps({args[1][0]: None if scenario == 'null' else {'refPath':refpath}})
class DeviceToolset:
    @staticmethod
    def get_default_object(): return Tool()
fake.DeviceToolset = DeviceToolset
def forbidden(*args, **kwargs): raise AssertionError('mutation, load or save attempted')
fake.load_asset = fake.load_class = fake.ScopedEditorTransaction = forbidden
if not hasattr(fake, 'SystemLibrary'): fake.SystemLibrary = types.SimpleNamespace()
fake.SystemLibrary.get_engine_version = staticmethod(lambda: '6.0.0-1+++Fortnite+Release-43.10-CL-1')  # a 43.x editor: original enumeration
sys.modules['unreal'] = fake
namespace = {}
try:
    exec(compile(source, '<real-inspector>', 'exec'), namespace)
    print(json.dumps({'result': namespace['RESULT'], 'calls':calls}))
except Exception as exc:
    print(json.dumps({'error':str(exc), 'error_type':type(exc).__name__, 'calls':calls}))
`;

function inspect(scenario, field = 'TagController') {
  const code = buildInspectVerseEditableReference({ devicePath: actorPath, field });
  const run = spawnSync(python, ['-B', '-c', harness, scenario, code], { encoding: 'utf8', timeout: 10_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  return JSON.parse(run.stdout);
}

describe('read-only Verse editable reference classification', () => {
  it('reports an uninitialized null editable without crashing or claiming a verified binding', () => {
    const out = inspect('null', 'startTrigger');
    assert.equal(out.error, undefined, out.error);
    assert.match(out.result.reference_kind, /uninitialized|unbound/);
    assert.equal(out.result.bound, false);
    assert.equal(out.result.binding_verified, false);
    assert.equal(out.result.savedActor_applicable, false);
    assert.equal(out.result.wrapper, null);
    assert.equal(out.result.savedActor, null);
    assert.ok(!out.calls.includes('savedActor') && !out.calls.includes('get_outer'));
  });
  for (const scenario of ['null_root', 'missing_refpath', 'invalid_refpath']) {
    it(`rejects ${scenario} with an explicit diagnostic before reference inspection`, () => {
      const out = inspect(scenario);
      assert.match(out.error || '', /properties|object|refPath|reference/i);
      assert.ok(!['TypeError', 'KeyError'].includes(out.error_type), out.error);
      assert.equal(out.result, undefined);
      assert.ok(!out.calls.includes('savedActor') && !out.calls.includes('get_outer'));
    });
  }
  it('preserves native savedActor bound readback without querying its outer', () => {
    const out = inspect('native_bound');
    assert.equal(out.result.reference_kind, 'native_device_wrapper');
    assert.equal(out.result.bound, true);
    assert.equal(out.result.savedActor_applicable, true);
    assert.match(out.result.savedActor, /VerseDevice_C_Tag$/);
    assert.equal(out.result.binding_verified, true);
    assert.deepEqual(out.calls.filter(c => c === 'savedActor' || c === 'get_outer'), ['savedActor']);
  });
  it('preserves native savedActor null as unbound', () => {
    const out = inspect('native_unbound');
    assert.equal(out.result.bound, false);
    assert.equal(out.result.savedActor, null);
    assert.equal(out.result.savedActor_label, null);
  });
  it('propagates a native savedActor read error instead of falling back', () => {
    const out = inspect('native_read_error');
    assert.equal(out.error, 'native savedActor failed');
    assert.equal(out.result, undefined);
    assert.ok(!out.calls.includes('get_outer'));
  });
  it('observes a custom instance on another placed actor without claiming binding', () => {
    const out = inspect('custom');
    assert.equal(out.result.reference_kind, 'custom_verse_instance');
    assert.equal(out.result.savedActor_applicable, false);
    assert.equal(out.result.bound, null);
    assert.equal(out.result.binding_verified, false);
    assert.equal(out.result.outer_actor_in_loaded_level, true);
    assert.equal(out.result.outer_actor_distinct_from_device, true);
    assert.equal(out.result.outer_status, 'actor_found');
    assert.equal(out.result.outer_chain.length, 2);
    assert.ok(!out.calls.includes('savedActor'));
  });
  for (const scenario of ['self', 'unloaded']) {
    it('keeps '+scenario+' custom-reference evidence distinct from binding proof', () => {
      const out = inspect(scenario).result;
      assert.equal(out.bound, null);
      assert.equal(out.binding_verified, false);
      assert.equal(out.outer_actor_in_loaded_level, scenario !== 'unloaded');
      assert.equal(out.outer_actor_distinct_from_device, scenario !== 'self');
    });
  }
  for (const [scenario, status] of [['no_actor','no_actor_outer'], ['cycle','cycle'],
                                  ['no_get_outer','get_outer_unavailable'], ['limit','limit_exceeded']]) {
    it('reports bounded outer metadata limitation: '+scenario, () => {
      const out = inspect(scenario).result;
      assert.equal(out.outer_status, status);
      assert.equal(out.outer_actor, null);
      assert.equal(out.bound, null);
      assert.ok(out.outer_chain.length <= 16);
    });
  }
  for (const [scenario, kind] of [['unknown','unknown_reference_object'], ['raw_actor','unknown_reference_object'], ['stale','stale_verse_instance']]) {
    it('does not treat '+scenario+' references as native bindings', () => {
      const out = inspect(scenario);
      assert.equal(out.error, undefined, out.error);
      assert.equal(out.result.reference_kind, kind);
      assert.equal(out.result.bound, null);
      assert.equal(out.result.binding_verified, false);
      assert.ok(!out.calls.includes('savedActor') && !out.calls.includes('get_outer'));
    });
  }
  it('rejects an unresolved or mismatched reference identity', () => {
    assert.match(inspect('unresolved').error, /Could not resolve/);
    assert.match(inspect('path_mismatch').error, /path differs/);
  });
  it('keeps field text escaped and requires an exact device selector', () => {
    assert.equal(inspect('custom', 'Tag"\nController').result.field, 'Tag"\nController');
    assert.throws(() => buildInspectVerseEditableReference({ field:'TagController' }), /deviceLabel or devicePath/);
    assert.throws(() => buildInspectVerseEditableReference({ devicePath:actorPath }), /field is required/);
  });
});

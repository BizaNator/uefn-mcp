import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { buildEditorSurveyPython, bootstrapBrief } from '../src/verse-graph/bootstrap.js';
import { capDeviceRows } from '../src/verse-graph/tools.js';
import { indexProject, loadGraph } from '../src/verse-graph/store.js';

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures', 'verse-graph', 'sample_island');

// Run the REAL generated survey against a fake `unreal` module shaped like the
// live UEFN 42.40 editor: placed Verse devices are VerseDevice_C (ScriptDevice)
// wrapper actors whose Verse class is the class of their `script` instance, and
// @editables come from DeviceToolset. Any write, load or save fails the test.
const harness = String.raw`
import sys, json, types
scenario, source = sys.argv[1:]
LEVEL = '/Sample/Sample.Sample:PersistentLevel.'
class Cls:
    def __init__(self, path): self.path = path
    def get_name(self): return self.path.rsplit('.', 1)[-1]
    def get_path_name(self): return self.path
class Txt:
    def __init__(self, s): self.s = s
    def export_text(self): return self.s
class Object:
    def __init__(self, path, cls, outer=None):
        self.path, self.cls, self.outer = path, cls, outer
    def get_path_name(self): return self.path
    def get_class(self): return Cls(self.cls)
    def get_outer(self): return self.outer
    def get_editor_property(self, name): raise AssertionError('property read on %s: %s' % (self.path, name))
    def set_editor_property(self, *a): raise AssertionError('mutation')
    def modify(self, *a): raise AssertionError('mutation')
class Actor(Object):
    def __init__(self, label, cls, guid):
        Object.__init__(self, LEVEL + label.replace(' ', '_'), cls)
        self.label, self.guid = label, guid
    def get_actor_label(self): return self.label
class ScriptDevice(Actor):
    script = None
    def get_editor_property(self, name):
        assert name == 'script', name
        return self.script
class Wrapper(Object):
    def __init__(self, path, cls, target):
        Object.__init__(self, path, cls)
        self.target = target
    def get_editor_property(self, name):
        assert name == 'savedActor', name
        return self.target

WRAP = '/CRD_VerseDevices/VerseDevice.VerseDevice_C'
button = Actor('Button1', '/Game/Devices/BP_Button.BP_Button_C', 'g-button')
host = Actor('ScoreHost', WRAP, 'g-host')
arena1 = ScriptDevice('Arena1', WRAP, 'g-a1')
arena2 = ScriptDevice('Arena2', WRAP, 'g-a2')
plain = ScriptDevice('Plain Device', WRAP, 'g-plain')
for d, cls in ((arena1, '/Sample/_Verse.Verse-Game-arena_device'), (arena2, '/Sample/_Verse.Verse-Game-arena_device'),
               (plain, '/VerseDevices/_Verse/VNI/VerseDevices.Devices_creative_device')):
    d.script = Object(d.path + '.' + cls.rsplit('.', 1)[-1] + '_0', cls, d)
mesh = Actor('Wall', '/Script/Engine.StaticMeshActor', 'g-wall')
actors = [button, host, arena1, arena2, plain, mesh]
objs = {}
def reg(o):
    objs[o.path] = o
    return o
start = reg(Wrapper(arena1.script.path + '.__verse_0x1_StartButton', '/CreativeCoreDevices/_Verse.button_device', button))
board = reg(Wrapper(arena1.script.path + '.__verse_0x2_ScoreBoard', '/CRD_Hud/_Verse.hud_message_device', None))
mgr = reg(Object(host.path + '.Verse-Core-score_manager_0', '/Sample/_Verse.Verse-Core-score_manager', host))
props = {
    arena1.path: {'startButton': {'refPath': start.path}, 'scoreBoard': {'refPath': board.path}, 'manager': {'refPath': mgr.path}, 'rounds': 3, 'pads': [{'refPath': start.path}]},
    arena2.path: {'rounds': 5, 'missing': {'refPath': '/Gone.Gone'}},
}
class Tool:
    def call_method(self, name, args):
        a = args[0]
        if name == 'ListDeviceProperties':
            p = props.get(a.path)
            return '' if p is None else json.dumps({k: {'type': 'x'} for k in p})
        if name == 'GetDeviceProperties':
            return json.dumps({k: props[a.path][k] for k in args[1]})
        raise AssertionError('unexpected DeviceToolset call ' + name)
class DeviceToolset:
    @staticmethod
    def get_default_object(): return Tool()
class Desc:
    def __init__(self, label, cls, guid, dls=()):
        self.v = {'label': label, 'class_': Txt(cls), 'guid': Txt(guid), 'actor_path': LEVEL + label,
                  'data_layer_assets': [Txt(x) for x in dls]}
    def get_editor_property(self, n): return self.v[n]
loaded_descs = [Desc(a.label, a.cls, a.guid) for a in actors]
unloaded = [Desc('Arena_Hidden', WRAP, 'g-hidden', ['/Sample/DL_Hidden.DL_Hidden']), Desc('Rock', '/Script/Engine.StaticMeshActor', 'g-rock')]
class WP:
    @staticmethod
    def get_actor_descs_for_actors(xs):
        assert len(list(xs)) == len(actors)
        return loaded_descs
    @staticmethod
    def get_actor_descs(): return loaded_descs + unloaded

fake = types.ModuleType('unreal')
fake.Actor, fake.ScriptDevice, fake.Array = Actor, ScriptDevice, list
fake.EditorActorSubsystem = type('EditorActorSubsystem', (), {})
class Subsystem:
    def get_all_level_actors(self): return list(actors)
fake.get_editor_subsystem = lambda cls: Subsystem()
class ELL:
    @staticmethod
    def get_all_level_actors(): return list(actors)
    @staticmethod
    def get_editor_world(): return Object('/Sample/Sample.Sample', '/Script/Engine.World')
fake.EditorLevelLibrary = ELL
fake.DeviceToolset = DeviceToolset
fake.find_object = lambda outer, path: objs.get(path)
if scenario != 'no_wp':
    fake.WorldPartitionBlueprintLibrary = WP
def forbidden(*a, **k): raise AssertionError('mutation, load or save attempted')
fake.load_asset = fake.load_class = fake.ScopedEditorTransaction = forbidden
if not hasattr(fake, 'SystemLibrary'): fake.SystemLibrary = types.SimpleNamespace()
fake.SystemLibrary.get_engine_version = staticmethod(lambda: '6.0.0-1+++Fortnite+Release-43.10-CL-1')  # a 43.x editor: original enumeration
sys.modules['unreal'] = fake
ns = {}
exec(compile(source, '<survey>', 'exec'), ns)
print(json.dumps(ns['RESULT']))
`;

function survey(scenario = 'default', fields = {}, opts) {
  const run = spawnSync(python, ['-B', '-c', harness, scenario, buildEditorSurveyPython(fields, opts)], { encoding: 'utf8', timeout: 15_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

describe('editor survey: placed Verse devices behind VerseDevice_C wrappers', () => {
  it('lists every wrapper by its Verse class (the bug: class-name match found none)', () => {
    const r = survey();
    assert.equal(r.level, '/Sample/Sample.Sample');
    assert.equal(r.actor_count, 6);
    assert.equal(r.verse_device_count, 3);
    assert.deepEqual(r.verse_device_classes, { arena_device: 2, Devices_creative_device: 1 });
    assert.equal(r.verse_devices.length, 3);
    const a1 = r.verse_devices.find((d) => d.label === 'Arena1');
    assert.equal(a1.class, 'arena_device');
    assert.equal(a1.verse_class_path, '/Sample/_Verse.Verse-Game-arena_device');
    assert.equal(a1.actor_class, '/CRD_VerseDevices/VerseDevice.VerseDevice_C');
    assert.equal(a1.editables_source, 'DeviceToolset');
    // ScoreHost is a wrapper without a script instance; still not a plain actor class.
    assert.equal(r.verse_wrappers_without_script, 1);
    assert.equal(r.other_actor_classes.StaticMeshActor, 1);
    assert.equal(r.other_actor_classes.VerseDevice_C, 1);
  });

  it('reads @editables back; native refs resolve to the bound actor, custom refs to their owner', () => {
    const r = survey();
    const e = r.verse_devices.find((d) => d.label === 'Arena1').editables;
    assert.deepEqual(e.startButton, { bound: 'Button1', bound_path: '/Sample/Sample.Sample:PersistentLevel.Button1', type: 'button_device' });
    assert.equal(e.scoreBoard.bound, null);
    assert.equal(e.scoreBoard.type, 'hud_message_device');
    assert.equal(e.manager.ref_actor, 'ScoreHost');
    assert.equal(e.manager.ref_class, '/Sample/_Verse.Verse-Core-score_manager');
    assert.equal(e.manager.bound, undefined);
    assert.equal(e.rounds, 3);
    assert.equal(e.pads[0].bound, 'Button1');
    const e2 = r.verse_devices.find((d) => d.label === 'Arena2').editables;
    assert.deepEqual(e2.missing, { ref: '/Gone.Gone', resolved: false });
    // A device with no @editables returns '' from ListDeviceProperties.
    assert.deepEqual(r.verse_devices.find((d) => d.label === 'Plain Device').editables, {});
  });

  it('counts unloaded data-layer actors from World Partition descriptors', () => {
    const r = survey();
    assert.equal(r.unloaded.available, true);
    assert.equal(r.unloaded.actor_descriptors, 8);
    assert.equal(r.unloaded.unloaded_actor_count, 2);
    assert.equal(r.unloaded.unloaded_verse_device_count, 1);
    assert.deepEqual(r.unloaded.unloaded_verse_devices[0].data_layers, ['/Sample/DL_Hidden.DL_Hidden']);
    assert.equal(r.unloaded.unloaded_by_data_layer['/Sample/DL_Hidden.DL_Hidden'], 1);
  });

  it('says so when descriptors are not available', () => {
    const r = survey('no_wp');
    assert.equal(r.unloaded.available, false);
    assert.match(r.unloaded.reason, /WorldPartitionBlueprintLibrary/);
    assert.equal(r.verse_device_count, 3);
  });

  it('caps device rows but keeps complete class counts', () => {
    const r = survey('default', {}, { maxDevices: 1 });
    assert.equal(r.verse_devices.length, 1);
    assert.equal(r.verse_device_count, 3);
    assert.equal(r.verse_devices_truncated, true);
  });
});

describe('bootstrap brief with a live-shaped relay answer', () => {
  let g;
  before(async () => {
    const env = { ...process.env, UEFN_VERSE_GRAPH_DIR: mkdtempSync(join(tmpdir(), 'vg-survey-')) };
    process.env.UEFN_VERSE_GRAPH_DIR = env.UEFN_VERSE_GRAPH_DIR;
    await indexProject({ root: FIXTURE, env, force: true });
    g = await loadGraph({ root: FIXTURE, env });
  });

  it('folds the real survey result into the brief', async () => {
    const result = survey();
    const runEditor = async () => ({ ok: true, result });
    const b = await bootstrapBrief(g, { runEditor });
    assert.equal(b.editor.available, true);
    assert.equal(b.editor.verse_device_count, 3);
    assert.deepEqual(b.editor.classes_not_in_graph, ['Devices_creative_device']);
    assert.match(b.markdown, /3 placed Verse device\(s\)/);
    assert.match(b.markdown, /arena_device x2/);
    assert.match(b.markdown, /Devices_creative_device x1 \(not in this graph\)/);
    assert.match(b.markdown, /2 actor\(s\) of 8 descriptors, including 1 Verse device wrapper/);
    assert.match(b.editor.unloaded_note, /unloaded data layers/);
    assert.match(b.editor.wiring_note, /savedActor/);
  });

  it('caps response rows and points at the saved JSON', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ label: `d${i}` }));
    const brief = { saved: { json: 'X.brief.json' }, editor: { available: true, verse_devices: rows, verse_device_count: 5 } };
    const capped = capDeviceRows(brief, 2);
    assert.equal(capped.editor.verse_devices.length, 2);
    assert.equal(capped.editor.verse_device_count, 5);
    assert.match(capped.editor.verse_devices_note, /3 more .* X\.brief\.json/);
    assert.equal(capDeviceRows(brief, 10), brief);
    assert.equal(brief.editor.verse_devices.length, 5);
  });
});

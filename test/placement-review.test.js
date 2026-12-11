import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { buildPlacementProbe, placementProbe, reviewPlacement } from '../src/placement-review.js';

test('placement probe bounds actors and probes before touching editor', () => {
  assert.throws(() => buildPlacementProbe({ actors: Array(21).fill('Chair') }), /20/);
  assert.throws(() => buildPlacementProbe({ actors: ['Chair'], probes: [{ kind: 'capsule', profile: 'BlockAll', start: [0,0,0], end: [1,2,3], radius: 10, half_height: 5 }] }), /half_height/);
  assert.throws(() => buildPlacementProbe({ probes: [{ kind: 'line', start: [0,0,0], end: [1,1,1] }] }), /profile/);
  const code = buildPlacementProbe({ actors: ['Chair'], probes: [{ id: 'floor', kind: 'support', actor: 'Chair', profile: 'BlockAll', distance: 100 }] });
  assert.doesNotMatch(code, /get_all_level_actors|get_all_actors_of_class|set_actor_|spawn_actor|load_object|load_asset|draw_debug_line/);
  assert.match(code, /line_trace_single_by_profile/);
  const compile = spawnSync('python3', ['-c', 'import sys; compile(sys.stdin.read(), "placement-probe", "exec")'], { input: code, encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr);
});

test('editor transport failure is unavailable, never collision clearance', async () => {
  const result = await placementProbe({ actors: ['Chair'] }, { runEditorPython: async () => { throw new Error('not armed'); } });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.proof_level, 'native_editor_probe');
  assert.equal(result.navigation, 'NOT_WITNESSED');
});

test('native hit records stay independent of visual observations', async () => {
  const native = { schema_version: 1, actors: [], probes: [{ id: 'floor', status: 'observed', blocking_hit: true }], navigation: 'NOT_WITNESSED' };
  const result = await reviewPlacement({ actors: ['/Game/Map.Map:PersistentLevel.Chair'], project_id: 'island' }, {
    runEditorPython: async () => ({ ok: true, result: native }),
    reviewScene: async () => ({ status: 'reviewed', observations: [{ question: 'floating', value: .1 }] }),
  });
  assert.equal(result.native.probes[0].blocking_hit, true);
  assert.equal(result.visual.observations[0].value, .1);
  assert.equal(result.outcome, 'REVIEW_REQUIRED');
});

test('generated Python reports unsupported trace per probe without global success', () => {
  const code = buildPlacementProbe({ probes: [{ id: 'ray', kind: 'line', profile: 'BlockAll', start: [0,0,100], end: [0,0,0] }] });
  const mock = `import sys, types, json\nu=types.ModuleType('unreal')\nu.EditorActorSubsystem=type('EditorActorSubsystem',(),{})\nu.UnrealEditorSubsystem=type('UnrealEditorSubsystem',(),{})\nu.get_editor_subsystem=lambda cls: types.SimpleNamespace(get_selected_level_actors=lambda: [],get_editor_world=lambda: object())\nu.SystemLibrary=types.SimpleNamespace(get_engine_version=lambda:'mock')\nu.Actor=type('Actor',(),{})\nsys.modules['unreal']=u\n`;
  const executed = spawnSync('python3', ['-c', mock + '\n' + code + '\nprint(json.dumps(RESULT))'], { encoding: 'utf8' });
  assert.equal(executed.status, 0, executed.stderr);
  const result = JSON.parse(executed.stdout);
  assert.equal(result.probes[0].status, 'unavailable');
  assert.equal(result.navigation, 'NOT_WITNESSED');
});
test('generated Python performs native capsule query with exact profile and no debug drawing', () => {
  const code = buildPlacementProbe({ probes: [{ id: 'walk', kind: 'capsule', profile: 'Pawn', start: [0,0,90], end: [100,0,90], radius: 30, half_height: 90 }] });
  const mock = `import sys, types, json
u=types.ModuleType('unreal')
u.EditorActorSubsystem=type('EditorActorSubsystem',(),{})
u.UnrealEditorSubsystem=type('UnrealEditorSubsystem',(),{})
u.Actor=type('Actor',(),{})
u.get_editor_subsystem=lambda cls: types.SimpleNamespace(get_selected_level_actors=lambda: [],get_editor_world=lambda: types.SimpleNamespace(get_path_name=lambda:'/Game/Map'))
u.Vector=lambda x,y,z: types.SimpleNamespace(x=x,y=y,z=z)
u.DrawDebugTrace=types.SimpleNamespace(NONE='none')
def trace(**args):
    assert args['profile_name']=='Pawn'
    assert args['draw_debug_type']=='none'
    assert args['radius']==30 and args['half_height']==90
    assert args['ignore_self'] is False
    return types.SimpleNamespace(blocking_hit=True, initial_overlap=False, distance=25, time=0.25, location=u.Vector(25,0,90), impact_point=u.Vector(55,0,90), impact_normal=u.Vector(-1,0,0), trace_start=args['start'],trace_end=args['end'], hit_actor=None,hit_component=None)
u.SystemLibrary=types.SimpleNamespace(get_engine_version=lambda:'mock',capsule_trace_single_by_profile=trace)
sys.modules['unreal']=u
`;
  const executed = spawnSync('python3', ['-c', mock + code + '\nprint(json.dumps(RESULT))'], { encoding: 'utf8' });
  assert.equal(executed.status, 0, executed.stderr);
  const result = JSON.parse(executed.stdout);
  assert.equal(result.probes[0].status, 'observed');
  assert.equal(result.probes[0].blocking_hit, true);
  assert.equal(result.probes[0].distance.value, 25);
  assert.equal(result.runtime, 'NOT_WITNESSED');
});

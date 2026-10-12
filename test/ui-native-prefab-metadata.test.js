import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const python = process.platform === 'win32' ? 'python' : 'python3';
const script = fileURLToPath(new URL(
  '../skills/uefn-ui-native-authoring/scripts/inspect_actual_prefab_editor_metadata.py', import.meta.url));

// Strict fake native module: the observer must never touch entity authoring,
// preview hierarchy, CDO lookup, loading, opening, compiling or saving.
const harness = String.raw`
import json, sys, types
calls = []
class Object:
    def __init__(self, path, class_path):
        self.path, self.class_path = path, class_path
    def get_path_name(self):
        calls.append('identity.path')
        return self.path
    def get_name(self):
        calls.append('identity.name')
        return self.path.rsplit('.', 1)[-1]
    def get_class(self):
        calls.append('identity.class')
        return Object(self.class_path, '/Script/CoreUObject.Class')
    def modify(self): raise AssertionError('mutation')
    def generated_class(self): raise AssertionError('generated class / CDO')
    def get_root_entity(self): raise AssertionError('preview hierarchy')
    def get_components(self): raise AssertionError('component hierarchy')
class ToolsetLibrary:
    @staticmethod
    def list_struct_properties(cls):
        calls.append('visible.schema')
        return '{}'
fake = types.ModuleType('unreal')
fake.Object, fake.ToolsetLibrary = Object, ToolsetLibrary
sys.modules['unreal'] = fake
namespace = {}
with open(sys.argv[1], encoding='utf-8') as stream:
    exec(compile(stream.read(), sys.argv[1], 'exec'), namespace)
assert calls == [], 'Import must be inert'
inspect = namespace['inspect_actual_prefab_editor_metadata']
path = '/Example/Items/PF_Item.PF_Item'
asset = Object(path, '/Script/Entity.EntityPrefab')
editor = Object('/Engine/Transient.EntityPrefabEditor_0', '/Script/EntityPrefabEditor.EntityPrefabEditor')
scenario = sys.argv[2]
if scenario == 'numeric': editor = 157947484
if scenario == 'cdo': editor.path = '/Script/EntityPrefabEditor.Default__EntityPrefabEditor'
if scenario == 'wrong_editor': editor.class_path = '/Script/Other.Editor'
if scenario == 'wrong_path': asset.path = '/Example/Items/Other.Other'
if scenario == 'wrong_asset': asset.class_path = '/Script/Engine.Blueprint'
try:
    result = inspect(editor, asset, path, observed_editor_id=157947484)
    print(json.dumps({'result':result, 'calls':calls}))
except (TypeError, ValueError) as exc:
    print(json.dumps({'error_type':type(exc).__name__, 'error':str(exc), 'calls':calls}))
`;

function observe(scenario) {
  const run = spawnSync(python, ['-B', '-c', harness, script, scenario], {
    encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  return JSON.parse(run.stdout);
}

describe('read-only actual prefab editor metadata observer', () => {
  it('does not resolve a numeric editor ID or request a schema', () => {
    const output = observe('numeric');
    assert.equal(output.error_type, 'TypeError');
    assert.match(output.error, /numeric editor ID is insufficient/);
    assert.deepEqual(output.calls, []);
  });

  it('rejects the editor CDO before reading its schema', () => {
    const output = observe('cdo');
    assert.match(output.error, /class default object/);
    assert.ok(!output.calls.includes('visible.schema'));
  });

  for (const scenario of ['wrong_editor', 'wrong_path', 'wrong_asset']) {
    it('rejects ' + scenario + ' without invoking authoring or schema APIs', () => {
      const output = observe(scenario);
      assert.equal(output.error_type, 'ValueError');
      assert.ok(!output.calls.includes('visible.schema'));
    });
  }

  it('reports metadata without claiming preview access or editor/asset association', () => {
    const output = observe('actual');
    assert.equal(output.result.observed_editor_id, 157947484);
    assert.equal(output.result.editor_visible_property_schema, '{}');
    assert.match(output.result.editor_asset_association, /not independently proven/);
    assert.equal(output.result.preview_root_inspected, false);
    assert.equal(output.result.authoring_performed, false);
    assert.equal(output.result.saved, false);
    assert.deepEqual(new Set(output.calls), new Set([
      'identity.path', 'identity.class', 'identity.name', 'visible.schema',
    ]));
  });
});

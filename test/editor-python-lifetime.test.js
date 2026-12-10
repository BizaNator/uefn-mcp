import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { buildGetProjectInfo } from '../src/get-project-info.js';
import { buildSaveEditor } from '../src/asset-tools.js';

// Execute the actual emitted Python in the relay's persistent-dict model.
// Fake wrappers have weakrefs, so string/regex checks cannot hide a leak.
const lifetimeProbe = String.raw`
import json, sys, types, weakref
payload = json.load(sys.stdin)
mode = payload['mode']
refs = []
state = {'saved': False, 'save_calls': 0, 'fallback_calls': 0}
class Package:
    def __init__(self, name):
        self.name = name
        refs.append(weakref.ref(self))
    def get_name(self):
        return self.name
class World:
    def __init__(self):
        self.package = Package('/CityOfBrains/CityOfBrains')
        refs.append(weakref.ref(self))
    def get_path_name(self):
        return '/CityOfBrains/CityOfBrains.CityOfBrains'
    def get_name(self):
        if mode == 'project_error':
            raise RuntimeError('injected world result error')
        return 'CityOfBrains'
def dirty_map():
    return [] if state['saved'] or mode == 'save_empty' else [Package('MapPackage')]
def dirty_content():
    if mode == 'save_uncaught_error':
        raise RuntimeError('injected dirty content error')
    return [] if state['saved'] or mode == 'save_empty' else [Package('ContentPackage')]
def save_packages(packages, only_dirty):
    state['save_calls'] += 1
    if mode == 'save_fallback_error':
        raise RuntimeError('injected save error')
    state['saved'] = True
    return True
def save_dirty_packages(save_map, save_content):
    state['fallback_calls'] += 1
    raise RuntimeError('injected fallback error')
unreal = types.ModuleType('unreal')
unreal.EditorActorSubsystem = type('EditorActorSubsystem', (), {})
unreal.get_editor_subsystem = lambda cls: cls()
unreal.EditorLevelLibrary = types.SimpleNamespace(get_editor_world=World)
unreal.Paths = types.SimpleNamespace(project_dir=lambda: 'C:/CityOfBrains/')
unreal.AssetRegistryHelpers = types.SimpleNamespace(get_asset_registry=lambda: object())
unreal.EditorLoadingAndSavingUtils = types.SimpleNamespace(
    get_dirty_map_packages=dirty_map, get_dirty_content_packages=dirty_content,
    save_packages=save_packages, save_dirty_packages=save_dirty_packages)
sys.modules['unreal'] = unreal
peer = object()
async_handle = object()
namespace = {'peer_owned': peer, 'intentional_async_handle': async_handle,
             '_w': peer, '_maps': peer, '_EAS': peer}
error = None
try:
    exec(compile(payload['script'], '<actual-generated-tool>', 'exec'), namespace)
except Exception as exc:
    error = str(exc)
# Do not call gc.collect(): the wrapper must release UObject refs immediately,
# before a following map-load call can trigger Unreal's world leak check.
assert all(ref() is None for ref in refs), 'generated Python retained world/package wrappers'
assert namespace['peer_owned'] is peer
assert namespace['intentional_async_handle'] is async_handle
assert namespace['_w'] is peer and namespace['_maps'] is peer and namespace['_EAS'] is peer
assert not any(key.startswith('_uefn_mcp_call_') for key in namespace), 'temporary wrapper survived'
result = namespace.pop('RESULT', None)
json.dumps(result)  # The tool result must remain wire-safe, not a UObject.
print(json.dumps({'result': result, 'error': error, 'state': state, 'released': len(refs)}))
`;

function probe(script, mode) {
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const result = spawnSync(python, ['-c', lifetimeProbe], {
    input: JSON.stringify({ script, mode }), encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout);
}

describe('synchronous editor tool UObject lifetime', () => {
  it('get_project_info releases the world and package without touching peer state', () => {
    const out = probe(buildGetProjectInfo(), 'project_success');
    assert.equal(out.released, 2);
    assert.equal(out.error, null);
    assert.equal(out.result.world_name, 'CityOfBrains');
    assert.equal(out.result.world_path, '/CityOfBrains/CityOfBrains.CityOfBrains');
  });

  it('get_project_info removes its wrapper and releases refs on an uncaught result error', () => {
    const out = probe(buildGetProjectInfo(), 'project_error');
    assert.equal(out.released, 2);
    assert.equal(out.error, 'injected world result error');
  });

  it('save_editor releases initial and post-save package lists after success', () => {
    const out = probe(buildSaveEditor(), 'save_success');
    assert.equal(out.released, 2);
    assert.equal(out.result.saved, true);
    assert.equal(out.state.save_calls, 1);
    assert.equal(out.result.remaining_map + out.result.remaining_content, 0);
  });

  it('save_editor keeps the empty-dirty fast path and performs no save', () => {
    const out = probe(buildSaveEditor(), 'save_empty');
    assert.equal(out.result.skipped, 'nothing dirty');
    assert.equal(out.state.save_calls, 0);
    assert.equal(out.released, 0);
  });

  it('save_editor releases package lists when both save and fallback fail', () => {
    const out = probe(buildSaveEditor(), 'save_fallback_error');
    assert.equal(out.released, 4);
    assert.equal(out.result.saved, false);
    assert.equal(out.state.save_calls, 1);
    assert.equal(out.state.fallback_calls, 1);
    assert.match(out.result.error, /injected save error.*injected fallback error/);
  });

  it('save_editor removes its wrapper after a getter raises outside its save try', () => {
    const out = probe(buildSaveEditor(), 'save_uncaught_error');
    assert.equal(out.released, 1);
    assert.equal(out.error, 'injected dirty content error');
  });

  it('save_editor preserves content-only selection and its result flags', () => {
    const out = probe(buildSaveEditor({ saveMapPackages: false, saveContentPackages: true }), 'save_success');
    assert.equal(out.released, 1);
    assert.equal(out.result.save_map_packages, false);
    assert.equal(out.result.save_content_packages, true);
    assert.equal(out.result.dirty_map, 0);
    assert.equal(out.result.dirty_content, 1);
  });
});

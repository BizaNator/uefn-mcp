// VISL-427: unit tests for first-class editor/asset snippet builders.
// These assert the generated Python (no live UEFN): API names, JSON escaping,
// and identifier-only actor_class (no code injection).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { readdirSync, readFileSync } from 'fs';
import { buildGetSelectedActors } from '../src/get-selected-actors.js';
import { buildSelectActors } from '../src/select-actors.js';
import { buildFocusSelected } from '../src/focus-selected.js';
import { buildLookAt } from '../src/look-at.js';
import { buildDeleteActors } from '../src/delete-actors.js';
import { buildSpawnActorClass } from '../src/spawn-actor-class.js';
import { buildGetViewportCamera } from '../src/get-viewport-camera.js';
import { buildSetViewportCamera } from '../src/set-viewport-camera.js';
import { buildGetProjectInfo } from '../src/get-project-info.js';
import { buildGetLevelInfo } from '../src/get-level-info.js';
import { buildPingEditor } from '../src/ping-editor.js';
import { buildDeleteActor, buildPlaceDevice } from '../src/editor-tools.js';
import { buildListVerseDevices, buildPlaceVerseDevice } from '../src/place-verse-device.js';
import { buildSetActorProperties } from '../src/set-actor-properties.js';
import { buildGetSelectedAssets } from '../src/get-selected-assets.js';
import { buildGetAssetInfo } from '../src/get-asset-info.js';
import { buildDoesAssetExist } from '../src/does-asset-exist.js';
import { buildRenameAsset } from '../src/rename-asset.js';
import { buildDuplicateAsset } from '../src/duplicate-asset.js';
import { buildDeleteAsset } from '../src/delete-asset.js';
import { buildSaveAsset } from '../src/save-asset.js';
import { buildSearchAssets } from '../src/search-assets.js';
import { buildListAssets, buildSetActorProperty, buildSaveEditor } from '../src/asset-tools.js';

function has(src, needle) {
  assert.ok(src.includes(needle), `expected snippet to contain ${JSON.stringify(needle)}`);
}

function notHas(src, needle) {
  assert.ok(!src.includes(needle), `expected snippet NOT to contain ${JSON.stringify(needle)}`);
}

describe('selection / camera / health builders', () => {
  it('get_selected_actors uses EditorActorSubsystem selection', () => {
    const src = buildGetSelectedActors();
    has(src, 'get_selected_level_actors');
    has(src, '_actor_full');
  });

  it('select_actors JSON-escapes identifiers and supports addToSelection', () => {
    const src = buildSelectActors({
      identifiers: ['Cube"1', "Wall'A"],
      addToSelection: true,
    });
    has(src, 'set_selected_level_actors');
    has(src, JSON.stringify('Cube"1'));
    has(src, 'add_to_selection');
    has(src, 'True');
  });

  it('focus_selected frames via set_level_viewport_camera_info', () => {
    const src = buildFocusSelected();
    has(src, 'get_selected_level_actors');
    has(src, 'set_level_viewport_camera_info');
    has(src, 'No actors selected');
  });

  it('look_at selects named actors then frames; empty ids reuse focus_selected', () => {
    const named = buildLookAt({ identifiers: ['Button"1', 'Ramp'] });
    has(named, 'set_selected_level_actors');
    has(named, 'set_level_viewport_camera_info');
    has(named, JSON.stringify('Button"1'));
    has(named, 'None of those actors are in the level');
    const current = buildLookAt({});
    has(current, 'No actors selected');
    has(current, 'get_selected_level_actors');
  });

  it('delete_actors batches identifiers and reports missing', () => {
    const src = buildDeleteActors({ identifiers: ['A', 'B'] });
    has(src, 'destroy_actor');
    has(src, JSON.stringify('A'));
    has(src, JSON.stringify('B'));
    has(src, '_missing');
    // single-actor helper still exists and is distinct
    const single = buildDeleteActor({ identifier: 'OnlyOne' });
    has(single, JSON.stringify('OnlyOne'));
    notHas(single, '_missing');
  });

  it('spawn_actor_class uses getattr(unreal, Name) for engine classes', () => {
    const src = buildSpawnActorClass({
      actorClass: 'PointLight',
      location: [10, 20, 30],
      label: 'KeyLight',
    });
    has(src, 'getattr(unreal, "PointLight"');
    has(src, 'spawn_actor_from_class');
    has(src, JSON.stringify('KeyLight'));
    has(src, '10');
    // place_device remains the content-path path
    const device = buildPlaceDevice({ classPath: '/Game/Creative/Devices/Foo.Foo_C' });
    has(device, 'load_class');
    notHas(device, 'getattr(unreal');
  });

  it('place_verse_device uses load_asset + spawn_actor_from_object, not spawn_actor_from_class', () => {
    const src = buildPlaceVerseDevice({
      verseClass: 'loot_spawner_controller',
      location: [1, 2, 3],
      label: 'LootCtrl',
    });
    has(src, 'spawn_actor_from_object');
    has(src, 'EditorAssetLibrary.load_asset');
    has(src, 'VerseClass');
    has(src, JSON.stringify('loot_spawner_controller'));
    has(src, JSON.stringify('LootCtrl'));
    notHas(src, 'spawn_actor_from_class');
    const listed = buildListVerseDevices({ filter: 'loot_spawner' });
    has(listed, 'class_names=["VerseClass"]');
    has(listed, '/_Verse');
    has(listed, 'task_');
    has(listed, JSON.stringify('loot_spawner'));
    const creative = buildPlaceVerseDevice({
      verseClass: '/Game/Creative/Devices/Button/BP_Creative_Button.BP_Creative_Button_C',
    });
    has(creative, 'place_device');
    has(creative, 'looks like a Fortnite creative device');
  });

  it('spawn_actor_class rejects non-identifier class names (no injection)', () => {
    const src = buildSpawnActorClass({ actorClass: 'PointLight; import os' });
    has(src, 'Invalid actor_class');
    notHas(src, 'import os');
    notHas(src, 'getattr(unreal, "PointLight;');
  });

  it('viewport camera get/set call EditorLevelLibrary', () => {
    const get = buildGetViewportCamera();
    has(get, 'get_level_viewport_camera_info');
    const set = buildSetViewportCamera({ location: [1, 2, 3], rotation: [-15, 90, 0] });
    has(set, 'set_level_viewport_camera_info');
    has(set, '[1,2,3]');
    has(set, '[-15,90,0]');
    const partial = buildSetViewportCamera({ location: [0, 0, 100] });
    has(partial, '_rot_in = None');
  });

  it('rotations map [pitch, yaw, roll] by keyword (unreal.Rotator positional order is roll, pitch, yaw)', () => {
    // Positional Rotator(pitch, yaw, roll) put the camera pitch into roll (set_viewport_camera [-22,0,0] -> roll -22).
    const set = buildSetViewportCamera({ location: [1, 2, 3], rotation: [-15, 90, 0] });
    has(set, 'unreal.Rotator(pitch=float(_rot_in[0]), yaw=float(_rot_in[1]), roll=float(_rot_in[2]))');
    const srcDir = new URL('../src/', import.meta.url);
    for (const f of readdirSync(srcDir).filter((n) => n.endsWith('.js'))) {
      const text = readFileSync(new URL(f, srcDir), 'utf8');
      for (const m of text.matchAll(/unreal\.Rotator\(([^)]*)\)/g)) {
        const args = m[1].trim();
        const zero = /^0(\.0)?\s*,\s*0(\.0)?\s*,\s*0(\.0)?$/.test(args);
        assert.ok(!args || zero || /\b(pitch|yaw|roll)=/.test(args), `${f}: positional unreal.Rotator(${args})`);
      }
    }
  });

  it('get_project_info / get_level_info / ping_editor are game-thread health', () => {
    const proj = buildGetProjectInfo();
    has(proj, 'Paths.project_dir');
    has(proj, 'content_root');
    has(proj, 'get_editor_world');
    const level = buildGetLevelInfo();
    has(level, 'actor_count');
    has(level, '_all_actors');
    const ping = buildPingEditor();
    has(ping, '"ok": True');
    has(ping, '"relay": "ok"');
  });
});

describe('asset / batch-property builders', () => {
  it('set_actor_properties writes a map and coerces Vector/Rotator', () => {
    const src = buildSetActorProperties({
      identifier: 'Prop"1',
      properties: { hidden: true, tags: 'x' },
    });
    has(src, 'set_editor_property');
    has(src, JSON.stringify('Prop"1'));
    has(src, 'hidden');
    has(src, 'json.loads');
    has(src, 'def _coerce');
    has(src, 'unreal.Vector');
    // single-property tool still exists
    const one = buildSetActorProperty({ identifier: 'A', property: 'hidden', value: false });
    has(one, 'set_editor_property');
    notHas(one, 'for _prop, _val in');
  });

  it('Content Browser helpers use EditorAssetLibrary / EditorUtilityLibrary', () => {
    has(buildGetSelectedAssets(), 'EditorUtilityLibrary.get_selected_assets');
    const info = buildGetAssetInfo({ assetPath: '/Game/Foo"Bar' });
    has(info, 'find_asset_data');
    has(info, JSON.stringify('/Game/Foo"Bar'));
    const exists = buildDoesAssetExist({ assetPath: '/Game/X' });
    has(exists, 'does_asset_exist');
    const rename = buildRenameAsset({ oldPath: '/Game/A', newPath: '/Game/B' });
    has(rename, 'rename_asset');
    const dup = buildDuplicateAsset({ sourcePath: '/Game/A', destPath: '/Game/C' });
    has(dup, 'duplicate_asset');
    const del = buildDeleteAsset({ assetPath: '/Game/A' });
    has(del, 'delete_asset');
    const save = buildSaveAsset({ assetPath: '/Game/A' });
    has(save, 'save_asset');
  });

  it('search_assets defaults to /Game any-class, unlike list_assets prop defaults', () => {
    const search = buildSearchAssets({ keyword: 'glass', className: '', recursive: false });
    has(search, '"/Game"');
    has(search, 'recursive_paths=False');
    has(search, 'class_names=[_cls] if _cls else []');
    const listed = buildListAssets({});
    has(listed, '/Game/Creative/Sets');
    has(listed, 'BlueprintGeneratedClass');
  });

  it('save_editor force-saves dirty packages with no dialog', () => {
    const src = buildSaveEditor({});
    has(src, 'get_dirty_map_packages');
    has(src, 'get_dirty_content_packages');
    has(src, 'save_packages');
    has(src, 'save_dirty_packages');
    notHas(src, 'save_dirty_packages_with_dialog');
    notHas(src, 'save_packages_with_dialog');
    // MJ26: the forced pre-save reports which packages it wrote.
    has(src, '"saved_names": _pkg_names(_dirty)');
    has(src, '"saved_names_truncated"');
    const contentOnly = buildSaveEditor({ saveMapPackages: false, saveContentPackages: true });
    has(contentOnly, 'False');
    has(contentOnly, 'True');
  });
});

describe('generated snippets are valid Python', () => {
  const snippets = [
    buildGetSelectedActors(),
    buildSelectActors({ identifiers: ['A'] }),
    buildFocusSelected(),
    buildLookAt({ identifiers: ['A'] }),
    buildLookAt({}),
    buildDeleteActors({ identifiers: ['A', 'B'] }),
    buildSpawnActorClass({ actorClass: 'CameraActor', label: 'Cam' }),
    buildSpawnActorClass({ actorClass: 'not a class!' }),
    buildGetViewportCamera(),
    buildSetViewportCamera({ location: [0, 0, 100] }),
    buildGetProjectInfo(),
    buildGetLevelInfo(),
    buildPingEditor(),
    buildSetActorProperties({ identifier: 'A', properties: { hidden: true } }),
    buildGetSelectedAssets(),
    buildGetAssetInfo({ assetPath: '/Game/Foo' }),
    buildDoesAssetExist({ assetPath: '/Game/Foo' }),
    buildRenameAsset({ oldPath: '/Game/A', newPath: '/Game/B' }),
    buildDuplicateAsset({ sourcePath: '/Game/A', destPath: '/Game/B' }),
    buildDeleteAsset({ assetPath: '/Game/A' }),
    buildSaveAsset({ assetPath: '/Game/A' }),
    buildSearchAssets({ directory: '/Game/Materials', className: 'Material', limit: 10 }),
    buildSaveEditor({}),
    buildSaveEditor({ saveMapPackages: false, saveContentPackages: true }),
    buildListVerseDevices({ filter: 'loot' }),
    buildPlaceVerseDevice({ verseClass: 'loot_spawner_controller', location: [0, 0, 100] }),
    buildPlaceVerseDevice({ verseClass: '/Game/Creative/Devices/Button/BP_Creative_Button.BP_Creative_Button_C' }),
  ];

  it('python3 compile() accepts every builder output', () => {
    const py = process.platform === 'win32' ? 'python' : 'python3';
    for (let i = 0; i < snippets.length; i++) {
      const r = spawnSync(py, ['-c', 'import sys; compile(sys.stdin.read(), "<snippet>", "exec")'], {
        input: snippets[i],
        encoding: 'utf8',
      });
      assert.equal(r.status, 0, `snippet ${i} failed to compile:\n${r.stderr}\n---\n${snippets[i].slice(0, 400)}`);
    }
  });
});

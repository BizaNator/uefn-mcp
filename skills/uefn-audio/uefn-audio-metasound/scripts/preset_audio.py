"""Editor-Python recipe: inspect/create/repair MetaSound presets from an explicit manifest.

Globals: CONFIG_PATH, APPLY=False, RECEIPT (optional). Run with run_editor_python.
No package deletion, automatic looping-template choice, or blanket save.

Example manifest (placeholder project only; parent is selected in the hosted playbook):
{"mount":"/ExampleProject","parent":"/<preset-parent>","author":"preset recipe","cues":[{"asset":"/ExampleProject/Audio/MSS_Cue","wave":"/ExampleProject/Audio/SW_Cue","float_inputs":{"ExampleFloat":0}}]}
"""
import json
from pathlib import Path
import unreal


def require_success(result, operation):
    if result != unreal.MetaSoundBuilderResult.SUCCEEDED:
        raise RuntimeError(operation + ': ' + str(result))


def configure_presets(config, apply=False):
    mount = config['mount'].rstrip('/')
    if not mount.startswith('/') or mount == '/Game':
        raise ValueError('Supply the actual shipping plugin mount, not /Game')
    parent_path = config['parent']
    parent = unreal.load_asset(parent_path)
    if not isinstance(parent, unreal.MetaSoundSource):
        raise RuntimeError('Missing explicitly selected parent: ' + parent_path)
    editor = unreal.get_editor_subsystem(unreal.MetaSoundEditorSubsystem)
    subsystem = unreal.get_engine_subsystem(unreal.MetaSoundBuilderSubsystem)
    parent_builder, result = editor.find_or_begin_building(parent)
    require_success(result, 'inspect parent')
    names, result = parent_builder.get_graph_input_names()
    require_success(result, 'parent inputs')
    names = {str(name) for name in names}
    # Validate every target and wave before the first write.
    targets = [cue['asset'] for cue in config['cues']]
    if len(set(targets)) != len(targets) or parent_path in targets:
        raise ValueError('Repeated target or attempt to overwrite parent')
    for cue in config['cues']:
        if not cue['asset'].startswith(mount + '/') or not cue['wave'].startswith(mount + '/'):
            raise ValueError('Target or wave outside the declared plugin mount')
        if not isinstance(unreal.load_asset(cue['wave']), unreal.SoundWave):
            raise RuntimeError('Missing source wave: ' + cue['wave'])
        existing = unreal.load_asset(cue['asset'])
        if existing is not None and not isinstance(existing, unreal.MetaSoundSource):
            raise RuntimeError('Existing target is not a MetaSoundSource: ' + cue['asset'])
        for key in ['Sounds'] + list(cue.get('float_inputs', {})):
            if key not in names:
                raise RuntimeError('Parent does not expose required input: ' + key)
    report = {'applied': apply, 'parent': parent_path, 'parent_inputs': sorted(names),
              'assets': [], 'listening_verified': False, 'valkyrie_verified': False}
    def checkpoint():
        if globals().get('RECEIPT'):
            Path(RECEIPT).write_text(json.dumps(report, indent=2), encoding='utf-8')
    checkpoint()
    for cue in config['cues']:
        asset = unreal.load_asset(cue['asset'])
        entry = {'asset': cue['asset'], 'wave': cue['wave'], 'exists': asset is not None}
        report['assets'].append(entry)
        checkpoint()
        if apply:
            if asset is not None:
                builder, result = editor.find_or_begin_building(asset)
                require_success(result, 'existing asset builder')
                require_success(builder.convert_to_preset(parent), 'convert existing asset to preset')
            else:
                builder, result = subsystem.create_source_preset_builder(cue['asset'].rsplit('/', 1)[1], parent)
                require_success(result, 'new preset builder')
            wave = unreal.load_asset(cue['wave'])
            require_success(builder.set_graph_input_default('Sounds', subsystem.create_object_array_meta_sound_literal([wave])), 'wave override')
            for key, value in cue.get('float_inputs', {}).items():
                literal, _ = subsystem.create_float_meta_sound_literal(float(value))
                require_success(builder.set_graph_input_default(key, literal), 'override ' + key)
            if asset is None:
                directory, name = cue['asset'].rsplit('/', 1)
                asset, result = editor.build_to_asset(builder, config.get('author', 'MetaSound preset recipe'), name, directory)
                require_success(result, 'build new preset')
            document = asset.get_editor_property('root_metasound_document').export_text()
            if 'MetaSoundFrontendPresetTemplate' not in document or parent_path not in document:
                raise RuntimeError('Preset parent readback failed: ' + cue['asset'])
            if cue['wave'] not in document:
                raise RuntimeError('Wave override readback failed: ' + cue['asset'])
            entry['document'] = document
            entry['saved'] = bool(unreal.EditorAssetLibrary.save_loaded_asset(asset, False))
            if not entry['saved']:
                raise RuntimeError('Exact package save failed: ' + cue['asset'])
        checkpoint()
    report['ok'] = True
    return report


if 'CONFIG_PATH' in globals():
    RESULT = configure_presets(json.loads(Path(CONFIG_PATH).read_text(encoding='utf-8')), globals().get('APPLY', False))
    if globals().get('RECEIPT'):
        Path(RECEIPT).write_text(json.dumps(RESULT, indent=2), encoding='utf-8')

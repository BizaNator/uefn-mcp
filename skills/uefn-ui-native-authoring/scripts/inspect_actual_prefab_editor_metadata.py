"""Read-only contract observer; import is inert.

Parent must pass the actual native AssetEditor object obtained from an existing
verified tool. Numeric Slate/editor IDs are metadata, not object resolvers.
No CDO, generated class, entity hierarchy, opening, insertion, compile or save.
"""
import unreal


def inspect_actual_prefab_editor_metadata(editor_object, asset_object,
                                         expected_asset_path,
                                         observed_editor_id=None):
    if not isinstance(editor_object, unreal.Object):
        raise TypeError('Actual native editor UObject required; numeric editor ID is insufficient')
    if not isinstance(asset_object, unreal.Object):
        raise TypeError('Actual already-retained prefab asset UObject required')
    editor_class = editor_object.get_class().get_path_name()
    editor_path = editor_object.get_path_name()
    if editor_class != '/Script/EntityPrefabEditor.EntityPrefabEditor':
        raise ValueError('Unexpected native editor class: ' + editor_class)
    if editor_object.get_name().startswith('Default__'):
        raise ValueError('Editor class default object is not the actual asset editor')
    if asset_object.get_path_name() != expected_asset_path:
        raise ValueError('Exact retained asset path mismatch')
    if asset_object.get_class().get_path_name() != '/Script/Entity.EntityPrefab':
        raise ValueError('Exact retained asset is not EntityPrefab')
    methods = {}
    for name in sorted(dir(type(editor_object))):
        if name.startswith('_'):
            continue
        if any(word in name.lower() for word in ('prefab', 'preview', 'root',
                                                'entity', 'component', 'apply',
                                                'commit', 'save', 'editor')):
            value = getattr(type(editor_object), name, None)
            if callable(value):
                methods[name] = str(getattr(value, '__doc__', '') or '')
    return {
        'mode': 'read_only_actual_editor_metadata',
        'editor': {'path':editor_path, 'class':editor_class},
        'asset': {'path':asset_object.get_path_name(),
                  'class':asset_object.get_class().get_path_name()},
        'observed_editor_id':observed_editor_id,
        'editor_asset_association': 'parent-supplied; not independently proven by object metadata',
        'editor_visible_property_schema':str(unreal.ToolsetLibrary.list_struct_properties(editor_object.get_class())),
        'editor_method_docs': methods,
        'preview_root_inspected':False,
        'authoring_performed':False,
        'saved':False,
    }

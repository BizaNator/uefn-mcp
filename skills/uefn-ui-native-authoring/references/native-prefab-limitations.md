# Native prefab editor authoring limits

These original CLIENT observations come from EROS Fortnite/UEFN 42.30
CL58557680. Verify the exposed contracts on the destination build. They do not
replace the hosted itemization playbook or claim a new MCP preview-root API.

An EntityPrefab is a specialized Blueprint. Its generated CDO is different from
an open prefab editor's actual preview root. A valid EntityScriptHandle does not
prove correct authoring ownership or that preview changes will persist.

## Exposed API versus missing evidence

- PinballToolsEditor SceneGraphScriptSubsystem is editor-only and its doc labels
  prefab support WIP. `get_level_editor_selection()` targets the level editor;
  its signature takes no asset-editor ID.
- EntityScriptHandle exposes `get_or_create_component_by_type(component_type)`
  and `add_component(component_handle)`. Establish the actual authoring entity
  and documented commit/save path before using them for a prefab preview.
- The retained EntityPrefabEditor/MenuContext reflection had empty exposed
  property schemas and no preview/root/commit methods beyond generic Object.
  That receipt inspected class metadata, not the actual live asset editor; it
  does not establish absence of internal C++ APIs.
- `create_prefab_from_entities(entities, prefab)` documents replacing level
  entities with a prefab instance. It is a separate scene-authoring workflow,
  not retrieval of an already-open prefab editor's preview.
- Installed Epic `ObjectTools._get_instance_object` returns a generated CDO
  whenever its argument is a Blueprint. Generic get/set properties on an
  EntityPrefab therefore must not substitute for actual preview access.

## Full package path and partial operation recovery

On this build, `create_empty_prefab(prefab_name, package_path)` expects the
**full desired package path**, including the asset name. For a chosen new
destination `/YourProject/Items/PF_Item`, the arguments are `PF_Item` and
`/YourProject/Items/PF_Item`; verify the returned exact object path before save.
Passing only `/YourProject/Items` created an object in that package rather than
the intended folder. The retained City operation corrected its newly created
asset with a scoped rename and saved an EMPTY prefab; no item or identity
components were added. The ordinary +Component popup opened but dismissed on
typing/clicking without selection, including after SkipValidation. An empty
saved package is not populated item-prefab or runtime inventory acceptance.

A native timeout is not cancellation. Inspect the named progress/error receipt
and original operation before resuming. If creation or rename already happened,
finish that retained object instead of replaying the additive operation. Read
actual component-tree state before save, and verify persisted components after
a supported commit/reload independently from a successful API return.

## Read-only metadata observer

`scripts/inspect_actual_prefab_editor_metadata.py` is an inert-on-import helper
for the existing editor-Python integration. Call its function only with the
actual native EntityPrefabEditor object returned by a verified existing tool
and the already-retained prefab asset object. The optional numeric editor ID
is recorded as context; it is not an object lookup or preview-root resolver.
The observer rejects numeric-only handles, an editor CDO, wrong editor class
and mismatched asset path/class. It reads base-object identity, visible property
schema and method documentation only. It never opens an editor, inspects a CDO
or hierarchy, inserts components, compiles or saves. It explicitly labels the
editor/asset association parent-supplied, not independently proven by metadata.

If current tools do not return the actual editor object, this helper cannot be
used to bridge that gap. Use the ordinary prefab editor UI or a separately
reviewed documented authoring route within the owner's scope. Do not guess a
UFunction or unwrap private pointers from a Slate/window ID.

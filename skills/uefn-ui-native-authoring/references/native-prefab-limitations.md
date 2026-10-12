# Native prefab editor authoring limits

These original CLIENT observations come from test-workstation Fortnite/UEFN 42.30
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

## Compiled prefab symbol versus populated runtime instance

Inspect a freshly constructed, unattached instance with the current digest's
entity/component query APIs before admitting it to a runtime fixture. Record
component types, child counts and traversal limits; a compiled prefab symbol
does not prove the instance contains the expected meshes or behavior.

Test run R39's `Prefab_ToolBox_SG{}` runtime inspection returned exactly two
entities: a root and one leaf child, each with only a transform component.
Neither contained a mesh or the expected interaction/movement behavior. That
complete two-node readback did not support a wrapper hiding the expected body
or lazy materialization on attachment. Local City conversion notes reported
component stripping during Python prefab conversion and a need for subsequent
prefab-editor completion. That note was consistent with the observed missing
contents; it did not establish the historical cause of this asset's state.
Do not attach a rejected instance to speculate that missing contents will appear.

R40 instead authored a separate disposable runtime factory using the exact
exported `SM_Prop_ToolBox_01_Vcol` and `SM_Prop_ToolBox_Lid_01_Vcol` mesh
subclasses from the current asset digest, with explicit components and child
ownership. It did not repair the saved prefab or instantiate the internal base
`mesh_component`. The retained `r40-native-build.json` completed with **0 errors
and 72 warnings**. At this checkpoint, the factory had compile evidence only;
its runtime hierarchy, rendering, alignment, actions and cleanup were still
unverified. Keep those acceptance steps separate and use current exported
types, rather than copying these project-specific class names into another island.

### Engine-added tag backing and component provenance

R41 module 1979's controlled runtime snapshots at 2026-10-03 13:32:13 UTC
showed root components **4 -> 5** and lid components **3 -> 4**, with only
`AddTag` between each node's snapshots. The opaque `ToDiagnostic` output named
the additional object `tag_component`. The exact body/lid meshes, interaction
owner, inspect metadata, movement component and expected tags were present;
the strict allowlist still rejected the unknown component before attachment.
This established tag backing in those controlled fresh instances, not the
cause of the earlier saved prefab's missing contents or working interaction.

R42 handles that backing object through component **identity provenance**
around each controlled `AddTag`, rather than a private type cast or parsed
diagnostic name: require a singleton added component, its owning `Entity`, and
current membership in that entity's component list. Accept only that captured
backing object alongside the explicit factory's known components; retain
rejection of unrelated extras.
Diagnostic strings remain observations, not a stable type/API contract. R42
compiled with **0 errors and 72 warnings**. In module 1980, the controlled
instance was admitted and attached at 2026-10-03 13:51:57.288 UTC. Its shared
world card showed Open/Inspect/Search. Local E selection executed Open at
13:54:15.018, routed the canonical Search tag-driven handler at 13:54:15.104,
and visibly lifted the lid while the body stayed stationary. The 180-second
expiry removed the owned fixture and card at 13:54:57.342.

This was partial runtime proof: Down focus remained on Open in two observed
attempts, and the lid stayed raised beyond its configured eight-second
auto-close. Inspect, explicit Close and cancellation were not accepted; the
player-height fixture placement was not a ground solve. Do not report full
interaction/lifecycle acceptance or repair of the saved prefab. Its missing
contents' historical cause remains unknown.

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

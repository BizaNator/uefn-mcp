---
name: scene-graph-author
description: Author UEFN Scene Graph entities (and turn them into a prefab) from a JSON spec in the live editor with author_scene_graph_entities. Use when creating entities with components and property values (items, interactables, props), setting a Verse texture field on a component, choosing a per-instance material override (including when this tool cannot serialize a material asset), or building a prefab from entities without clicking. Before inventing a camera projection, call get_skill('uefn-scene-building'). This tool does not set a camera projection property. Explains the spec schema, the Assets_texture wrapper, why message (text) fields cannot be set from tools, and the failure modes.
---

# Scene Graph entity + prefab authoring

`author_scene_graph_entities` creates Scene Graph entities, adds components, sets component properties (with a
readback of every write) and optionally groups the result into a new prefab, all against a **running UEFN
editor**. It cannot set typed message text (see "Message fields"), build a material-asset
wrapper (see "Material variation on instances"), or set a camera projection
(see "Camera projection").

Proven 2026-10-03 on UEFN 42.30 against an item-kit project. Nothing in it is item-specific.
That run covers entity creation, plain JSON properties, the texture wrapper, the message-field
limit, and prefab grouping. It does not cover material slots or material parameters.

## Material variation on instances

Scene Graph supports per-instance materials and parameter overrides on mesh
components. Expose the material and artist controls on the entity/prefab; reuse
one prefab and one shared parameterized material instead of creating a saved MI
asset or CPD setup for every color variation. Keep instance overrides independent
of shared defaults.

Hosted pointers only (do not copy those playbooks here): `get_skill('uefn-scene-building')`
for Scene Graph prefabs, scene events, and LUF transforms, `get_skill('uefn-building')`
for the building grid, piece sizes, and galleries, `get_skill('uefn-materials')` for material rules, and
`get_skill('uefn-vcol-items')` for VCOL region masks.

### What this tool can set today

`author_scene_graph_entities` (`src/scene-graph-author.js`) has three value kinds.
None of them is a material serializer. Do not invent a `$material` shorthand. The
only special keys are `$texture` and `$message` (see "Value kinds").

* **Plain JSON is a real write path.** A number, bool, string, or object is
  `JSON.stringify`'d and sent to `SetComponentProperty`, then read back with
  `GetComponentProperty`. A material *parameter* whose generated Verse property
  is already one of those kinds (a float, a bool, a color-like object) uses this
  path — the same path as `ResourceId`. Inspect the generated property name, and
  a readback on a slot that already has a value, before writing. This has **not**
  been run against a material parameter in a live editor.
* **A material asset reference has no wrapper.** A Verse `texture` field holds an
  `Assets_texture` subobject, not the texture, so `$texture` builds that subobject
  through the relay and sets `{"refPath": <wrapper>}`. This tool does not create
  an equivalent subobject for a material. A plain object such as
  `{"refPath": "/MyIsland/Materials/MI_Shared"}` is not rejected by the client:
  the non-wrapper branch forwards it as JSON text, and that `refPath` is the
  asset path you wrote, not a wrapper the tool built. Whether a mesh-component
  material slot accepts that shape is **untested**. If the slot is a Verse
  asset-wrapper type, the way `texture` is, a `refPath` to the asset is the wrong
  shape and the write fails. A `SetComponentProperty` error, or a readback that
  is not the material you set, means the serializer is missing. That is a tool
  limitation, not a Scene Graph limitation.
* **`{"$material": ...}` is not interpreted.** The key is not special. The whole
  object is sent as plain JSON, no wrapper is built, and nothing is added to
  `manual_messages`. Do not send it.

Today the only material-related write the tool will attempt is that plain-JSON
forward. It does not know how to set a material **slot** (the asset on the
instance's mesh component). Do not treat a slot write as done without a readback
that shows the asset.

### When the tool cannot set it

Stop inventing spec shapes. Use one of these:

1. **Details panel** override on that instance's mesh component (select the
   instance, set the material slot or parameter). Record it the way message text
   is recorded in `manual_messages`: entity, component, property, and the
   intended value. The tool files that list only for `$message`. Keep the
   material step as a manual checklist next to the receipt.
2. **Runtime Verse** that assigns the material or the parameter on the instance.

### How to add the missing serializer

Mirror the `$texture` path (`buildTextureWrapperPython` in `src/scene-graph-author.js`)
through the relay. Do not add a `$material` key until that path exists and has tests.

1. Confirm the wrapper class and the editor property that stores the asset.
   Texture uses `/VerseEngine/_Verse/VNI/VerseAssets.Assets_texture` and
   `assetForEditor`. Do not guess a material class from the texture name.
2. Relay Python: `load_class` the wrapper, `EditorAssetLibrary.load_asset` the
   material, `find_object` an existing subobject of a stable name or `new_object`
   under the component, `set_editor_property` the asset, return the wrapper path.
3. `SetComponentProperty` with `{"refPath": <wrapper>}`, then `GetComponentProperty`
   on the receipt — the same readback plain JSON and `$texture` already use.
4. Unit-test the Python payload the way `buildTextureWrapperPython` is tested.
   A live editor run is still required before calling the wrapper proven.

## Camera projection

**When to use:** before inventing a camera projection (`camera_projection_mode`).

Call `call_hosted_mcp` with tool `get_skill` and id `uefn-scene-building` (`list_skills` lists that id). That hosted playbook is the projection guidance. Leave it there; do not copy it into this file, and do not invent a parallel flow. Same OAuth as `search_hosted_kb`.

`author_scene_graph_entities` does not set a camera projection. `src/scene-graph-author.js` writes a component property in one of three ways, and `test/scene-graph-author.test.js` covers only those:

* plain JSON (number, bool, string, or object) — `JSON.stringify` into Epic `SetComponentProperty`, then `GetComponentProperty`
* `{"$texture": "<asset path>"}` — an `Assets_texture` wrapper, then `{"refPath": <wrapper>}`
* `{"$message": "text"}` — recorded in `manual_messages`, not written

The spec schema has no camera component and no projection property. A string or object under `properties` still takes the plain-JSON path. That path has no camera coverage, so it is not a projection write. Do not add a `$projection` key; the only special keys are `$texture` and `$message`.

Set the projection in Verse at runtime. Before writing the call, confirm the symbol on this editor with `search_digest` or `get_symbol`, and on the hosted API with `call_hosted_mcp` tool `search_verse_api`.

## Before you call it

1. `enable_toolset('scene')` (the tool lives in the `scene` group).
2. Two editor endpoints must be up, both loopback:

| Endpoint | Default | Used for |
|---|---|---|
| Epic in-editor MCP (`uefn-epic`, Streamable HTTP) | `http://127.0.0.1:8010/mcp` | `ValkyrieToolset.EntityToolset`: FindEntities, CreateEntity, AddComponent, SetComponentProperty, GetComponentProperty |
| uefn-mcp python relay (`uefn_pyrelay.py`) | `127.0.0.1:8765` | Texture wrapper objects, prefab creation (`SceneGraphScriptSubsystem`) |

   `client_status` reports both (`epic` port + Editor Preferences match, `relay`). The Epic URL resolves from the
   `epic_url` argument, then `UEFN_EPIC_MCP_URL`, then the island `.mcp.json` `uefn-epic.url`
   (`UEFN_PROJECT_PATH`), then the default. Epic toolsets need
   `bEnableToolsetsForProject = true` in the `.uefnproject` (see `skills/epic-valkyrie-mcp`).
   **If `ValkyrieToolset.EntityToolset` is missing from Epic's `list_toolsets`:** check `bEnableToolsetsForProject = true`
   in the `.uefnproject` and the engine version string. On one pair of editors, both on engine `6.0.0-58813929`
   (Release-42.30), one listed EntityToolset and the other listed neither EntityToolset nor
   `ValkyrieToolset.ValkyriePythonToolset`. `describe_toolset` on the Python toolset returned not found, so no enable
   method was exposed. Treat "enable Python, then EntityToolset appears" as unconfirmed. A matching engine version was
   already observed, so the version string alone does not explain that pair. The setting that makes the toolset appear
   is still unidentified: compare `.uefnproject`, editor per-project user settings, `.mcp.json`, and launch arguments.
   When `ValkyrieToolset.ValkyriePythonToolset` is listed, the creator-exposed enable tool on the recorded UEFN v42
   schema is `EnablePythonInUEFN` (read companion `IsPythonEnabledInUEFN`). Confirm with `describe_toolset` via
   `call_epic_mcp` (`toolset_name` `ValkyrieToolset.ValkyriePythonToolset`) and call it with `action=call`,
   `name=call_tool`, and arguments `{toolset_name, tool_name, arguments}`. Then `list_toolsets` again and
   `describe_toolset` `ValkyrieToolset.EntityToolset`. uefn-mcp `enable_toolset` toggles this client's groups (step 1
   is `scene`). The longer symptom tree is hosted: `get_skill('epic-valkyrie-mcp')` and
   `get_skill('uefn-mcp-connectivity')`.
   This client calls EntityToolset `FindEntities`, `CreateEntity`, `AddComponent`, `SetComponentProperty`, and
   `GetComponentProperty` (`src/scene-graph-author.js`). Prefab creation on the python relay uses
   `unreal.get_editor_subsystem(unreal.SceneGraphScriptSubsystem)`, then `find_entity`,
   `can_create_prefab_from_entities`, `create_empty_prefab`, and `create_prefab_from_entities`. When a field still
   cannot be set by those calls, build it visibly with computer use in the Prefab Editor or the Details panel and
   prove it with save and reload. Label that field gap as observed on one editor build.
3. Call it with `dry_run: true` first. A dry run makes no editor calls and returns `would_create` / `would_add`
   per entity.

## Spec (schema v1)

The tool's arguments are the spec plus `dry_run` (and optional `epic_url`):

```json
{"schema_version": 1,
 "entities": [{"name": "ITEM_Lantern",
               "class": "/EntityFramework/_Verse/VNI/Entity.entity",
               "transform": {"location": [0, 0, 50], "rotation": [0, 0, 0], "scale": [1, 1, 1]},
               "components": [
                 {"class": "/MyIsland/_Verse/Assets.Items-Lantern-SM_Lantern"},
                 {"class": "/EntityFramework/_Verse/VNI/Entity.icon_component",
                  "properties": {"Icon": {"$texture": "/MyIsland/Items/Lantern/T_Lantern_Icon"}}},
                 {"class": "/VersePresentation/_Verse/VNI/VersePresentation.description_component",
                  "properties": {"Name": {"$message": "Lantern"}}},
                 {"class": "/MyIsland/_Verse.Verse-Scripts-my_resource_id_component",
                  "properties": {"ResourceId": 2001}}]}],
 "prefab": {"name": "PF_ITEM_Lantern", "package_path": "/MyIsland/Items/Lantern/PF_ITEM_Lantern"},
 "dry_run": true}
```

* `class` defaults to the plain entity. `transform.rotation` is `[pitch, yaw, roll]` degrees.
* Component classes are refPaths. List them with EntityToolset `ListComponentClasses`. A mesh component class for
  a project StaticMesh (`/<Island>/_Verse/Assets.<path-with-dashes>-<SM_Name>`) only exists after the mesh is in the
  project **and** the island Verse has built since.
* Property names are the **Verse** names (`Icon`, `Name`, `ResourceId`). EntityToolset maps them to the mangled
  `__verse_0x..._NamePrivate` names itself.
* Value kinds:
  * **plain JSON** (number, bool, string, object): sent to SetComponentProperty as JSON text, then read back with
    GetComponentProperty. The receipt holds both.
  * **`{"$texture": "<asset path>"}`**: a Verse `texture` field holds an `Assets_texture` wrapper object, not the
    texture. A bare texture path is rejected. The tool creates the wrapper through the relay
    (`unreal.new_object(load_class(None, "/VerseEngine/_Verse/VNI/VerseAssets.Assets_texture"), component,
    "Assets_texture_<field>")`, sets `assetForEditor` = the texture; reuses an existing wrapper of that name) and
    sets the field to `{"refPath": <wrapper>}`.
  * **`{"$message": "text"}`**: **not settable** (next section). Recorded in `manual_messages`.
  * **material asset**: not a value kind. A `{refPath}` object is plain JSON (forwarded,
    untested on a material slot). `{"$material": ...}` is not interpreted. See "Material variation on instances".
* `prefab` (optional): runs only when every entity and property succeeded. The relay resolves each created entity
  with `SceneGraphScriptSubsystem.find_entity(level, name)` (tries the created object name, then the spec name),
  checks `can_create_prefab_from_entities`, **refuses if the prefab asset already exists**, then
  `create_empty_prefab(name, package_path)` + `create_prefab_from_entities(handles, prefab)` and saves that prefab.
  The engine groups the entities under a new parent and replaces them in the level with one prefab instance. The
  receipt returns the instance tree.

## Receipt

```json
{"ok": true, "dry_run": false, "started": "...", "finished": "...",
 "entities": [{"name": "ITEM_Lantern", "entity": "<refPath>",
               "components": [{"class": "...", "component": "<refPath>",
                               "properties": {"ResourceId": {"set": 2001, "readback": "2001"},
                                              "Icon": {"wrapper": "<path>", "set": {"$texture": "..."}, "readback": "..."},
                                              "Name": {"manual": "Lantern"}}}]}],
 "manual_messages": [{"entity": "ITEM_Lantern", "component": "<refPath>", "property": "Name", "text": "Lantern"}],
 "prefab": {"prefab": "<path>", "saved": true, "instance": {"name": "...", "children": []}},
 "errors": []}
```

`ok` is true only when `errors` is empty. A property failure is recorded and the run continues (no prefab then).
A transport failure on CreateEntity/AddComponent stops the run and returns the partial receipt with the error.
Keep receipts as evidence next to the assets they describe.

## Message fields (Name, ShortDescription, Description, interact prompts): why they are manual

Measured on 42.30:

* The field holds a `Verse_message` object. Typing a value in the Details panel creates a subobject
  `Verse_message_0` on the component. That class exposes **no reflected fields**; its text is native.
* The component also carries `__verse_0x4723AFA2_ReplicatedName {Key, DefaultText}`, which is where the text shows
  in a T3D copy. It is **protected** from Python, it is **not** an EntityToolset property, and it is **re-derived on
  paste**: pasting a T3D with a new DefaultText yields an empty one. It is a mirror, not the source.
* Creating a `Verse_message_0` subobject through the relay and pointing the field at it works, but the text inside
  stays empty.

So typed text needs either the Details panel (a computer-use step: select the entity, Details, the component,
the field; `manual_messages` is the checklist) or runtime Verse that supplies the text. Do not spend time on other
routes until a UEFN release exposes message text.

## Failure modes

| Symptom | Cause / fix |
|---|---|
| `<name>: exists` / `refusing to create a duplicate` | FindEntities found an entity whose display name starts with the spec name. Delete it or rename in the spec. |
| `Cannot reach Epic MCP ...` | Check `client_status`, the configured Epic port and Project Settings → Beta Access without restarting the editor. A connection failure does not authorize lifecycle effects. Follow the [editor lifecycle contract](../../docs/EDITOR-LIFECYCLE-SAFETY.md); retain unknown owner/dirty/relay state as a blocker. A console server-start action also needs the current owner's scope. Avoid port 8000. |
| AddComponent fails for a project mesh class | The mesh is not in the project yet, or the island Verse has not built since it was added (the `Assets.*` class is generated by the build). |
| `relay: ...` / `Cannot reach editor relay` | Relay readiness is unknown. Diagnose project Python configuration and init-script deployment without replaying timed-out work. Do not rerun setup, close or relaunch automatically; follow the [editor lifecycle contract](../../docs/EDITOR-LIFECYCLE-SAFETY.md). |
| `component or texture not found` | Wrong texture asset path, or the component refPath changed (entity deleted or undone). |
| Material slot or parameter did not stick | No material serializer. Plain `{refPath}` is forwarded and untested on a material slot. Use the Details panel on the instance's mesh component (record it like `manual_messages`) or runtime Verse. Do not invent `$material`. |
| `prefab already exists` | The tool never overwrites. Delete or rename the prefab in the Content Browser first. |
| `can_create_prefab_from_entities is false` | Entities are in different levels or data layers, or one is already a prefab instance. |
| `prefab: skipped (dry run or earlier errors)` | Fix the listed errors and re-run (delete the half-made entities first; the duplicate guard will refuse them). |
| An entity vanishes right after creation | Someone pressed Undo in the editor (creation is not one transaction). Re-run. |
| Level not saved | By design. The tool saves only the prefab asset; whoever drives the editor saves the level (`save_editor`). |

## Related

* `get_scene_graph` (scene group) to inspect entities and prefab instances afterwards.
* `skills/epic-valkyrie-mcp` for Epic toolsets and port setup.
* Hosted playbooks: `call_hosted_mcp` `get_skill('uefn-itemization')` for Scene Graph custom items.
* See also: Camera projection, above.

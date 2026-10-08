---
name: scene-graph-author
description: Author UEFN Scene Graph entities (and turn them into a prefab) from a JSON spec in the live editor with author_scene_graph_entities. Use when creating entities with components and property values (items, interactables, props), setting a Verse texture field on a component, or building a prefab from entities without clicking. Explains the spec schema, the Assets_texture wrapper, why message (text) fields cannot be set from tools, and the failure modes.
---

# Scene Graph entity + prefab authoring

`author_scene_graph_entities` creates Scene Graph entities, adds components, sets component properties (with a
readback of every write) and optionally groups the result into a new prefab, all against a **running UEFN
editor**. The only step it cannot do is typed message text (see "Message fields").

Proven 2026-10-03 on UEFN 42.30 (CityOfBrains ItemSystem item kits). Nothing in it is item-specific.

## Material variation on instances

Scene Graph supports per-instance materials and parameter overrides on mesh
components. Expose the material and artist controls on the entity/prefab; reuse
one prefab and shared parameterized material instead of creating a saved MI asset
or CPD setup for every color variation. Keep instance overrides independent of
shared defaults. VCOL masks remain a useful way to color separate regions.

This is the standard authoring workflow, not a feature requiring a capability
prototype. For an automated write, inspect the actual generated property names
and supported value serialization, then use the normal write/readback receipt.
Do not invent a `$material` shorthand: this tool's documented special wrappers are
listed below. A missing serializer is a tool limitation, not a Scene Graph limit.
Full reuse/palette guidance: hosted `get_skill('uefn-scene-building')`; material
rules: `get_skill('uefn-materials')`.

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
| `Cannot reach Epic MCP ...` | The in-editor MCP server is not running or is on another port. Check `client_status` (Epic port and Editor Preferences); start the server in UEFN; avoid port 8000. |
| AddComponent fails for a project mesh class | The mesh is not in the project yet, or the island Verse has not built since it was added (the `Assets.*` class is generated by the build). |
| `relay: ...` / `Cannot reach editor relay` | The python relay is not armed in this UEFN session (`ping_editor`; re-run setup or restart the editor). |
| `component or texture not found` | Wrong texture asset path, or the component refPath changed (entity deleted or undone). |
| `prefab already exists` | The tool never overwrites. Delete or rename the prefab in the Content Browser first. |
| `can_create_prefab_from_entities is false` | Entities are in different levels or data layers, or one is already a prefab instance. |
| `prefab: skipped (dry run or earlier errors)` | Fix the listed errors and re-run (delete the half-made entities first; the duplicate guard will refuse them). |
| An entity vanishes right after creation | Someone pressed Undo in the editor (creation is not one transaction). Re-run. |
| Level not saved | By design. The tool saves only the prefab asset; whoever drives the editor saves the level (`save_editor`). |

## Related

* `get_scene_graph` (scene group) to inspect entities and prefab instances afterwards.
* `skills/epic-valkyrie-mcp` for Epic toolsets and port setup.
* Hosted playbooks: `call_hosted_mcp` `get_skill('uefn-itemization')` for Scene Graph custom items.

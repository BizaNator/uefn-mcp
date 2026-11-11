---
name: uefn-scene-graph-props
description: Making world props, signs and set dressing in UEFN with Scene Graph and cheap materials, beyond what uefn-scene-graph-kits and uefn-itemization cover. Covers turning a delivered item kit (mesh + icon + data manifest) into a Scene Graph entity and prefab with no hand assembly, the weapon-template prefab steps scripts cannot do (pointing to uefn-custom-weapons), modular billboards and road signs built by one component, posters and signs composed at runtime from one master material (no atlas, no MI per poster), product variety on shop shelves through vertex colours, TV and screen flipbooks driven by a carried item, dressing prefabs and placing actors from an approved pose CSV with gates, store buildings from a layout plus a kit prefab bound to a store system, kit buildings on the grid as entity trees (pointing to uefn-building), a working lift in a kit tower, and how to verify each one. Use it when you are about to script prefab authoring, build a sign or poster system, vary many props without new textures, or batch-place dressing in a live editor.
---

# Scene Graph props, signs and dressing

This page is one project's field-tested procedures, made generic. It describes what
worked and what broke. Treat every measured number as that project's result. Recheck
anything marked **(verify)** on your UEFN version.

## Scope

| Topic | Where it lives |
|---|---|
| Prefab, entity, component and scene-event basics; per-instance material override in the Details panel | `get_skill('uefn-scene-building')` |
| Runtime prefab spawn, staggered attach, generated material instance, keyframed movement, interactable events | `get_skill('uefn-scene-graph-kits')` |
| Build grid, Editor Cell Snap, piece sizes, LOD budgets, gallery props | `get_skill('uefn-building')` |
| Item prefab component list, categories, pickup | `get_skill('uefn-itemization')` |
| Weapon templates, trace component fields | `get_skill('uefn-custom-weapons')` |
| `held_item_template` reskin | `get_skill('uefn-held-items')` |
| Master / MI tree, static switches, no spaces in parameter names | `get_skill('uefn-materials')` |
| MASK vertex colour convert and CreativeProp CPD stamps | `get_skill('uefn-vcol-items')` |
| What to dress and where (surface checklist) | `get_skill('uefn-environment-dressing')` |
| Memory of static Scene Graph vs instanced meshes | `get_skill('uefn-memory-reduction')` |
| Modal dialogs after a write or compile | `get_skill('uefn-editor-dialogs')` |
| **Authoring prefabs from a spec, signs, posters, shelf variety, screen flipbooks, pose-CSV placement, stores, kit towers and lifts** | **this page** + `references/` |

References:
- `references/item-and-weapon-prefabs.md`: entity spec to prefab, weapon-template steps, hand frames.
- `references/signs-posters-screens.md`: sign kit, poster master material, runtime composer, LED text, screens, flipbooks.
- `references/placement-dressing-buildings.md`: pose-CSV placement gates, prefab group swaps, stores, kit towers, lifts, landing rules.

## The core ideas

1. **Write the data first, then let a script drive the editor.** Every pipeline here
   starts from a data file: an item manifest, a sign rule module, a pose CSV, a
   layout row. A small offline generator turns it into an entity spec or a row list,
   and an editor script applies that spec through the relay. The script is
   idempotent, has a `--dry-run`, and writes a receipt that reads back every value
   it set. The data and the generator are the source. The editor state is the output.
2. **Reuse meshes. Vary the look in code or material.** Shared sign and poster panels
   come in a few approved sizes. Text uses one glyph atlas. Logos use SDF cells.
   Colour comes from vertex colour roles, CPD or material parameters. A new texture
   is the last resort, and it has to add story or gameplay value. One project's
   rule: at most one packed power-of-two atlas per location, and no URLs, domains,
   gambling or drug imagery in any art (Fortnite moderation flagged each of these on
   that project).
3. **Build the look at runtime when the variety is large.** A component on one
   entity builds a whole billboard, poster or screen under itself when simulation
   begins. The editor only sees the root (plus optional hidden preview children).
4. **Prove it at the destination.** A dry run, a compile, a package add and a
   screenshot are separate pieces of evidence. None of them proves runtime
   behaviour. Read back the saved prefab or package, then look at the result in a
   session.

## Pipelines (summary; detail in references)

### A. Item kit to entity and prefab (no hand assembly)
The order that worked (proven twice on 42.30):
1. Create the entity in the level with Epic's EntityToolset `CreateEntity`.
2. Add and set components with EntityToolset `AddComponent` and
   `SetComponentProperty`. Use the Python relay only to build texture-wrapper
   objects. Name each wrapper after the real Verse property.
3. Convert the entity with the relay (`create_empty_prefab` +
   `create_prefab_from_entities`). Then delete the prefab instance the call leaves
   in the level.

Two shortcuts **failed**:
- Components added from Python (`get_or_create_component_by_type`,
  `create_asset_component_from_asset_path`) did not survive
  `create_prefab_from_entities`. The prefab held only a transform component.
- `LevelEditorSubsystem.new_level` crashed the live editor.

Weapons do **not** use this flow. Their root must be an Epic template (see B).

### B. Weapon or held-item template prefab
Make the prefab, then reparent it to the template with `create_empty_prefab` +
`reparent_blueprint`. Do not use `create_prefab_from_entities`, which always adds a
plain parent entity. Set the icon, rarity, category and trace stats through the
class default object. Two steps have no API: swapping the class-bound gun mesh, and
on some builds typing message text. Do those in the Prefab Editor (computer use is
fine). Template facts, frames and traps: `references/item-and-weapon-prefabs.md`.
Template basics: `get_skill('uefn-custom-weapons')`.

### C. Modular billboards and road signs
One `sign_kit_component`-style component (your own Verse) reads `Kind`, `Height`,
layout, size and text editables, and builds poles, frames, catwalks, lights and faces
from a few kit parts at begin simulation. Each face is a **face slot** entity at the
face centre, looking Forward, with one shared aspect (one project: 420 x 205 cm at 1x),
so one poster kind fits every face and size is a uniform scale. Text uses one LED or
printed-dot letter-kit material. Never use per-letter or per-word meshes.

### D. Posters and signs from one master material
One master shows an item's existing inspect image over a pattern, with an optional
SDF emblem and a border. UV channels carry the layout (UV0 face, UV1 item rect, UV2
emblem rect, UV3 face size in metres), so one MI per item fits every poster shape. A
runtime composer goes further and builds the MI in Verse (`MI_X{}` with `var`
parameters) from a seeded recipe, with no saved MI per poster.

### E. Shelf and rack product variety
Products read as "red, green, blue boxes" when every product face has one vertex
colour role. Re-zone vertex colours per connected island in a DCC round trip, with
geometry proven identical. Then reimport over the same mesh asset, so every
placement updates: HISM, prefab and actor. With a 4-role vertex-colour master
(R, G, B, and black as Base), 3 product slots give 12 colours with no new slot or
draw call.

### F. TV and screen flipbooks from a carried item
A TV use verb checks whether the player carries a tape-like item. The TV then cycles
frame MIs on its screen every `FrameSeconds`, built in Verse at runtime as `MI_X{}`.
Each frame MI is a child of a CRT look preset. A generation counter ends the run
when the item is ejected, the run time ends, the TV is used again, or the viewer
walks away.

### G. Dressing prefabs and placing actors from a pose CSV
Generate rows (`key, group, mesh, pos, yaw, scale, comps, props, parent`). Then
either paste a group into a prefab (build it in the level, copy, replace the old
group in the Prefab Editor), or place level actors with a **probe** pass and then a
**place** pass. Gates: sampled support Z, never a 0 fallback; lane, door and
keep-clear gaps measured on mesh components; a duplicate gate; occupancy traces.
Closed assemblies go in whole or not at all. Save exact packages only.

### H. Store buildings
Measured layout row, then a kit or custom prefab, then a visible shell, then store
components. Placing the prefab "like a prop" made a visible `EntityProxyActor` that
saved in the map. An `Actor + ActorEntityPrefabComponent` wrapper saved but was
**invisible** in the editor (one project, verify). Bind behaviour with one shared
store id across the root, sales bounds, shelves and register.

### I. Kit buildings and a working lift
Kits of one-cell pieces on the 512 / 384 grid, assembled from data (rules:
`get_skill('uefn-building')`). Build a big building as entity trees at runtime, only
the loaded storeys, through a staggered attach (`get_skill('uefn-scene-graph-kits')`).
A lift cabin carrying players stayed on a `creative_prop` + animation-controller
route, because a keyframed Scene Graph floor carrying a standing player is
unverified. Build the lift in staged relay calls, one tower per changelist, with a
read-only fit probe before you submit.

## Key facts (observed; verify on your build)

- **Generated mesh components expose one `var` field per material slot** (42.30
  digest, one project). Per-entity variation: `Inst := MI_X{}`, `set Inst.Param = V`,
  `set Mesh.<Slot> = Inst`. The material folder must be public to Verse. Never
  read-modify the default slot value (FORT-870997, in `uefn-scene-graph-kits`).
- **Static switches cannot be set from Verse.** A look that needs a different switch
  value is its own MI. Every static-switch override on an MI is a separate shader
  permutation. One project measured about 8.5 KB cooked per MI, and it replaced a
  switch with a scalar lerp to remove them.
- **Material parameters with spaces in their names are not reflected to Verse.**
  One project's CRT preset MIs exposed only two parameters. Each look became its own MI.
- **Verse `color` is ACES 2065-1.** Convert palette hex with `MakeColorFromHex`. Do
  not store raw sRGB in a `color`.
- **A plane quad's U runs along its local Forward** (the BasicShapes plane, one
  project). Rotate the quad so the width lies on Forward, then flip V in the material.
  A wrong turn renders text as bars or images on their side.
- **Meshes with only UV0 repeat UV0 into UV1-UV3**, so a UV-layout material shows
  its pattern per face on those meshes.
- **The editor sees only the root of a runtime-built sign.** Add authored preview
  children for layout, and hide them on begin simulation. Author those children in
  the native Prefab Editor. Components added by the Python relay were stripped on
  prefab save (one project).
- **Prefab defaults:** EntityToolset refuses class-default or archetype objects.
  Edit them through the relay (`get_default_object(generated_class)` and its
  subobjects).
- **Renaming or moving a mesh breaks a prefab's generated Verse class.** Redirectors
  do not follow it. Update every prefab that uses the asset in the same changelist.
- **New project assets that are not PRIVATE** blocked a later private upload at
  "Make Assets Private" (one project, verify). Set new packages PRIVATE before
  submitting.
- **There are no LevelInstances in UEFN** (owner statement on one project, verify).
  For reuse, use HISM or static meshes on a data layer, creative props, or
  runtime-spawned Scene Graph shells.

## Verification (what counts as proof)

| Claim | Proof |
|---|---|
| Prefab built | A fresh `CreateEntity` of the prefab class. `GetComponents` lists the intended components and no template leftovers. Then delete the instance. |
| Values set | A receipt that reads back every property after the write. Exit 0 only if every value matches. |
| Saved | `p4 diff` / changelist content shows the package changed. A submit that "reverts unchanged" means the edit failed. |
| Looks right | An offscreen or editor capture with a real RHI, the same camera and exposure for A/B, day and night where it matters. Flatten alpha before viewing the PNG. |
| Runtime behaviour | A session (debug page or live interaction) with log lines per action. Label everything else **NOT WITNESSED**. |
| Placement | A readback of mesh, XYZ, yaw, scale, data layer and package for every row, plus a screenshot per placement or per grid cell. |
| Preflight works | A positive control: re-run on a placed set and every pose must fail the duplicate gate. |

## Pitfalls (symptom -> cause -> fix)

- **The prefab holds only a transform** -> components were added from Python
  handles -> add them with EntityToolset `AddComponent`, or in the Prefab Editor.
- **The weapon prefab gained an extra plain parent** -> `create_prefab_from_entities`
  was used -> use `create_empty_prefab` + `reparent_blueprint`.
- **The game thread hung during a prefab edit** -> `new_object` of a component on a
  CDO -> do that one step in the Prefab Editor.
- **"Missing Verse class" modal after a rename** -> the generated class did not follow
  the redirector -> restore the old asset name, rebuild, then repoint the prefab.
  Never press Continue or save on a Verse validation modal. Stripped devices were
  reported after that.
- **Every poster shows the default image** -> the client lacked the referenced
  texture, so the master failed to compile for the target shader platform -> sync the
  referenced textures first.
- **Poster or SDF cells render as fragments or blank in offscreen captures** -> low
  texture mips were resident -> request temporary full residency, warm up, then capture.
- **Faces render upside down** -> the DCC writes V-down, and UE flips V on FBX import
  -> write V-up in the builder.
- **A relay move did not persist** -> the transform changed without `Modify()`, so the
  package stayed clean -> call `modify()`, confirm it is dirty, save that package,
  and check the depot bytes.
- **A per-instance mesh swap reverted on reload** -> a native building-prop component
  does not serialize the per-instance mesh -> replace the actors, or use the
  class-wide route (`references/placement-dressing-buildings.md`).
- **Extra actors stay loaded after a data-layer census** -> the editor has no Python
  undo for loaded layers -> census offline from the package bytes, or save a GUID
  baseline before loading.
- **A blocker sits inside an actor nobody can find in the depot** -> a stale local
  file of a package deleted at head -> check `p4 fstat -T headAction`, then move the
  file out of Content (never delete it), and cold reload.

# Geometry choice and Scene Graph bake: detail

Numbers are one large project's results unless an Epic page is named. Names such as `SM_<Name>`,
`<Region>_HISM` and `PF_<Kit>_<Type>` are placeholders.

## Choice chart

| Thing | Use | Placed on | Notes |
|---|---|---|---|
| Kit parts reused across buildings (wall, floor, roof, window, trim, interior shell pieces) | HISM per kit part across all buildings in the region | the region data layer | An HISM draws one mesh, so walls, roofs, floors each get their own; what merges is the same piece across buildings |
| Repeated non-interactive props (bins, planters, fences, cones) | ISM/HISM per region | region layer | HISM when non-Nanite with LODs or widely spread; ISM is usually preferred for Nanite **(verify)** |
| Unique or 2-10 copies | plain static mesh / creative prop | region layer | instancing overhead with no batching win |
| Openable / searchable / lootable / inspectable / usable | creative prop + Verse tags | a layer that starts Unloaded | find by tag at runtime, not by hard reference |
| Preassembled kit (fridge + doors, cabinet run, lamp post + light) | a building-prop Blueprint with child components, per-instance settings via CPD | region layer | whether nested child props are found by tag and move independently is unproven: test one first |
| Breakable street lamps | creative prop with the light inside | region layer | breaking it darkens the street |
| Ambient look/sound (hum, flicker, drip) | Niagara (with a sound module) and a light inside the prop Blueprint | with the prop | Fortnite devices could not go on data layers in that project |
| Doors | creative-prop door | the building's layer | HISM cannot open |
| Live text, rides, procgen, holdables | Scene Graph, runtime-spawned | zone spawner | stagger the attach (`get_skill('uefn-scene-graph-kits')`) |

What to set:

| Kind | Mobility | Collision | Shadows | Other |
|---|---|---|---|---|
| Region HISM (building parts) | Static | as source (walls block, trims none) | on for walls/roofs, off for small trims | max draw distance on small parts; LODs on custom meshes |
| ISM props | Static | simple only | off for small props | cull distance volumes in dense areas |
| Creative-prop interactable | Static until it moves | on, with simple collision (a prop with no simple collision was not a valid interaction target) | small props off | damage off unless it should break; no physics |
| Scene Graph | - | - | - | runtime-spawned through a budgeted attach; not placed in the level |

Hybrid rule: instance the visual bulk, overlay a few interactive props or collision volumes.
Reusable buildings: that project's owner ruled out level instances for reuse and used HISM/static on
layers, creative props, or runtime-spawned shells instead **(verify what your build supports)**.

## Region HISM merge recipe

1. Read-only census of the region: actors, HISM components, instances, and the merged group count
   (one project: 11 actors / 482 components -> 99 groups; 236 / 1,470 -> 457; 357 / 1,262 -> 267).
2. Pilot one region. Build one `<Region>_<Set>_HISM` actor on the region layer, one HISM per merge key,
   every instance in world space. Keep per-building doors and interior devices.
3. Gate: (key, world transform) multiset equals the sources: 0 missing, 0 extra. Validation 0 invalid.
   Shots: hide sources / merged in turn under one fixed camera (`set_is_temporarily_hidden_in_editor`).
4. Destroy the sources in the same reviewed change, after the gate. Save only the dirty packages you
   own. A destroyed external-actor package may land as a delete in the default changelist: move it
   into your change.

Set the editor camera with `UnrealEditorSubsystem.set_level_viewport_camera_info(loc, Rotator(roll=,
pitch=, yaw=))`; a convenience camera tool's rotation order was unreliable. The visible viewport may
not be the default one: read `LevelEditorSubsystem.get_active_viewport_config_key()` first
**(verify both on your build)**.

## Scene Graph spawner -> tagged prop conversion

For trash cans, dumpsters, grills, TVs and similar that were spawned as Scene Graph by zone spawners:
1. Offline census of every placed spawner: kind, zone, position.
2. Per kind, pick or build the creative prop and its tag set.
3. Place the prop at the spawner transform on the zone's layer, set tags, delete the spawner.
4. Gate in a session: the verb shows, search/open works, the cue plays; validation clean; shots.

Moving parts: split body (`SM_<Kind>_Body`) and part (`_Lid`, `_Door`). The part mesh pivot must be the
hinge. In that project the rotate verb turned a prop about a **world** axis, so the axis came from the
placed yaw; a hinge not on world X/Y was reported and left static.

## Bake manifest (Scene Graph -> HISM shell)

Per piece, record:
- prefab class, root transform, any Verse components on the root and their values;
- per mesh: world transform, every slot's MI path, collision state, cast shadow, CPD values;
- the resolved MI for every slot (fail the step on any unresolved one).

Reading values:
- Verse-typed component fields (colours, flags) were dropped by a generic `get_properties` route;
  read them through the entity toolset's `GetComponentProperty` **(verify)**.
- Mesh names read from raw `.uasset` bytes lose their trailing `_<number>` (FName number): compare by a
  normalized key, and never prove a component missing from a binary grep alone.
- A same-session spawned prefab entity may not be found by name lookup; take the entity from the proxy
  actor and raise if a removal did not happen. Never silently skip a removal.

Shell build:
- One actor; one HISM per (mesh, MIs, collision, shadow, CPD).
- Normalize mobility after the last component; assert readback.
- Move the host to the instance centroid (World Partition streams by actor location).
- Gate on world matrices (mirroring changes rotator/scale readback).
- Separate the interior: duplicate the master prefab and delete the shell groups in the Prefab
  Editor. Script routes failed in that project: destroying entities in the prefab preview world was
  not kept on save, `duplicate_entity` on prefab children made empty copies, and copying entities
  copied nothing. Gate: stamp master and interior in a scratch level; the interior's component counts
  equal the master's non-shell groups.
- When group names stop telling shell from interior (the prefab grew interactive exterior groups),
  split by mesh: skip every mesh the interior prefab spawns.

Spawner mode (interactive Scene Graph or anything with project Verse components):
- Place the zone spawner device at the prefab root, set its kind and zone (most specific zone first),
  read both back, add an editor-only marker actor attached to it with hidden-in-game, no-collision
  HISMs of each visible piece and exact MIs, then remove the placed entity.
- `take_screenshot`-style captures render the game view, so markers do not show there; check the live
  viewport.

Post-bake mesh swap: replace a mesh pointer on a baked HISM only when bounds match within ~0.5 cm and
overrides do not change. Replacing a component on a prefab **template** reset its Verse bool flags
(collidable / cast shadow back to true) and Python could not set Verse fields on templates, so the
templates kept the old mesh.

## Partial bake of a runtime-built station

When a Verse component builds a whole building at runtime (tens of mesh parts plus logic):
- Read the part list from the Verse itself (or its generator), split into: static (mesh + MI +
  transform only) -> region HISM; logic-bearing (runtime material swap, keyframed door, interactable,
  lights, store sockets) -> stays Scene Graph.
- Add an editable flag on the spawner (for example `StaticShell`, default false) so the component skips
  the baked parts. Set it true only after that station's instances are in the HISM and gated.
  A spawner with the flag true and instances missing is an invisible building: keep a check that lists
  those.
- If the station Verse is marked generated but has hand edits, port the edits into the generator before
  regenerating.
- One project's split: 74 mesh parts per station -> 67 static to HISM, 7 stay Scene Graph; ~110
  entities per station before.
- Lights moved from Scene Graph to placed lights: the Scene Graph light defaults were not readable in
  the editor, so they were logged once at runtime and copied. Stationary, not Static (a Static light
  needs baked lighting that the project did not build) **(verify)**. At most 4 shadow-casting
  stationary lights may overlap (engine limit) **(verify)**.

## Prefab validation: rules and witnessed results

Rules (tolerances that worked):
- tile within 5 cm of an opening piece's pivot and yaw-parallel under 1 deg -> FAIL;
- same mesh, same pose (5 cm, 1 deg) -> DUPLICATE FAIL;
- mesh > 20 m from the prefab root vertically -> DETACHED FAIL;
- coplanar overlap >= 100 cm2 between tiles -> FAIL;
- deprecated piece list -> FAIL or WARN by list.

Witnessed:
- Must-fail first: the pre-fix manifests failed with 7 / 9 / 7 / 11 tile-in-opening hits.
- The first live run after a swap still failed 1 per house (a body tile behind a paired window).
- A sweep of 88 building prefabs: 87 checked, 1 empty, NOT CHECKED 0; 2 failed on deprecated glass.

Optional layout rule used in that project: rasterise one storey at 10 cm; walls are obstacles with
door openings cut; furniture spans a 10-180 cm band; require a 120 cm walkway (centre 60 cm clear) from
inside the front door to both sides of every room door and within 90 cm of every bed and seat; no
furniture inside a door's swing quarter-disc; nothing taller than 115 cm within 60 cm in front of a
window. A fix planner slid blockers in 20 cm steps (up to 3 m) and kept a move only if the failure
count dropped. Apply each fix to both the master and its interior prefab.

Prefab editor axis note: the Scene Graph local transform fields read Left = -UE Y, Up = UE Z,
Forward = UE X.

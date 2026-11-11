# Placement, prefab dressing, stores, kit towers and lifts

Field notes from one project's editor passes, which placed hundreds of actors per
street and dressed dozens of prefabs using only existing meshes. These are
recommendations. Recheck API behaviour on your build.

## Editor hygiene (applies to everything below)

- **Never Save All.** Save exact packages only: the readback list plus any new
  `__ExternalObjects__` folder objects you created. Foreign dirty packages belong to
  other people.
- **`unreal.SystemLibrary.quit_editor()` saves every dirty package with no prompt.**
  It is not "Don't Save". Never use it to discard.
- Log the dirty set before and after every editor step, captures included. A
  capture that hides components, or a shared MI assigned to transient actors, can
  flag a shared asset dirty when its content has not changed. Report it. Never save
  or discard it blind.
- **Relay transform edits need `modify()`.** `set_actor_location` alone moved the
  actor but left its package clean. Asset property edits likewise need `modify()` +
  `save_loaded_asset(only_if_dirty=False)`. Prove each change with `p4 diff`.
- **Relay Python globals persist and may be shared.** Wrap code in a function so
  leftover names do not leak into your result. Pass an outfile for long results,
  because relay stdout can be truncated (one tool cut output at 8,000 characters
  and a cut-off path ended up in a changelist).
- The editor opens new packages in the default changelist, sometimes up to a minute
  later. Match that list against your saved list, reopen exactly those files into a
  numbered changelist, then submit as a separate command. Read the final number back
  (submits can renumber).
- **Data layers:** Python has no undo for editor-loaded layers. Do a census offline
  from the package bytes.
- **Stale ghosts:** if a blocker sits in a package deleted at head, quarantine the
  local file (move it, don't delete it) and cold reload.

## Traces and geometry facts (one project, verify)

- Use `trace_complex=False`. Many meshes have simple hulls only, and a complex trace
  passed through roofs. Exception: awnings and eaves with no simple collision need
  a complex trace that starts just below the proposed mount.
- Some road tiles did not block the visibility channel. Take support Z from the tile
  top plus an offset, and never fall back to 0. STOP on no support.
- A multi trace stops at the first blocking hit. Once you have placed pieces, a held
  row under a neighbour reads "no ground". Classify held rows by their overlap list.
- Scene Graph meshes block traces, but the hit component comes back as None.
- Actor bounds lie:
  - a lamp's AABB includes its arm;
  - a shop marker's bounds cover the whole building;
  - `get_actor_bounds()` on a prefab proxy is the unrotated box.

  Gate on **mesh components** or exact shapes. For example, one project modelled a
  lamp pole as a cylinder of radius 8 cm.
- Keyword gates over-match. `storefront` hit window glass and `door` hit mailbox
  flaps. Narrow the keys and keep an exclude list. Use whole-word matching for
  protected names (`ring` matched `WateringCan`).
- **DCC frame:** assemblies reused from a DCC came in Y-mirrored relative to native
  meshes. Map UE-local = (x, -y) and yaw = -yaw_src, then apply the root transform.
- Gates compared with a 0.5 cm tolerance, because source designs that sat exactly
  on 100 / 200 read back as 99.99.

## Level actors from an approved pose CSV

Columns: `pose_id, mesh, x, y, yaw [, roll, pitch, scale, relative_z_cm, group, assembly]`.
World Z stays blank because the editor samples it.

1. **Probe (read-only), per pose:**
   - support Z;
   - lane gap (one project: at least 200 cm to road tiles and road HISM instances);
   - footprint inside the walk union, or off it with public access in "verge" mode;
   - door, entry and driveway gap measured on mesh components (one project: 150 cm);
   - same-mesh duplicate within 150 cm;
   - keep-clear items (flat inlays, rope stanchions, parked cars, which occupancy
     traces miss);
   - horizontal occupancy traces;
   - facing error versus the nearest lane, for benches.
2. **Place:**
   - spawn the passing rows with explicit Rotator kwargs (yaw only) and unit scale;
   - set the collision profile name (setting CollisionEnabled alone was not enough),
     the data layer and the outliner folder;
   - read back mesh, xyz, yaw, scale, data layer and package;
   - list foreign dirty packages.

   Place saves nothing.
3. **Frames:** take top-down grid cells (about 80-95 m) over the poses. Hide clouds
   and tall actors inside each cell. Use manual exposure, re-shot when mean
   luminance is out of range. Add one eye-height frame, then stitch the sheet.
   - For night captures, set the post-process overrides `AEM_MANUAL` and a fixed
     bias, with blend weight 1.0. Without them the capture adapted to lit windows
     and the street rendered black.
4. Save exact packages, then open a numbered changelist and submit.

- **Closed assemblies** (a table plus its chairs) land whole or not at all.
- A **lot receiver** destroys everything it spawned if any gate fails. It also checks
  the door landing: clear at z 30 / 100 / 180, with ground under it.
- **Positive control:** re-run on a placed street. Every pose must fail the
  duplicate gate.
- **Stacked duplicates:** group by xyz (5 cm), yaw and mesh, and fail any group
  larger than 1. One project found a 25x stacked lamp HISM whose light cones added up
  to one blinding beam.

## Prefab group dressing (paste into a Scene Graph prefab)

Rows -> build the group at z 0 in the level -> copy it in the outliner -> open the
prefab -> delete the old `<Group>_*` -> paste -> save that one package.
- Pick a **unique** group name. A name that matched 25 existing objects made the
  copy grab a folder, and nothing pasted. Confirm that the copy buffer holds your
  row keys.
- Delete preview prefabs you spawned before swapping. Their groups pollute the filter.
- Keep the outliner visible. Keys sent to an immersive viewport raised a "select all
  actors" modal after the old group had already been deleted.
- Names read from files written on Windows carry `\r`. Strip it.
- Material overrides pasted with the group: check the log for "applied N", then look
  at a frame.
- **Replace a static prop with an opener in place:** delete it by name, then paste
  the same mesh and pose with keyframed movement, an interactable and your opener
  component. A centred-pivot door leaf cannot swing. Use a hinge-pivot leaf at the
  hinge edge.
- Entity tags: the tag class must already be in the depot. Then use the editor tag
  picker. Python cannot attach Verse tag instances.

**Opener rotation signs.** Verse is right-handed in Left/Up/Forward, and a positive
rotation about Up takes +Forward to Left. Left is UE -Y.

| Axis | Positive value means | Example (one project) |
|---|---|---|
| about Up | Forward swings toward Left | doors |
| about Left | Forward tips toward Down | a lid extending +X from its hinge opens with a negative value (-90 to -105) |
| about Forward | Left rises toward Up | an upright case lid opens with +100 |

Check on a spawned copy first.

## Swaps and deletes in place

- **Delete gate:** byte-search the delete set's **package IDs** across all
  `.uasset` and `.umap` files, plus registry referencers. A live attach tree misses
  unloaded attached actors.
  - Actor names mislead: a UAID name is stored as an FName base plus a number, so a
    name search over-counts.
  - A trailing `_N` (N not starting with 0) is an FName number. Search the base name.
- **Closed families:** a body whose only referencers are its own attached doors and
  lids is deleted together with its children, in one changelist.
- **Per-instance mesh swap on a native building-prop component**
  (`StaticMeshComponent0`) was not serialized, even with `modify()`. It reverted on
  reload. Two routes worked:
  - replace the actors;
  - class-wide: set the SCS template mesh **and** the BP default object's
    `static_mesh` actor property, compile the BP, then save it in a separate call.
    Proof: the BP's hard dependencies show only the new mesh, and every instance reads
    the new mesh on both the actor property and the component.
- **SCS component per-instance edits** need `actor.modify()` + `component.modify()`
  before `set_editor_property`.
- **Mesh reimport** (`replace_existing=True`) marked every placed actor using that
  mesh dirty, with unchanged content. Do not save those actors.
- **CPD on a cloned ISM/HISM** for previews:
  - `set_default_custom_primitive_data_float_array` persists;
  - `set_custom_primitive_data_float_array` is runtime only and reads back empty.
- **Road-tile removals:** after the edit, check coverage with 3x3 down traces in
  every deleted tile footprint, and check continuity just beyond both ends of each
  axis. A component-count test once passed a removal that cut a street.

## Store building from a layout and a kit prefab

1. **Bind:** join the layout row by `layout_id` to the current store catalogue id.
   Old display labels are not identity. An absent pose is unknown, not zero.
2. **Measure the parcel at the current map head:**
   - kit footprint (a transformed union over rotated pieces, canopies and flags);
   - entrance vector;
   - road and walk clearance;
   - traced ground and sidewalk height;
   - loaded **and** unloaded occupancy.

   A road AABB scan is a candidate finder, not clearance proof.
3. **Kit:** reuse a kit prefab, or build one custom prefab per layout. Read back the
   saved root, children, dimensions, sockets, collision and materials. Grouping can
   insert an extra parent. Put the clerk, register and shelf sockets in their final
   transforms before placement, because streamed interior world positions did not
   follow a later root move.
4. **Visible shell:**
   - `EditorActorSubsystem.spawn_actor_from_object(load_asset(<prefab>), loc, rot)`
     made a visible `EntityProxyActor` serialized in the map;
   - `add_actor_to_data_layer` returned empty for it;
   - these proxies do not appear in `get_all_level_actors()`; query
     `GameplayStatics.get_all_actors_of_class(world, EntityProxyActor)`.

   An editor alternative is to adjust members on screen, then use **Save as Prefab**.
5. **Save:** one owner of the map file at a time.
   - `save_packages([world.get_outermost()])` may return False because an
     unavailable settings object is dirty. Inspect the actual map diff, and revert
     only an unchanged incidental checkout.
   - Answer "No" to a reload prompt only when the disk and loaded map bytes are
     known to be equal.
6. **Bind behaviour** through your store system's components, with one shared store
   id on:
   - the root;
   - sales bounds that cover the floor, not the street;
   - shelves, with stock pools, price bias, slots and restock;
   - the register (a child tray entity with keyframed movement).

   Keep prices in the catalogue, not in Verse.
7. **Record:** `layout_id -> store_id -> prefab -> world transform -> visible actor`,
   the map revision, the changelist, the data layer (`none` counts), and one
   screenshot per placement.

## Kit buildings and a lift

- Build from kits of one-cell pieces on the grid. Rules and sizes:
  `get_skill('uefn-building')`. One project measured its floor block at
  512 x 512 x 24 cm and its wall at 512 x 24 x 384. A baked merge of a kit for
  distant use is fine as a *generated* output that records the kit revision.
- **Runtime assembly:**
  - build in `OnSimulate` after `Sleep(0.0)`, in chunks, only for loaded storeys;
  - count before you build (one estimate: 8 x 9 bays x 10 storeys is about 1,100
    shell entities);
  - attach through a shared staggered budget (`get_skill('uefn-scene-graph-kits')`).
- **Scene events:** a top-level component owns state. Children (lights, door
  leaves, signs) react to scene events sent down the prefab or storey, never down
  the whole building.
- **Lift (one project's proven route, verify):**
  1. Survey the core read-only: aperture, floor tops (12 + 384k), top slab. Prefer a
     measured core over inventory centres (one tower was off by about 1 m).
  2. Plan offline: static rows on the core grid at kit scale (never scale a piece to
     fit), the cabin, door leaves, call points and the controller.
  3. Build in staged relay calls under a heavy lock: structure -> actors -> bind ->
     verify -> save. Build any generated floor that the lift serves **first**. A stop
     bound to a missing floor disabled the lift at begin.
  4. Fit probe (read-only). PASS needs all of these:
     - each landing hits its own leaves;
     - each unserved storey hits a guard;
     - the cabin floor is at floor height;
     - a full-travel box sweep is clear;
     - cap headroom is about 70 cm;
     - covers sit flush with their floors.
  5. Memory shape: new actors keep the shape of an existing tower, with no data layer
     and no Verse tag. One project found that an unlayered actor whose class carries a
     Verse dependency or a Verse tag charged the whole Verse package.
  6. Entrance scan: probe the ground from a low start (z about 250). A higher start
     read a canopy as ground.
  - Runtime: hold the doors (with a menu note) while the doorway is blocked. Do not
    take the lift out of service. One project's timeout disabled a lift for the whole
    session.
  - A floor-registration call inside `if (not Fn[...])` was rolled back on success,
    so no tower registered. Call it, then test the result
    (`get_skill('uefn-verse-transactions')`).
  - Never run the relay's validation check on a large live level. It froze the
    editor twice on one project. Take validation from the next cold reopen.

---
name: uefn-geometry-bake-and-prune
description: "Practical levers for a large UEFN island's memory, download size and server tick, beyond what uefn-memory-reduction and uefn-performance-audit already say. Covers choosing HISM vs ISM vs plain static mesh vs creative prop vs Scene Graph per content type; baking a placed Scene Graph building or prefab into an HISM shell with its exact runtime materials while the prefab stays the authoring source; validating a prefab before a bake; mobility-promotion and merge-key traps; deleting unused content safely (offline unreached scan, keep-list, native referencer check with a positive control, Verse code references that registry scans miss); placed Verse devices whose hidden editor visual still collides; the staged .verse file budget in practice; a router of which lever moves which number; and how to measure before and after without fake regressions. Use before converting or deleting content on a big island, when a zone load hitches the server, when something placed blocks interaction invisibly, and when choosing which optimization to do next."
---

# UEFN geometry bake and prune

Field-tested levers for big islands. One large project produced every number here. They are that
project's results, not Epic limits. Re-measure on yours.

## Scope

This skill adds method and traps. It does not repeat these:

| Topic | Lives in |
|---|---|
| The five measurements (Memory Calculation, Project Size, Memory Snapshot, Spatial Profiler, Timing Insights), stuck Memory Calculation, Epic's documented reductions | `get_skill('uefn-performance-audit')` |
| Zone spawner template, building shell + volume-spawned interior, lazy `@editable`, 43.00 data-layer overcount, editor-only marker idea, interior prefab made in the Prefab Editor | `get_skill('uefn-memory-reduction')` |
| Staged `.verse` cap (`candidate_handler_too_many_staged_files`, the ~969-987 band), `check_verse_file_budget`, custom-component memory ticket | `get_skill('uefn-scene-building')` (known issues) |
| Staggered runtime attach of large prefab trees, runtime prefab spawn shape | `get_skill('uefn-scene-graph-kits')` |
| Build grid, piece sizes, LOD vertex budgets | `get_skill('uefn-building')` |
| Which tool does which job (`check_validation`, `run_editor_python`, `get_editor_dialogs`) | `get_skill('uefn-tool-contracts')`, `get_skill('uefn-editor-dialogs')` |
| Material folds, vcol/CPD converts | `get_skill('uefn-materials')`, `get_skill('uefn-vcol-items')` |

Detail files:
- `references/geometry-choice-and-bake.md` - choice chart, bake manifest, merge keys, prefab validation rules.
- `references/safe-prune-gate.md` - the delete gate, step by step, with its traps.
- `references/lever-router-and-measuring.md` - which lever moves which number, and measurement discipline.

## 1. Pick the representation first

Decide per content type, before you build or convert. Short form (full chart in the reference):

| Content | Use | Notes |
|---|---|---|
| Kit parts reused across many buildings (walls, floors, roofs, trims) | One HISM per kit part **across a whole region** (data layer), keyed on mesh + materials + collision + shadow + Custom Primitive Data | Merge the same piece across buildings. Not one HISM actor per building |
| Repeated non-interactive props (10-100s) | ISM/HISM per region | HISM when non-Nanite with LODs or widely spread |
| Unique or few (2-10) | Plain static mesh / creative prop | Instancing does not pay off |
| Openable, searchable, lootable, usable | Creative prop + Verse tags, on a data layer that starts Unloaded | HISM instances cannot open or be targeted |
| Moving part of a static body (lid, door) | Body stays in the HISM; the part becomes its own small prop with its pivot at the hinge | The whole prop moves, so the part must be separate |
| Self-built logic (rides, procgen, live signs, holdables) | Scene Graph, runtime-spawned | Only where props cannot do it |

Why this matters on the server (one project, measured): the first 10-30 s of every session ran at
3.6 / 9.6 / 17.3 server updates per second (healthy ~30) until a 132-entity Scene Graph interior
finished assembling 30.5 s after start. A zone load woke ~73 Scene Graph zone spawners at once, each
building a whole prefab in one server tick. Data layers and World Partition were not the cost;
building Scene Graph trees in Verse on the server was. Converting static parts to HISM and
interactables to props was the fix ("reduce, not eliminate").

## 2. Bake a placed Scene Graph building to an HISM shell

The hosted reduction skill says "bake static Scene Graph to HISM and re-measure". This is how to do
it without losing the look.

1. **Keep the prefab as the master.** The bake is a conversion of one placed copy. Keep authoring in
   the prefab and re-bake after edits.
2. **Validate the prefab first** (section 3). A bake faithfully copies every defect.
3. **Extract a manifest, offline where you can.** List the saved entity subobjects by parsing the
   `.umap` (or the external object packages) outside the editor, then resolve those exact paths with
   `find_object` in the editor. Never walk `unreal.ObjectIterator` on a big level: it crashed the
   editor (field-observed, 2026). Refuse the extract if any listed subobject is not loaded.
   Record per mesh: world transform, every slot's material instance, collision, cast shadow, and
   Custom Primitive Data.
4. **Resolve every material or fail.** Generated material-instance subobjects and per-instance
   overrides must map to a real saved MI. When a prefab tints a body by a Verse colour field, make
   (or reuse) one child MI per colour with only that tint parameter set. A shell that "mostly" matches
   is a visual regression.
5. **Build one actor, one HISM per merge key** (mesh, MIs, collision, shadow, CPD tuple). Then set the
   actor root and **every** component to Static **after the last AddComponent** and assert mobility on
   readback (section 4).
6. **Place the host at the instances' centroid.** World Partition streams an actor by its location,
   not its instance bounds. A host at (0,0,0) with distant instances stays loaded with the origin
   cell. Add instances in world space, move the actor to the centroid, re-add the same world
   transforms.
7. **Gate before removing anything:** the (key, world matrix) multiset of the shell equals the
   manifest: 0 missing, 0 extra. Compare world matrices, not rotator/scale rows (a mirrored instance
   with scale Y -1 reads back as yaw+180 with X -1). Plus labelled before/after shots from fixed
   cameras (lift the baked copy beside the original, front and rear).
8. **Replace what HISM cannot do:** doors become creative-prop doors at the wall opening; interactive
   pieces become props; the interior goes to a volume-spawned prefab (hosted reduction skill).
9. **Remove the placed Scene Graph copy last,** in one reviewed change with the manifest and shots.

Field result (one project): 10 home shells + 3 static interiors merged into one region set:
639 HISM components -> 146, 1,188 instances, 0 missing / 0 extra, validation clean, identical shots.

Placed Scene Graph cannot take a data layer: it lives in the always-loaded level entity, and every
placed entity is charged in the memory calculation (that project estimated ~8 units per entity
**(verify)**). That is the reason to bake or spawn it.

## 3. Validate a prefab before a bake

Run on the prefab (spawn a preview far from the play space, read it, delete it, save nothing), or on
the bake manifest offline. Exit non-zero on any FAIL. Rules that caught real defects:

- **Tile in an opening:** a wall/floor tile whose pivot is within 5 cm of a window/door piece's pivot
  and whose yaw is parallel (mod 180, < 1 deg). It fills the opening from inside and z-fights outside.
- **Duplicate:** the same mesh twice at the same pose (5 cm, 1 deg). Z-fights on every face.
- **Detached:** a mesh more than 20 m above or below the prefab root. Cause: a group built at height
  in the level, copied, and pasted into the prefab carries the level height. Build paste groups at
  z 0 or reset the pasted group's local transform.
- **Coplanar overlap:** two tiles in one plane whose faces overlap by >= 100 cm2. Touching edges pass.
- **Deprecated pieces:** a list of old meshes that must no longer appear (for example an old glass
  insert below a height) as FAIL, legacy-but-allowed pieces as WARN.
- Kit buildings that Verse assembles at runtime have no editor meshes: expand their recipe data to
  check them, or they are silently NOT CHECKED. Report checked / not checked counts.

Optional layout rule (a studio choice, not an engine rule): rasterise each storey and require a
walkway to every door, bed and seat, free door-swing arcs and unblocked windows.

## 4. Mobility and merge-key traps

- **Mobility promotion:** adding HISM components to an actor in a script can promote earlier children
  to Movable (one shell saved 22 Movable + 1 Static although each was set Static on attach).
  Normalize root + all components to Static after the final attach; assert in the saved readback.
- **Merge keys must include CPD.** A merge keyed on mesh + MIs + collision + shadow dropped per-instance
  tints on walls and roofs. Group per exact CPD tuple.
- `get_collision_enabled()` returns an enum whose `str()` is not a stable name: store the enum.
  `set_collision_enabled()` after `set_collision_profile_name('BlockAll')` renames the profile to
  `Custom` (responses stay BlockAll): drop the profile name from the gate key.
- A mesh-pointer swap on a baked HISM (replacing a third-party mesh with an own one) is safe only when
  bounds match within ~0.5 cm and overrides are unchanged; assert both.
- Whether Python can add an HISM component directly differs by build. One route used
  `add_component` with a class object (not a path string); an older note says duplicate a template
  HISM actor instead **(verify on your build)**.

## 5. Delete unused content safely

Full gate in `references/safe-prune-gate.md`. The non-negotiables:

1. "Unreached from the map" is **not** "not cooked". In one export, of 2,960 cooked packages outside the
   map closure: 1,392 were named in Verse source and cooked through Verse; 92 cooked only because an
   unlisted demo map referenced them; soft and editor-only references cook too (a physics asset's
   preview mesh cooked a 2.5 MiB body). Rank batches by the cooked by-package export, not by
   "reachable = 0".
2. Gate order per batch: offline unreached scan -> keep-list -> **grep every `.verse` file** for each
   name -> native Asset Registry referencers run in the editor with a world check and a positive
   control -> verdict PASS / BLOCK / REFUSED -> delete in one reviewed change -> full Verse compile.
3. Registry referencers = 0 and map hits = 0 still missed Verse code that named the assets
   (an FX asset used by a Verse file; a deleted mesh that Verse built by its qualified path, error 3506).
   Grep with plain substring (no whole-word), read every hit line untruncated, then compile.
4. REFUSED is not zero: wrong world, registry still loading, failed control, or a target absent from
   the registry.
5. Never filter a mass actor delete by date or pack alone: one purge swept old **custom** placed actors
   (clouds, a fake sun) that sequences and devices still bound. A deleted actor package fails silently.
   Restore the same package from its last revision (keeps the GUID so bindings reconnect); never
   recreate it.
6. Keep a protected family out of every batch unless the owner signs off: sky domes, skylines,
   backdrops and cut-out backings, horizon light planes, play boundaries, loader barriers, HLOD layers.

## 6. Hidden Verse-device visuals that still collide

Every placed Verse device carries an editor visual (`StaticMeshComponent0`, a computer-like mesh about
254 x 116 x 158 cm at the device origin) that is `hidden_in_game` but often kept `QueryAndPhysics` or
`QueryOnly` collision **(verify on your build)**. In game it is an invisible box that eats interaction
aim/sight rays, blocks players and NPCs, and hits sweeps. One census: 243 of 262 placed devices.

- Rule: a `VerseDevice_C` whose visual is hidden in game and whose collision is not `NO_COLLISION` fails.
  A visual shown in game keeps its collision (a visible object should block); review those one by one.
- Fix collision only (no visibility, transform, option or class change), in small chunks (8 per call)
  inside an editor transaction, save those packages, read back, stop on any reverted row.
- Use `get_all_actors_of_class`, never an object iterator. A device on an unloaded data layer is not
  in the census: load it or say so. Re-run after every new device placement.

## 7. Verse file budget in practice

The cap and the counting tool are in `get_skill('uefn-scene-building')`. Field lessons:
- When the error appears, count `.verse` files first. One project cut ~8k staged assets and actors for
  a day before checking: it passed only when the Verse count dropped (1,020 -> 953) after deleting 67
  generated data files. Do not emit layout or row data as Verse; use data layers, prefabs or data assets.
- A raw depot count can exceed the tool's project count (excluded folders). Quote the tool.
- Merge only reviewed files of one system in one folder. Never merge device or component files,
  data/catalog/config/wordlist files, or different systems: a role-only merge was 63 of 71 groups
  undone. Undo any group that compiles with ambiguity errors (3518, 3532, 3588) or a tab-indent error
  (3100). Prefer folding new classes into an existing file over adding files.
- Parking an unused file by renaming it out of `.verse` (for example to `.v`) stops it compiling and
  staging **(verify)**. The compile is the final gate: a file that looked unused was a parent class.
- Never rename or move a placed device's folder: its class path comes from the folder.

## 8. Measure before and after

Use the router in `references/lever-router-and-measuring.md`. Rules that prevented fake results:
- Compare only runs from the same method, machine and session type. Two methods on the same day read
  74-76k vs 57-60k units for the same island.
- FPS and hitch A/Bs: replay the old build in the same client session. A "3-6 fps regression" across
  sessions vanished when both builds ran in one session (method noise about +-2 fps).
- Read the island **peak** cell, not just the cell you changed: moving 67 movable lights onto a runtime
  layer lowered the target cell and raised another (+1,171 units at the new peak).
- A Memory Calculation run that sampled almost no locations (for example sampled=1 at ~157 MiB vs
  ~1,180 samples at ~180 MiB) is a short cook: INCOMPLETE, not a pass.
- On a jump, check recent non-spatial flips and any start-loaded actor whose **class** depends on the
  project `_Verse` package (section 9), then bisect by removing the whole added set first, then narrow.

## 9. Pitfalls (symptom -> cause -> fix)

| Symptom | Cause | Fix |
|---|---|---|
| Memory peak jumps by hundreds of MiB after a small placement | One always-loaded (non-spatial or unlayered) actor whose class or tags hard-reference the project `_Verse` package; the whole compiled Verse + Assets got charged (one project: 621.6 vs 180 MiB) | Remove it or move it to a layer that starts Unloaded; check the class dependency closure, not just its tags |
| Every cell got heavier | Actors flipped to Is Spatially Loaded = false land in every cell | Turn spatial loading back on, or justify each one |
| New content never appears in game | A new data layer that starts Unloaded with no loader (sequence track or controller entry) | Name the loader path in the same change; prefer an existing loaded layer |
| Player falls through the world near a district edge | The only ground belonged to a neighbouring district's layer; editor route checks load every layer | Ground on the same layer as the content (or always loaded) plus one runtime step-out test |
| Baked shell lost colours | Merge key ignored CPD, or a per-instance MI was not resolved | Key on CPD; resolve every slot or fail the bake |
| Baked shell "Static" but Movable on readback | Mobility promotion on later AddComponent | Normalize after the last attach; assert readback |
| Shell instances stream with the wrong cell | HISM host actor left at the origin | Move the host to the instance centroid |
| Interaction ray or NPC blocked by nothing visible | Hidden Verse-device editor visual still collides | Section 6 |
| Build breaks after a "zero referencer" delete | Verse code names the asset (direct or by qualified path) | Grep `.verse` first; compile before submitting; restore from the last revision |
| A placed thing "disappeared" | Its actor package was deleted by a broad purge filter | Restore that package from its last good revision |
| Session upload fails with the staged-files error after cutting assets | The cap counts `.verse` files only | Count Verse files; delete generated data Verse; merge with review |
| Delete takes ~10 s per file and commits nothing | A running editor holds handles to every package it ever loaded in the session | Depot-only delete, move the local files at the next natural editor restart |

## Verification (what counts as proof)

- Bake: 0 missing / 0 extra on world matrices, every material resolved, mobility Static on readback,
  validation clean on the touched actors, labelled before/after shots from fixed cameras.
- Prefab: validator PASS with a must-fail case shown first (the pre-fix prefab fails), plus checked /
  not-checked counts.
- Prune: grep + referencer PASS with a positive control, then a full Verse compile with 0 errors and a
  session launch with no missing-package errors.
- Device collision: census report rerun shows 0 hidden colliders; the blocked interaction now works in
  a session.
- Any saving: a before/after pair from the same method, same peak cell rule, terminal result recorded.
  A screenshot or an editor check is not a runtime measurement.

---
name: uefn-scene-graph-vehicles
description: Build drivable and AI vehicles, street traffic and carnival-style rides in UEFN as Scene Graph runtime kits. Covers assembling a vehicle from modular parts with a generated Verse builder (root, body, wheels, doors, lamps, horn as components), one root component that drives lamps, wheels, engine load and horn, a chair-seated drive device, AI traffic on measured lane loops (spacing, blockers, honk episodes, crosswalks, zone residency), engine and horn audio through MetaSound presets with attenuation, wear/glass material states and logo panels, variants and articulated add-ons, baking kits into merged static meshes for traffic, parked and far-ring use, road measurement, ride kits from rotating-part rates, performance budgets, proof in a session, and the pitfalls one project hit. Use it before you design a vehicle or traffic system that does not use the native Fortnite vehicle spawners, before you add a kit, a traffic rule, a road route or a ride, and when a kit, a horn, spacing or a ring of far traffic misbehaves.
---

# Scene Graph vehicles, traffic and rides

Distilled from one studio's production vehicle, traffic and ride systems (Fortnite
releases about 41.x to 43.x). Numbers marked "one project" are that project's
measurements, not Epic limits. Names like `veh_root_component` or `veh_kit_<id>`
are **example** names for your own Verse classes, not Epic API.

## Scope

This page is the vehicle-specific layer. It does not repeat these:

| Topic | Skill |
|---|---|
| Runtime prefab spawn, staggered attach budget, keyframed movement basics, interactable events, entity-under-`fort_vehicle` bug (FORT-1132735), far mesh vanishing when reached by vehicle | `get_skill('uefn-scene-graph-kits')` |
| Entities, components, transforms (Forward=X, Left=-Y, Up=Z), `no_rollback` mutation, per-instance materials | `get_skill('uefn-scene-building')` |
| MetaSound presets (read-only in UEFN), `sound_component` visibility, Audio Player falloff | `get_skill('uefn-audio')`, `get_skill('uefn-audio-metasound')`, `get_skill('uefn-audio-attenuation')` |
| Zone spawners, data layers, HISM bake, Memory Calculation | `get_skill('uefn-memory-reduction')`, `get_skill('uefn-performance-audit')` |
| Creative devices, `@editable` wiring, NPC-in-vehicle visibility issue | `get_skill('uefn-level-scripting')` |
| MI trees, vertex-colour masks | `get_skill('uefn-materials')`, `get_skill('uefn-vcol-items')` |
| Verse compile traps, `<decides>` misuse | `get_skill('uefn-verse-pitfalls')` |
| Character drivers/riders (import, seated animation) | `get_skill('uefn-character-import')`, `get_skill('uefn-character-animation')`, `get_skill('uefn-modular-characters')` |

Detail lives in `references/`:
- `references/traffic-and-roads.md`: traffic step order, routes, road measurement, road collision proxies, far rings.
- `references/assets-materials-bake.md`: material states, logo UV/SDF slot, variants and collision, contracts, bake tiers, audio assets.
- `references/ride-kits.md`: turning rotating-part rides into keyframed kits, mapping rules, merged moving parts.

## 1. Pick the architecture first

| Need | Route used | Why |
|---|---|---|
| Player drives a Fortnite-physics vehicle | Native vehicle spawner devices | Not covered here. Read the FORT-1132735 note in uefn-scene-graph-kits before parenting anything to it. |
| Custom-look vehicle, AI traffic, parked/searchable cars, rides | Scene Graph kit built at runtime, moved by Verse or keyframes | Full control of parts, lamps, doors, spacing; nothing placed in the level |
| Far, non-interactive traffic | Baked single mesh, engine-side keyframed loop or a static fake | No per-frame Verse cost |

A **kit** is one Verse class per vehicle that implements a small interface
(`veh_kit`) and builds an entity tree on demand: root entity + root component,
a body mesh, and (when "full") every other part as a child entity. Any device calls
`Build(Kit, Look, Full)` then places the root. Nothing is placed in the level, so
the kit costs no Memory Calculation until spawned (see uefn-memory-reduction).

Rides use the same shape: a generated builder, keyframed moving parts, one ride
device owning timer, boarding and a pool of chair devices (`references/ride-kits.md`).

## 2. Kit pipeline (method)

1. **Author parts outside UEFN** with a stable frame per vehicle class (one shared
   chassis "frame" per size class, parts pivoted at their mount socket). Keep one
   source project as the only source; the UEFN copies are migrated outputs.
2. **Write a manifest per vehicle** (JSON): parts, part-relative transforms in Unreal cm,
   animation ranges for doors/hood/trunk/wipers, lamp source, FX sockets, slot names.
3. **Generate** `veh_kit_<id>.verse` plus a kit index from the manifests with a
   script. Never hand-edit generated files; change the manifest or generator and
   regenerate. Make the generator refuse a missing lamp source, and support
   "add these ids, keep these ids" so old kits stay byte-identical.
   The generator can also emit the exact list of packages still missing in UEFN
   ("frontier"), so you migrate add-only.
4. **Bring assets in with a reference-rewriting migrate** from the source Unreal project.
   A raw `.uasset` copy keeps `/Game/...` references and breaks.
5. **Set every migrated asset PRIVATE** (validation flags exposed non-private assets at
   Launch). Editor Python used: `unreal.TechArtToolsBPLibrary.set_asset_access_specifier(asset, unreal.AssetAccessSpecifierType.PRIVATE)` then save **(verify on your build)**.
6. **Expose the folders to Verse** with `<public> := module:` lines in
   `Content/permissions.verse`, one nested module per asset folder Verse touches.
   A missing entry shows after Launch Session as "Invalid access of scoped class".
7. **Compile**, then **prove in a session** (section 7).

## 3. Key facts (measured in one project; do not re-derive)

**Coordinates and rotation**
- Manifests in Unreal cm (+X forward, +Y right, +Z up). Scene Graph is Forward=X,
  Left=-Y, Up=Z. Creative devices return `/UnrealEngine.com/Temporary/SpatialMath`
  vectors: convert by hand `vector3{Forward := U.X, Left := -U.Y, Up := U.Z}`.
  A Scene Graph file can import only `/Verse.org/SpatialMath`.
- Store part rotations as [RX, RY, RZ] right-handed about Forward/Left/Up (what
  `MakeRotationDegrees` takes). From an Unreal yaw: RZ = -yaw; Unreal Rotator
  yaw = -RZ, pitch = -RY. Refuse roll unless its sign is pinned by a test.
- Editor Python: always build `unreal.Rotator(pitch=..., yaw=..., roll=...)` with
  keywords. Positional `Rotator(0,0,-90)` set yaw, not roll, in one UE build.
- A yawed parent changes both child translation and rotation; compose transforms,
  and refuse tilted parent mounts until full composition is tested.

**Lamps**
- Recommended: lamps are **emissive faces**, not light components. Encode bands in
  vertex alpha n/8 per face (example map: 1 head, 2 tail, 3 brake, 4/5 turn L/R,
  6 reverse, 7/8 auxiliary such as police bar, fog, underglow). One material reads
  the band and per-car parameters switch them.
- Give real light components (two headlight spots, shadows off) only to the car a
  player drives. Real lights on 12+ traffic cars cost entities and GPU.
- Read a mesh's bands with Geometry Script `copy_mesh_from_static_mesh` then
  `get_mesh_per_vertex_colors`.

**Collision and queries**
- Only the body mesh is `Collidable`; other parts are not (entity cost). Panels the
  player interacts with (doors, hood, trunk, lids) are `Queryable` so the interaction
  trace finds them.
- The body mesh's own collision decides what blocks. One project found bodies with
  no collision and others with one convex hull (a solid box). For enterable vehicles
  author explicit box collision per part (UCX or Geometry Script), keep openings
  clear, and never accept one hull spanning an interior.
- Toggle door collision off while a door is open or animating (planned there; verify).

**Per-kit extents**
- Record each body's front/rear bumper distance from the root (one project: bus
  -802..513 cm, box truck -346..361, sedan -213..246). Traffic spacing uses them.
  Re-measure on any body change (`unreal.load_asset(p).get_bounding_box()`; for exact
  numbers compare vertex bounds, see the roads reference).

**Verse limits hit**
- Building many kits in one server tick raised `ErrRuntime_ComputationLimitExceeded`
  after about 4 kits, and the error halted all session Verse. Yield between builds
  (`Sleep(0.1)` per kit worked there) and use the shared attach budget in
  uefn-scene-graph-kits.
- Rebuilding detail on many cars in one pass died with `ErrRuntime_InfiniteLoop`.
  Never rebuild more than one car per pass.
- `keyframed_movement_delta` translation and **scale are additive**. A delta with
  scale (1,1,1) adds 1 per segment: a 256-segment loop grew cars about 257x. Use
  `Scale := vector3{}` on every delta.
- A keyframe cannot turn 180 degrees or more: split spins into <= 90 degree pieces.

## 4. Runtime logic shape

One **root component** per vehicle (`veh_root_component`, example name):
- `Discover()` finds parts, lamps, exhausts and engine sounds under the root;
  stops the horn.
- `SetDrive(Speed, Steer)` spins wheels, steers, sets engine load;
  `SetBraking`, `SetHeadlights`, `SetTurn`, `SetHazard`, `SetEmergencyLights`
  (alternate two aux bands on a timer).
- `Honk(Seconds)`: Play, Sleep, Stop. `OpenPart`/`ClosePart` keyframe doors.

**Drive device** (player): a chair device as the seat (Interaction Angle 180),
input trigger devices for forward/reverse/left/right/exit/lights, a chase camera from
the orbit camera device (the first-person camera device did **not** apply to a
chair-seated player there), heading integrated once per frame, car moved along its
own forward, the seated chair following with `MoveTo` aimed one step ahead.

**Traffic device**: cars follow closed polyline lane loops; each frame applies, in
order, cruise speed, car-ahead spacing (bumper to bumper per kit), crosswalk signal,
blockers (players, live NPCs), honk episode, then eases speed and places the root.
Full order, constants and residency: `references/traffic-and-roads.md`.

**Hit damage**: speed above a minimum and a target inside the car footprint applies
damage once and honks once. Design note from that project: damage = per-vehicle-type
base x speed curve (e.g. taxi 0, car 25, large vehicle 80 rising with speed), shield
first. Ask whether a designer's number is a base or a flat value before coding it.

**Drivers and riders**: attach each to the car's real seat point (H-point), never a
reused character's pelvis. Accept only from an in-place screenshot (section 7).

## 5. Audio (summary)

Engine loop and horn as MetaSound preset assets with their own attenuation, created
in Verse on the kit entity, pitch/volume set per frame from load. One project's
observed shape, generic audio rules on uefn-audio. Details and numbers:
`references/assets-materials-bake.md` section Audio.
- A **looping MetaSound player autoplays**: every traffic horn sounded constantly until
  built with `AutoPlay := false`, plus a stop in `Discover` and a stop 0.5 s after spawn.
- Falloff cannot change from Verse at runtime, so each loudness class gets its own
  preset + attenuation pair; pitch, volume and horn length are Verse values per class.
- A preset without attenuation plays 2D at full volume everywhere.
- The log cannot prove audio. Someone must listen in a live session.

## 6. Looks, variants, bakes (summary)

- **Paint/wear/glass**: one material instance per car built at runtime; wear amounts
  are explicit saturated multipliers (noise is not trusted to stay in [0,1]); glass
  "down" is an opacity fade 0 closed / 1 removed. Clean and closed are the defaults.
- **Logos**: a separate UV channel (UV2) of six disjoint planar panels plus an SDF
  atlas sample in the vehicle master; `LogoEnabled=0` keeps the old look.
- **Variants**: same frame and skeleton, shells and add-ons swapped per preset;
  articulated add-ons (hatches, lids, roof signs) carry their own pivots and anim
  ranges; trailers need a measured coupling height match.
- **Bake tiers**: traffic shell (static parts merged, doors/wheels kept separate),
  full far mesh (everything at rest, no collision), parked (doors open baked).
All in `references/assets-materials-bake.md`.

## 7. Verification (what counts as proof)

Compile success is not runtime proof, and a log is not a visual or audio proof.

1. Compile: 0 errors.
2. Check the dirty package list before any push or launch: compile, Push Changes
   and Launch Session **save every dirty package**, including other people's work.
3. Launch, then read the log for lines your code prints. Recommended lines:
   - `veh_root <kit>: parts=N lights=N exhausts=N sounds=N` (lights=0 on traffic kits)
   - `traffic: N cars on M loops`, then a heartbeat every 10 s with blockers, panic
     state and **minimum bumper gap** (must stay >= 0; negative = overlapping cars)
   - honk episode lines `(n left)`, crosswalk stop/go, hit lines, drive in/out
   - never `ErrRuntime_*` (a runtime error halts all session Verse and raises a
     "terminate?" modal)
4. New Verse that references new assets cannot be hot-pushed ("requires cooking the
   content"): stop the game, Push Changes, or relaunch.
5. Visual: screenshot each kit, each attached rider/driver **in place** (front and
   side), each open door/lid, every bend and seam of a new route with the largest
   allowed vehicle. An isolated render hid wrong pose, height and shader in one project.
6. Audio: a person listens: silent pass-by except engine, honk count right, falloff.
7. Performance: frame pacing / server update gaps before and after at the same
   population. Compare against an idle baseline, not zero (one project's idle session
   already showed about one 250-300 ms server gap per 10 s).
8. Bakes: a separate fresh process re-reads the saved mesh (triangle count = sum of
   parts, slots, vertex colours, UV channels, collision) against the build receipt.

## 8. Performance rules

- Per-frame Verse work must not scale badly with car count: no O(n^2) spacing scans,
  no linear route lookups per car per step (binary search on cumulative arc length).
- Spread construction (`Sleep` between builds); at most one detail swap per pass;
  cap full-detail cars near the player (one project: 4).
- Far cars: body-only (one mesh, no lights/sound/FX) on one looping keyframed path
  per car (engine-side motion, zero Verse per frame). Same speed per lane means
  spacing never changes.
- Stop wheel poses beyond a far distance; let drivers follow at low rate (2 Hz there).
- Build traffic only while its zone is active (residency from the data-layer/zone
  controller, never a direct device reference or player detector).
- Bake static parts into one shell: one project went from 36 to 19 entities per sedan
  and 69 to 18 per bus.
- `creative_prop` budget: 100 spawned props per script device and 200 per island in
  that project's build **(verify; quota moves, see uefn-scene-graph-kits)**.

## 9. Pitfalls (symptom -> cause -> fix)

| Symptom | Cause | Fix |
|---|---|---|
| Kit assets break in UEFN ("missing package") | Raw uasset copy, or parts referencing an old master version | Reference-rewriting migrate; point parts at the current master |
| "Invalid access of scoped class" after Launch | Folder missing from `permissions.verse` | Add the nested `<public> := module:` line |
| All session Verse stops after spawning a fleet | Too many builds in one tick (`ErrRuntime_ComputationLimitExceeded`) | Yield between builds; shared attach budget |
| Session dies when a player enters a busy area | Many detail rebuilds in one pass (`ErrRuntime_InfiniteLoop`) | One swap per pass; keyframed far cars |
| Ring cars grow 100-300x | Keyframe delta scale is additive | `Scale := vector3{}` |
| Every horn blares from spawn | Looping MetaSound autoplays | `AutoPlay := false` + stop backstops |
| Sound everywhere at full volume | Preset has no attenuation | Assign an attenuation asset per class |
| Buses clip the car ahead | Centre-to-centre spacing | Bumper-to-bumper with per-kit extents; a new kit needs an extent row |
| Car honks forever at a blocker | Repeat honk timer | Honk episodes: random 0-N honks, then quiet until clear |
| Spawned rider/child entity disappears or stutters | Parenting under a native vehicle entity | FORT-1132735 note in uefn-scene-graph-kits; do not ship until verified |
| Traffic kit ships with no lamps | Lamp json missing, generator silent | Generator refuses missing lamp sources |
| Traffic still shows old parts | Baked shell stale after kit regeneration | Rebake the shell whenever its kit regenerates |
| Others' assets saved in your change | Push/compile saves every dirty package | Check the dirty list first; end the session instead of pushing |
| Validation "fix-up" rewrites unrelated assets | Clicked Run Validation Fix-up | Skip Fix-up |
| Python-set `@editable` array/string fails, or asset wrappers vanish on reload | Strings/arrays not settable from editor Python; wrappers made with `unreal.new_object` do not serialize | Set those in the Details panel; object refs via the `SavedActor` wrapper; grep the saved actor file for asset names |
| Removed `@editable` ref leaves stale data | Placed actors keep the old field | `actor.modify()` and save that package |
| Driver carriers deleted in a cleanup | Their class looked like a leftover | Give carriers a dedicated class and label; never treat them as leftovers |
| Panels rotate into the aisle | Positional Python Rotator | Keyword Rotator; read back every open axis |
| Server crash from a movement ability | `fort_ability_attribute.Gravity` modifier span (one project, pogo/jump boost) | Avoid Gravity attribute spans; use a Speed span **(verify)** |
| Static meshes became Movable | Later `AddComponent` promoted earlier HISM children | Set root + all components STATIC after the last add; assert readback |
| Harness NPCs never block cars | Spawners not registered in game NPC data | Test with real NPC spawners |

**Verify against Epic docs before relying on:** `TechArtToolsBPLibrary.set_asset_access_specifier`; Verse construction of a generated
MetaSound preset class on an entity with `Sounds`/`PitchBase`/`VolumeBase`/`AutoPlay`
(uefn-audio says `sound_component` was `<epic_internal>` on 41.30); `SoundAttenuation`
creation via editor Python in UEFN; prop spawn quota; `keyframed_movement_component`
behaviour with seated players; `gameplay_camera_first_person_device` with chair seats.

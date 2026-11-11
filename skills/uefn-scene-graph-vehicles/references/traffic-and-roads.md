# Traffic, routes and roads

Part of `uefn-scene-graph-vehicles`. Example class names (`veh_traffic_device`,
`veh_far_ring_device`) are one project's, not Epic API. Numbers are one
project's measurements or defaults.

## 1. Traffic step (per frame, per car, in this order)

1. Target speed = cruise (x a panic factor while a shared "panic" flag is on).
2. **Car ahead on the same loop**: `Need := GapCm + Car.Front + Other.Rear`
   (bumper to bumper, per-kit extents). Slow linearly inside `Need + 450` cm, stop at
   `Need`. Default gap there 400 cm (it was 900 centre-to-centre, and buses clipped).
3. **Crosswalk** at Walk within a stop distance ahead and a side window: stop
   (skipped in panic).
4. **Blocker** (player, or a live non-hostile NPC from game NPC data) within a stop
   distance ahead and 250 cm aside: stop.
5. **Honk episode**: blocked for `HonkAfterSeconds` -> draw
   `HonksLeft = GetRandomInt(MinHonks, MaxHonks)` once (0-3 there), honk every
   `HonkRepeatSeconds` until 0, stay quiet until the blocker clears, then reset
   `HonksLeft = -1`. A hit honks once.
6. Ease speed (brake 1400, accelerate 450 cm/s^2 there), advance arc length `S`,
   place the root, `SetDrive` / `SetBraking`.

Panic: nobody blocks, crosswalks ignored, cars speed up; spacing stays.
Other road users (buses, taxis, convoys) register their live pose, speed and
front/rear in one shared registry; a car treats one in its lane rectangle as a
leader when heading dot > 0.7, else as a yield. Keep exactly one reporter per
signal junction (last write wins).

Add a log line for each rule so a session log can prove it.

## 2. Consumer settings that bite

| Setting | Behaviour seen |
|---|---|
| Loop index list | Empty selected **all** eligible loops; a newly appended loop started on every such device. Assign indices explicitly. |
| Cars per loop | Code used `Max(1, N)`, so 0 was not "off". |
| Kit id list | Empty fell back to defaults; ids must exist in the kit index. Restrict tight streets to measured kits. |
| Zone name | An empty or unregistered zone name returned resident = true (always on). |
| Surface routes opt-in | Surface-height routes need opt-in plus a measured per-kit lift; a missing lift skipped the spawn. |
| Far ring | Place exactly one; district controllers must not each start one (double populations look like density or stutter). |

One controller per district/zone so cars exist only while a player is in that
zone. Residency follows the zone registry fed by the data-layer controller. A
proof/demo device spawns on `OnBegin` even with logging off: keep it out of production.

## 3. Routes

- The follower is a **closed polyline loop**, not navmesh driving: no junction
  priority, route choice, lane change or cross-route spacing. A separate route
  through another active corridor needs explicit shared handling and a test.
- Route data: a committed JSON of routes plus a deterministic generator that writes
  the Verse route table. **Append only**: placed devices store numeric loop indices,
  so removal or reordering is unsupported. Updates carry the prior route hash.
- Stage generated Verse **outside** the Content tree; a second copy of the
  definitions compiles twice.
- Input points `[X,Y,Z]` in Unreal world cm; output Forward=X, Left=-Y, Up=Z. Do
  not pre-negate Y. Do not repeat the first point; measure the closing edge too.
- Right-hand traffic: the right of direction `(dx,dy)` in Unreal world XY is
  `(-dy,dx)`. Compute lane offsets with that formula, never by eye (one project got
  the first loop backwards).
- Lane centres from road tiles: e.g. 500 cm lanes on a 1000 cm road are +-250 cm
  from the centreline. A generator "centreline + return" mode with a fixed offset is
  only valid for roads that match that offset.
- Tree-shaped street networks have no block loop: run out-and-back loops with real
  turnarounds inside paved area. Hide "leave/arrive" by turning cars around out of
  sight (a tunnel); the follower never despawns.
- Graded routes need pitched poses along the route, or cars clip ramps.
- Surface-height routes carry real road-surface Z; the consumer adds the per-kit lift.
  Do not also add a legacy fixed raise.
- Long trailers need their whole swept envelope cleared, not the tractor path.

## 4. Measuring roads (read-only editor Python)

- Capture exact actor object paths from selection, not labels or broad iterators;
  cap counts (64 actors, 32 mesh components, 256 instances per component there).
  Metadata and bounds are not proof of a drivable surface.
- Dump every HISM instance transform of one exact road actor when a district road
  HISM exceeds the cap.
- **Trace pattern**: every ~200 cm along every edge including the closing seam,
  trace down from Z+250, forward at Z+100 and both body sides at Z+60. Under a
  roof, start below the ceiling. Lamp meshes, speed bumps and decals are harmless
  hits; parked props, walls and barrier devices are real blockers.
- Spline roads: read the actual spline/deformation; undeformed mesh bounds are wrong.
- `set_actor_location` from Python did not dirty the package: call `actor.modify()`
  first. Moving an attached parent moves its children; move the parent only.
- Place a Verse device by its full class path, set editables with
  `DeviceToolset.SetDeviceProperty` (JSON values, e.g. `"<Zone>"`, `[2]`, `true`) and
  read back with `GetDeviceProperties` **(verify on your build)**.

## 5. Road collision proxies (complex-as-simple)

Swap a road mesh's complex collision for a decimated proxy
(`StaticMesh.complex_collision_mesh` + `CTF_USE_COMPLEX_AS_SIMPLE`). Lessons:
- Compare **vertex bounds**, not `get_bounding_box()`; stored bounds were 18-290 cm
  looser than LOD0 vertices on some originals. Refuse a proxy off by > 10 cm.
- Prefer exact proxies (planar dissolve, no collapse): one road went 4268 -> 540 tris.
- The **in-editor placed-instance trace gate decides**, not an offline ray gate.
  Trace each point with `PrimitiveComponent.line_trace_component` on the placed
  component itself, so ghosts and overlapping copies cannot answer. It returns
  `(hit_location, hit_normal, bone_name, hit_result)` on a hit, None on a miss;
  index 1 is the normal, not a height.
- Run a control gate before any change; stop if it fails.
- **Stale physics**: never gate in the job that rebuilt the mesh. Order: assign (end
  job), two ticks >= 3 s apart with >= 30 frames, re-register the placed components
  (own job), two more ticks, then gate. Right after a map open, actors still stream.
- Rebuilding a proxied road with distance-field resolution 0 brought holes back at
  the same points; 0.5 landed clean. Mechanism unknown.
- Read the stored distance-field size from the saved package, not the live editor
  (the editor builds one in memory).
- A reverted assign leaves the editor holding the stripped mesh until restart.
- The FBX import adds auto LODs to a proxy; remove them (collision reads LOD0).
- Spawn probes non-transient with a `TMP_` label and destroy them by captured
  object; transient actors are missing from `get_all_level_actors()` and stay as
  invisible blockers.
- Attribute every hole: a coplanar duplicate copy at dz <= 1 cm is not a hole.

## 6. Far traffic

- **Keyframed ring**: each body-only car gets one looping
  `keyframed_movement_component` path over its whole lane (segment translation deltas
  plus yaw turns, linear easing, duration = length / cruise speed).
- **Prop ring**: creative props looped on the CreativeAnimation
  `animation_controller` play smoothly on the client. `creative_prop.SetMaterial`
  only reaches the root mesh, so a flashing light bar was made the root mesh and
  swapped between two materials. Props only replicate near the player.
- **Static fake**: one baked mesh of light points with a world-space light material,
  placed once on the far layer, for traffic seen from very far.

## 7. Signal heads (reference sim notes)

From one project's Unreal reference traffic sim:
- A signal head's facing is NOT its thin bounds axis (the hoods make the facing axis
  the long one). Prove facing with a camera down an approach.
- Group heads by facing axis per junction phase; double-faced heads with one shared
  emissive region need separate overlay lamps, not material edits.
- Keep car look-ahead short (100 cm there); 160 cm stopped cars for pedestrians idling
  on the kerb. Keep pedestrian wander targets off crosswalks.

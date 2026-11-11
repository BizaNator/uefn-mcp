# Ride kits (carnival rides as Scene Graph runtime kits)

Part of `uefn-scene-graph-vehicles`. Example names (`carnival_ride_device`,
`ride_part_component`, `RIDE_<id>.json`) are one project's. Measured on UEFN 42.30
in that project unless noted.

## Why keyframed kits

- The source ride Blueprints were rigid parts plus `RotatingMovementComponent` rates
  (plus a timeline on two rides). "Porting the BP" = reading those numbers.
- Skeleton + Sequencer was rejected there: Verse skeletal playback on an entity was
  `epic_internal`, a sequence fights an editable ride time and random idle spins,
  and a seated player cannot attach to a bone. See uefn-verse-pitfalls for the
  current skeletal status.
- Scene Graph cameras were `@experimental` (not publishable), so the ride camera was
  a normal first-person camera device shared by the ride pool **(verify current status
  in uefn-scene-building)**.

## Workflow

1. Dump the source Blueprint headless (read-only): each part's relative transform and
   each rotation rate; dump mesh bounds. Assert on your own "OK" log line plus the
   JSON, not the commandlet exit code.
2. Use the same meshes the placed UEFN prop uses. Material slot names come from the
   project asset digest.
3. Write a spec JSON (parts tree, below) and generate `ride_kit_<id>.verse` plus an
   index. Unit-test the axis/facing math and a `--check` that outputs are current.
   Make the generator write only to an explicit `--out` (an unknown flag once wrote
   into the live tree).
4. Offline Verse check: the ride code adds 0 errors and the rest of the project's error
   set is unchanged.
5. Install in an agreed editor window (every `.verse` under Content compiles next
   build, and the build saves every dirty package). Place the ride device at the
   prop's pivot, add pooled chair devices (Visible In Game off), hide the placed prop
   (Hidden In Game, collision off). Do not bind the device to the streamed prop
   (streamed-reference validation error).
6. Playtest: interact a seat -> seated and carried with spin and swing; ride lasts its
   time; everyone let off; idle twitch with nobody aboard; ride entities removed a
   delay after the last player leaves the activate radius.

## Mapping rules (proven point by point in tests there)

- Unreal cm -> `vector3{Forward := X, Left := -Y, Up := Z}`.
- Unreal RotationRate (deg/s, one axis) -> Scene Graph right-handed spin:
  **yaw +R -> -R about Up; pitch +R -> -R about Left; roll +R -> +R about Forward.**
  Refuse rates on two axes at once.
- Every keyframed entity starts unrotated; a fixed yaw sits on a holder entity above
  it so the spin axis matches in both frames.
- A spinner under a spinner keyframes in its parent's frame. A child with the parent's
  axis and `-Amount` stays level (Ferris-style gondolas).
- Bob: ping-pong `Amount` cm up, a `Period`, a `PhaseDelay` to stagger rings.
- A chair pivoted at the ride origin swings from its hang point via a pivot entity at
  (bounds centre XY, bounds max Z) with the mesh offset back by the same amount.
- Spins split into <= 90 degree linear pieces; ramps as 6 constant-speed steps.
- Keyframed motion is client-smooth. The rider's pooled chair follows the seat with
  `MoveTo` aimed one step ahead (a turn about the ride's vertical axis, or the seat's
  last world step repeated for rides that translate seats).

## Spec: parts tree

| Key | Meaning |
|---|---|
| `name` | unique per node |
| `at` | Unreal cm in the parent node, or "pivot at bounds" of a mesh baked at the ride origin |
| `yaw` | fixed holder yaw (the moving entity inside stays unrotated) |
| `motion` | Spin from a source rate, Spin counter-of an ancestor, Bob, Swing/Lift about an axis |
| `meshes` | mesh + `at`, or `baked` (pivot at the ride origin); `collide`; `prompt` = the interact mesh |
| `on_node` | put the mesh component on the part entity itself (no child entity) |
| `seats` | seat positions and facing (travel / inward / outward / yaw); several seats can share one prompt |
| `children` | nested nodes |

## Merge moving parts

Recommended: keep separate only the parts that move. Merge each moving group into one
mesh and put it `on_node`. One hero wheel went 115 -> 50 entities and 49 -> 17 meshes.
- A light chase on a merged mesh needs one emissive slot per phase group (e.g. four
  wheel quarters), since one MI pulses a whole slot.
- An in-place reimport with renamed slots mapped sections to the wrong slots and still
  passed the importer check: read back sections per slot.
- Merged chrome shades differently from rotated instances (normals follow import
  tangents).

## Hero ride stand-in

For a ride visible from far away but built only for an event: keep static stand-in
meshes of the kit's rest pose on their own non-spatially-loaded data layer. Swap with
a cinematic sequence device whose sequence has a data-layer track, only once the kit
is whole (+0.5 s for clients), and back before the kit is removed. Either failure
leaves one wheel visible, never zero or two. Event cues open/close the ride; close only
after every rider seated since open has had their close cue or left.

## Performance

Build rides one at a time through a shared build slot with a gap, attached piece by
piece. A 115-entity build peaked at 157 ms between server updates there. Measure
against the idle baseline.

## Seat heights

Measure each seat point against the surface under it in the ride frame and record the
offset. Judge seat height from a side view: a third-person camera about 1.5 m above the
rider makes a correct seat look wrong.

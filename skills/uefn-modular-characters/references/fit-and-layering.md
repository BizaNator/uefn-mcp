# Garment fit, refit, layering and body hiding: detail

The numbers on this page come from one studio's library, where every garment was refit to many body types. They
are starting values to calibrate on your own pieces, not engine limits.

## Example library layout (one studio, for orientation only)

- Body families: female and male, each with one armature and one topology. 8-9 body types per family, from gaunt to
  very heavy.
- Each master garment is baked once per body type of its family. In addition, there is a remove-mesh fragment per
  (garment, type), and a cover list per type.
- Per-type minimum offer, set by the owner: 12 tops, 12 bottoms, 6 outerwear and 8 shoes on every type. With exactly
  12 bottoms, every bottom had to pass on every type, because there was no spare.

Use your own names. Example placeholders: `SK_<Project>_<Master>__<BodyType>` for a bake,
`SK_<Project>_RM_<Master>__<BodyType>` for its remove-mesh fragment.

## Masters and duplicates

- A master record holds the checked source (with sha256), a zone layout (one role per face index) and a recipe:
  bake, fix, look, deliver and verify commands.
- **Duplicate test.** Weld at 0.01 mm, then hash the topology with 4 rounds of Weisfeiler-Lehman on the vertex-face
  graph. Hash the vertex-colour role layout separately. Classes:
  - IDENTICAL: same topology, same zones, and every vertex within 1 mm after rigid alignment.
  - SAME_MESH_SAME_VCOL_SHAPED: same topology and zones, but the shape moved. Per-type bakes fall in this class.
  - SAME_MESH_DIFFERENT_VCOL: same mesh with a different zone split. Pick one split.
  - SIMILAR: different topology that only looks alike. Look at it before deciding.
- Same tri count but a different hash (a flipped quad diagonal or a seam weld): compare index triples. At least 95 %
  matching triangles means the same mesh.
- Bake checks:
  - every type has a bake on disk;
  - the sha256 matches the record;
  - the status is PASS or WARN;
  - every bake has the same vertex and triangle counts;
  - each bake agrees with the reference bake on at least 94 % of index triples and 98 % of zones (below that, FAIL).
- Exception: a per-type cut (for example sleeveless armholes) changes the topology, so those bakes are no longer one
  master topology. Fall back to UV-centroid matching to carry zones, and report the unmatched faces.
- Removing duplicates is a **plan first**. List every derived asset (meshes, followers, thumbnails, preset
  references) and the re-points, and get approval before anything is deleted. A piece the owner rejected is never a
  master or a fix target.

## Refit method

1. Compute the delta field `D = target body - authored body` on the shared template.
   - Smooth it 4 times on the body.
   - Carry it to each garment vertex barycentrically.
   - Smooth it 3 times on the garment.
   - Cross-family pieces go through a precomputed vertex map (for example `xmap_<a>_to_<b>`).
2. Push each piece to its layer clearance. Example clearances (mm): socks 1.5, gloves 2, bottoms 2.5, shoes 3,
   tops and one-pieces 5, necklace 6, outer 10, scarf 12, belt and bag 13.
3. Run the skin-poke fix (about 6 passes).
4. Reweight with at most 4 influences, taken from the target body.
5. Fixes that solved most of the failures:
   - **nocap**: push against the body without its hidden seam-cap n-gons (the waist, ankle and wrist
     cross-sections). With the caps, hem vertices bounced between opposite caps.
   - **chain**: start from the fit of the nearest passing type, in girth order (for example
     Average -> Big -> Very big).
   - **relax**: clamp every vertex to its authored offset shell (the region maximum + 5 mm) before the push.
   - **hem re-projection** on the big types. Crop styles keep their length.
6. Status rules:
   - PASS: 0 garment vertices more than 2 mm under kept skin, 0 visible skin pokes in bind after body hiding, and at
     most 2 pokes in every motion frame.
   - WARN: at most 5 pokes in bind and at most 5 in motion.
   - FAIL: anything else.
   - **Flap** (applied on top of the above): 3 or more vertices more than 45 mm beyond the authored shell is a FAIL.
     Clean slim fits reached 34-39 mm; visible shoulder flaps reached 63-121 mm.
7. Motion frames can be procedural: walk, jog, sprint, jump apex, crouch and sit. The accurate check is the real
   animation in a playtest.
8. A re-run after a body change may only keep or improve each fit's status. Otherwise keep the old file.

Known weak spots of linear-skinned refits:
- big-type bottoms crouching;
- cross-family pieces on heavy types;
- sleeveless armholes;
- straight-front pieces (aprons, gown fronts) on very heavy bodies.

A simpler "representative" refit path also works for a rest-pose increment: scale tops by a percentage in width and
depth, scale bottoms radially around the joint segments, then do two bounded surface pushes. Label the results as
rest-pose only, not motion-cleared.

## Shoes

- Add a shoe only when its construction is new. A different material on the same construction is a material look,
  not a new mesh.
- Keep the authored shape. The whole foot, and the leg inside a boot, go into the remove-mesh cover. Push only the
  part of a boot shaft above about 13 cm off the calf.
- **Open-foot** pieces (sandals, toe socks) keep the foot and the toes visible.
  - Skip poke hits in the far half of the foot section: the inward ray hit the footbed on the far side and threw
    wedges.
  - Let the footbed only sink, by the smallest cap that passes.
- A face-sampled push on tall shafts and socks can throw laces outward. Revert it per fit when it adds a flap.
- A shoe is never tucked under a sock or trouser leg. Calf socks are the innermost layer.
- Raised heels need a heel foot pose in locomotion. Otherwise, bind-pose soles sit 81-123 mm under the floor.
- **Check the units of a review pose.** One review applied a 0.01 rig scale, so a 77 mm pelvis lift became 0.77 mm.
- Never rename a creator option label: saved looks store option names.

## Layering: clip and tuck

1. Assign layers from a table. Force calf socks to layer 0 by name. Shoes are never tucked.
2. Process each inner piece against the union of every higher layer, innermost last.
3. **Clip:** drop the polygons fully covered by a jacket, top, belt, apron, shoe, bottom or one-piece.
   - Keep 2 rings of margin.
   - Keep everything within about 3 cm of the outer piece's open edges.
   - Never clip under ties, necklaces, bags or straps.
4. **Tuck:** move the kept strip about 5 mm under the outer piece, never closer than 2 mm to the skin.
   - The outer piece may move out at most about 3 mm (10 mm made vest spikes).
   - Report tucks deeper than about 90 mm and leave them.
5. Write the result:
   - Shallow tucks (6 mm or less) go into the piece itself: same topology, positions only.
   - Deeper tucks and clips become look-specific copies for export, plus clip fragments for the creator.
6. Gate: accept the fix only if crossings do not rise in any judged pose and the visible pokes rise by 2 or fewer.
   - Judge bind, stride, sit and arms up.
   - Record crouch, but do not judge it on a procedural crouch: it folds the knees into the chest.
7. Hot-spot refit: move cloth over a remaining poke out by its depth + 3 mm, capped at about 15 mm (6 mm for gloves
   and socks). Only do it where pokes drop and crossings do not rise.

Measured result of one pass over 79 presets:
- garment-through-garment crossings: 19,533 -> 8,019;
- skin pokes over 5 mm: 13,746 -> 1,160;
- clean presets: 1 -> 18.

## Body hiding

**Creator (Mutable).**
- Tag the body section, for example `<Project>_BodySkin`, and tag every other section by its option.
- Give every garment option a Remove Mesh modifier (`CustomizableObjectNodeModifierRemoveMesh`), with RequiredTags set
  to the body tag and fed by its fragment.
- An outer option also removes the covered polygons of the inner piece (RequiredTags set to the inner option's tag).
- Compile the root CO in a **fresh process**. Child objects are found through the asset registry.

**Fragment.**
- Cut the covered faces from the FINAL body file, then grow the cut by one ring.
- The ring itself is not removed, so a fragment that ends exactly at the garment edge leaves its last ring of skin.
  It can also strip too much: socks and flat shoes left holes in the foot where the fragment was larger than the
  garment.

**Engine-truth gate.** Fragments behave differently in the engine than an offline model predicts, so test them there:
1. Compile the root CO.
2. Bake a transient instance per option: its body type only, every other slot empty.
3. Bake one all-off baseline per body type.
4. Export the baked body meshes. Observed: GLTF export works headless; FBX export needed a render component and
   crashed headless.
5. Match the baked triangles to the exact body by position, and diff each option against its baseline. Report:
   - `show_through`: surviving body faces that the garment hides;
   - `pokes_deep`: skin 2 mm or more outside the cloth;
   - `holes`: removed faces that the garment does not cover.
6. Delete the temporary bake folder afterwards.

**Export (UEFN).**
- The gate needs the same mesh on the driver and on the visible body, so faces cannot be deleted.
- Ship a same-topology body per preset look. Keep the same weights and bones, and pull the covered interior vertices
  toward their bones.
- Measured cost in one cast: about 1.2 MB of upload per body, 0 extra GPU triangles.
- Any look that is not exactly a preset's garments exports with the whole body.

## Inside/outside and crossing tests

- Exclude the seam caps (they point inward) and contact zones (where a normal ray hits the body within about 5 cm).
- Test every triangle, including those on open boundaries (hems, lapels).
- An exact closest-point query made the crossing test about 14 times faster than the naive one.
- A single giant triangle (20 cm circumradius) can make a KD-tree ray query return thousands of candidates per
  sample. Brute-force the large triangles separately.

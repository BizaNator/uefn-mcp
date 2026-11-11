---
name: uefn-modular-characters
description: Build UEFN characters from modular parts. Covers several body types on one shared skeleton; heads joined through a neck contract (seam ring, size, seat); garments, hair, hats, shoes and accessories as separate skinned parts; refitting a garment to a body type it was not authored on; hiding the body under clothes (remove-mesh fragments, deflated same-topology body) and layering one garment over another (clip and tuck); fitting hair and head items to each head; vertex-colour role masks; cloth vs rigid pieces; merging parts vs keeping a kit; how many parts and materials a character can afford; and Mutable (Customizable Objects) as an authoring front end, compared with what actually ships to UEFN (baked, morph-free skeletal meshes and followers). Also covers verification and pitfalls. Skeleton, scale, the CBP and NPC devices are in uefn-character-import. Shading and faces are in uefn-stylized-characters.
---

# Modular characters for UEFN

A modular character is a set of parts that share one skeleton: a body type, a head, and the clothes, hair and
accessories worn on them. Any head and any outfit should fit any body type. This page covers the method and the
contracts that make parts swap safely, plus the checks that prove they do.

This page is NOT about:
- Skeleton, scale, CBP assembly, followers and NPC devices: `get_skill('uefn-character-import')`.
- Faces, skin shading and stylized looks: `get_skill('uefn-stylized-characters')`.
- Asset prefixes and folders: `get_skill('uefn-asset-org')`.
- Material stacks (`MI_` -> `MM_` -> `M_`) and instruction cost: `get_skill('uefn-materials')`.
- Island memory, download size, Memory Calculation: `get_skill('uefn-performance-audit')`, and for lowering it,
  `get_skill('uefn-memory-reduction')`.

Details: [references/fit-and-layering.md](references/fit-and-layering.md),
[references/heads-and-head-items.md](references/heads-and-head-items.md),
[references/ship-and-budget.md](references/ship-and-budget.md).

## 1. Part architecture

| part | form | contract it must keep |
|---|---|---|
| body type | skeletal mesh, one per type, shared by many characters | shared skeleton, seam rings, neck cuff ring, no morphs |
| head | skeletal mesh (or a render-only follower), one per character | neck contract ring, size and seat standard, fixed slot names |
| garment (top, bottom, outer, one-piece) | skinned part, one **bake per body type** | master topology and vertex order, one cloth slot, role mask |
| shoes, socks | skinned part per body type (shoes bend at the ball of the foot) | foot cover fragment, sole clearance |
| hair, beard | skinned part per head (or per head class) | scalp clearance, tail clearance over clothes |
| hats, glasses, earrings | **rigid** item: one transform per head | shape preserved (no per-vertex push) |

Rules that make swapping work:
- **One master per garment and many generated bakes.** Each per-body-type asset is a generated bake named after
  its master, e.g. `SK_<Project>_<Master>__<BodyType>` (example name). Nobody edits a bake by hand. A fix goes into
  the master's recipe and is re-baked.
- Bakes keep the master's topology and vertex order, so zones, UVs and the role mask are copied by **face index**.
- Two pieces with the same topology hash and the same vertex-colour layout are duplicates. Keep one master. The
  per-type bakes of one master are "same mesh, same zones, shaped". See
  [fit-and-layering.md § Masters and duplicates](references/fit-and-layering.md#masters-and-duplicates).
- Keep the source of each master outside the shipping Content tree, with a sha256, so a later edit knows which
  bakes it must regenerate.

## 2. Body types

- **One armature per body family** (for example one per gender). Non-leaf bone rest poses never change between types,
  so every type of a family has the same height. Types differ only in vertex positions and in the rest heads of
  secondary-motion leaf bones.
- **Same topology for every type of a family.** That lets you transfer garments by correspondence and reuse one
  remove-mesh fragment layout.
- Split the body into shells (upper, lower, hands, feet) with hidden caps and **coincident seam rings**. The twin
  vertices of a seam carry identical weights. In the welded flavour, each seam copy gets the averaged outer normal,
  with the caps excluded.
- **No morph targets ship.** Bake features (navel, chest shape, nail length) into positions, or make them variant
  meshes or small parts. Colour them with material parameters over a vertex-colour region mask.
- At most 4 bone influences. Weight secondary-motion leaves with a script, never by hand.
- A position pass may change only positions. It never changes topology, UVs, colours, slots or weights, and it never
  moves the neck cuff ring or the seam rings.
- **After any body change, refit the wardrobe.** In one measured pass, rounding the bodies made 21 of 68 (type, slot)
  pairs poke through by up to 29 mm. Swap bodies, wardrobe and cast pieces in ONE atomic step.
- Check every type from the back and the side as well as the front. A pass that only checked the front of one
  family left square butts on the other.

## 3. Head and neck contract

The head joins the body through a **cuff ring**: a fixed ring of vertices (16 in the source studio) with fixed
positions and weights, stored in a versioned contract file per body family. Every body type ends on the ring and
every head part's neck starts on it, so any head fits any body of its family.

1. **Size and seat before the neck.** Scale the head to the project's head standard and set its seat offset first,
   then build the neck. Never the reverse.
2. **Build the neck from a library neck** that has the same sector count as the ring. Do not loft a new neck from
   nothing. Walk the ring from the FRONT (sector 0 = front). Sorting the ring by `atan2(y, x)` starts it at the
   character's side and twisted every neck by about 88 degrees.
3. Girth must stay monotone from cuff to collar (no hourglass). Judge neck width against the skull without the ears.
4. The face surface never moves in this step: face and eye positions, UVs, colour, weights and corner normals stay.
5. The bottom ring must equal the contract (source tolerance: 0.001 mm on positions and 1e-6 on weights).
6. The ring follows the **assigned body's** family, not the character's identity.
7. **A neck change re-fits that head's hair and caps.**

Moving the ring is a new contract version. That means rebuilding every body and every head part. Details, names and
the closure probe: [heads-and-head-items.md](references/heads-and-head-items.md).

## 4. Garment fit and refit

To fit a garment to a body type it was not authored on:
1. **Correspondence transfer.** Take `D = target body - authored body` on the shared template topology. Smooth it on
   the body, carry it to each garment vertex barycentrically, and smooth it again on the garment. Go across families
   through a precomputed map.
2. **Push to a layer clearance.** Each layer has its own distance from the skin (example values: socks 1.5 mm,
   bottoms 2.5 mm, tops 5 mm, outerwear 10 mm). Push against the body **without** the hidden seam caps, but test
   against the full body.
3. **Fix skin pokes**, then reweight to at most 4 influences from the target body, including the secondary leaves.
4. **When it fails:** start from the fit of the nearest type where the piece passes (a girth-ordered chain), and
   clamp each vertex to its authored offset shell before the push. Pick a variant per piece and type by status, then
   flap, then the worst motion frame.
5. **Status:** offer PASS and WARN only. Add a **flap rule** on top of the poke counts: 3 or more vertices more than
   about 45 mm beyond the authored shell is a FAIL, even when pokes are 0.
6. **Look at every new fit**, alone on its body, from the front, at 3/4 and crouched.

Shoes keep their authored shape: put the foot in a remove-mesh cover and push only tall boot shafts. Open-foot
pieces keep the toes. Raised heels need a heel foot pose in locomotion. Full method, thresholds and motion frames:
[fit-and-layering.md](references/fit-and-layering.md).

## 5. Layering and hiding the body

- **Never push the outer garment out to cover an inner one.** That crumples pockets and lapels and puffs vests.
  Instead, **clip and tuck the inner piece.** Clip removes inner polygons fully covered by the outer piece, keeping a
  margin near its open edges (armholes, hems, lapels). Tuck pulls the kept strip a few mm under the outer piece. Never
  clip under items that hang off the body (ties, necklaces, bags, straps).
- **Hiding skin in Mutable:** add a Remove Mesh modifier per garment option, fed by a fragment cut from the FINAL
  body, then **grown by one ring**. Observed on UE 5.8: Mutable Remove Mesh skips the fragment's open-boundary ring,
  so without the extra ring only 127 of 186 triangles were removed (verify on your version).
- **Hiding skin in the UEFN export:** the hidden driver and the visible body must be the SAME mesh, and the gate
  checks it. So do not delete faces. Ship a same-topology body with the covered interior vertices pulled toward
  their bones (one source pulled them 35 %). That costs upload bytes, but no extra triangles.
- Gate each layering change with **true triangle-triangle crossings** between every inner and outer pair, plus skin
  poke counts in bind and in several poses. Test triangles, not just vertices: a vertex-only test reads 0 while a
  tee shows through a jacket.
- Any top with any outer is a combination, not a piece. It needs per-pair clip fragments.

## 6. Hair and head items per head

- A hair piece fitted to one standard head shows the scalp on other heads. In one library, about 40 % of head-hair
  pairs did.
- **Hair:** use a radial warp about a cranium centre. Each vertex keeps its offset from the reference head's surface.
  Then run collision fixes that respect the authored offset, sampling faces as well as vertices. Clamp the ear
  band, and cap the fix displacement.
- **Long hair:** the part below the neck cuff is the "tail". It must sit outside the body and the outermost garment
  of each body type.
- **Hats and glasses are rigid:** one translate plus one uniform scale per head, with bounded moves. Never push
  them per vertex: a per-vertex push melted a whole library of glasses at once. Gate the shape: each edge within
  1 % of the source after scaling, and a Procrustes residual of at most 0.5 mm.
- Decide inside or outside by **ray parity**, not by face normals (head parts mix windings).
- In Mutable, per-head fits can be shape keys driven by a Morph Mesh Section modifier. **None of them ship:** bake a
  morph-free copy per look. Details: [heads-and-head-items.md](references/heads-and-head-items.md).

## 7. Vertex-colour role masks

- One corner colour attribute with **one role per face**. Example layout: R Primary, G Secondary, B Accent, and black
  for the unmasked Base, computed in the material as `1 - saturate(R+G+B)`. That gives 4 tintable zones and no
  texture.
- Every role must be visible: present at 1 % of the area or more (FAIL below), and ideally at least about 5 % of the
  rendered pixels. Each region should be at least about 3 x 3 cm.
- Assign the layout **once on the master** and copy it to every bake by face index. If you re-zone each type
  separately, one preset colour set paints differently on different bodies.
- Patch only the colour layer when re-zoning, so you do not undo other passes. Swap a file only if its sha256 still
  equals the one you read.
- Identical preset colours hide a working mask. Use distinct test colours when you prove the zones.
- Traps (observed): vertex colours that are **all identical** import as if absent and come in white. Fix this by
  nudging one corner's alpha by 1/255. Blender's default FBX import decodes stored colours as sRGB, so read them
  as stored.
- Decide what vertex **alpha** means once per project and keep it. The source reserved alpha for emissive.
  Material side: `get_skill('uefn-materials')`. CreativeProp vcol convert: `get_skill('uefn-vcol-items')`.

## 8. Cloth vs rigid pieces

| piece | ship as |
|---|---|
| flowing dress, long skirt, long hair, hat brims that should move | simulated cloth follower, only where motion is wanted |
| most garments, short hair | render-only skinned follower (no simulation) |
| shoes, caps, glasses, headbands, belts, most accessories | static mesh on a socket, or a rigid follower |

- A shoe as a static mesh on the foot bone does not bend at the toe (in one source, 36-53 % of shoe weight sat on
  the ball bones).
- A multi-bone garment is never rigid-attached.
- A rigid item uses the `head` bone or socket plus its recorded offset. Do not mix socket motion with leader-pose
  motion. Follower rules: `get_skill('uefn-character-import')`.

## 9. What ships to UEFN: Mutable vs baked

**Mutable never ships.** UEFN has no Customizable Object runtime, so no CO or COI package may appear in an exported
closure. Use Mutable as the **creator and front end**: pickers, remove-mesh wiring, morph sections and presets. Then
export each look to plain assets:
- one body type skeletal mesh (shared);
- the head and part meshes, or render-only followers built from them, with **0 morph targets**;
- per-look colour material instances that hold only the changed parameters;
- the character Blueprint (see `uefn-character-import`).

Traps observed on UE 5.8 Mutable (verify on your version):
- A Mutable bake writes a `CustomizableObjectSkeletalMesh` class that UEFN cannot load. Load it in a fresh process
  with a CoreRedirect to `SkeletalMesh`, then resave.
- Clipping with an open garment shell crashed the runtime. Use Remove Mesh instead.
- Table nodes silently drop sections that the default row mesh lacks.

More: [ship-and-budget.md](references/ship-and-budget.md).

## 10. Budget: parts, materials, draw calls

Each visible mesh component costs at least one draw call per material section. A kit trades about one extra draw
call per NPC for very cheap variety: in one measured project, a new crowd look cost about 0.35 MB of upload (a
character Blueprint plus tint MIs), against a whole new mesh for a merged character. Levers, from largest to smallest
in that project (the measured table is in ship-and-budget.md):
- Remove morph targets: they were about 57 % of mesh bytes.
- Use welded normals with faceting from the material: split normals multiply render vertices 3.7 to 5 times.
- Share body types.
- Make garment followers render-only.
- Use 16-bit UVs.
- Do not add engine LODs: they added 58-84 % of bytes and only help draw cost.

Merging all parts into one mesh gives the fewest components, but every look then becomes a unique mesh. Measure
before and after any change to shipped character assets (`uefn-performance-audit`). Do not open trim work that nobody
asked for when the numbers have headroom.

## 11. Verification

- Before calling a fit done:
  1. Re-import every exported file **alone** in a clean scene.
  2. Check: bone count and names, armature object name, 1 mesh, slot names, at most 4 influences, 0 unweighted
     vertices, UV set names, the role mask, and 0 shape keys.
  3. Pin every input by sha256.
  4. Check that every bake of a master has the same vertex and triangle counts, and that at least about 94 % of face
     index triples and 98 % of zones agree with the reference bake.
- Judge Remove Mesh by the **engine result** (compile, bake the instance, compare with a baseline), not by the
  fragment file.
- **A number is not a look.** Fit metrics passed on a hair fit that had an 85 mm hat-brim flare, and only the
  rendered sheet showed it. Use sheets with front, side, back, top, low angle and a side-by-side against the
  reference, rendered with flat shading and a grazing key light.
- Calibrate every check on a known defect and on a known-good piece. When a check gives the same alarming answer for
  every input, the check is the likely bug.
- Check at the destination: a freshly spawned character in a playtest, walking, jumping and crouching. A green gate is
  not a looked-at result.

## 12. Pitfalls

- When several FBX files are imported into one Blender scene, the second armature becomes `root.001` and a slot
  becomes `Cloth.001`. UE then adds an extra bone, and **Mutable discards the part**. Export each part from a fresh
  scene, claim names first, and assert them on read-back.
- A mesh object named like a bone renames that bone on FBX import.
- Changing a part mesh without rebuilding the followers derived from it ships stale geometry. In one source, 133 of
  165 followers were stale, which showed as crumpled shoes. Check staleness on every landing that changes a mesh.
- A newly built follower may reference a newly created helper asset (for example a reference-skeleton stub). Submit
  that helper in the same change.
- A sha mismatch on a head is a reason to check, not proof of a change. Compare positions first: weights-only
  revisions need no refit.
- Poke counts tuned for enclosing pieces (shoes) are not a gate for open garments: a known-good tee scored 67.
- Judge against the project's art direction. For example, faceting that comes from the material can be the intended
  style; thin white streaks are still a defect.
- Never delete superseded parts. Move them aside, outside the project tree, so a broad reconcile cannot add them back.

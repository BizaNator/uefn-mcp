---
name: uefn-stylized-characters
description: How to make stylized, cartoon or low-poly faceted characters and props that look good and stay cheap in UEFN. Covers choosing a look and its costs, a faceted look made in the material (derived facet normals) instead of split mesh normals, per-piece HARD (faceted) vs SOFT (smooth) finish, line techniques (barycentric edge lines baked into UV channels, SDF line-art textures), colour without big textures (palette strips, vertex-colour zones, a shared skin-tone atlas, SDF logos and marks), 2D face atlases (eyes, mouth, brows) driven from Verse through Material Parameter Collection lanes, keeping skin tone the same across head, neck and body, one-master-plus-instances design with static switches, face texture memory budgets, verification with in-context screenshots, and pitfalls. Use it before you design a character art style, write a character master material, add face animation, or cut character texture memory.
---

# UEFN stylized characters

This is the general method. The worked numbers come from one studio's faceted, toon-lit cast (faceted faces, skin and
clothing, thin edge lines, flipbook 2D lips and brows, palette-coloured props). That cast is **one example** of a
stylized look, not the target. Names such as `M_<Project>_Face` and `UseFacetNormal` are placeholders.

Read first, and do not repeat them here:
- `get_skill('uefn-materials')`: master → `MM_` → `MI_` tree, static switches that compile out, sample and instruction
  audit, blend-mode cost, UEFN node subset and cook.
- `get_skill('uefn-vcol-items')`: the R/G/B/Base vertex-colour MASK and CPD convert for props.
- `get_skill('uefn-ui')`: `material_block`, WBP Verse fields, and UI material widgets.
- `get_skill('uefn-asset-org')` for prefixes, `get_skill('uefn-scene-building')` for per-instance tint on prefabs,
  `get_skill('uefn-performance-audit')` / `get_skill('uefn-memory-reduction')` for island memory numbers.

Details: [references/shading-and-lines.md](references/shading-and-lines.md),
[references/faces-and-mpc-lanes.md](references/faces-and-mpc-lanes.md),
[references/colour-tone-and-budget.md](references/colour-tone-and-budget.md).

## 1. Scope

In scope: skeletal characters (heads, bodies, clothing, hair, eyes) and small props or items that share the look.
Out of scope: rigging and animation, cloth simulation, VFX (Niagara in UEFN has no Custom HLSL node and no Python graph
authoring, so keep that maths in Verse and feed the result to material or widget parameters).

## 2. Choose the look, then count its cost

Write the look down as a short list of decisions before you build anything. Each decision has a price:

| choice | how | cost / risk |
|---|---|---|
| Smooth toon | smooth normals, stepped or ramp lighting in the master | cheapest; shading bands can swim on low-poly meshes |
| **Faceted look** | per-triangle normal derived in the material (section 3) | ~2 % more pixel instructions, no texture samples; mesh stays welded |
| Faceted by split normals | flat or custom split normals in the DCC | 3.7-5x more render vertices in the measured cast; avoid |
| Edge lines (geometry) | barycentric line data baked into spare UV channels | 2 spare UV channels, a few instructions, no texture; data breaks on topology edits |
| Line art (texture) | painted lines stored as an SDF texture | one G8 or BC4 texture per face; soft at low size |
| Outline shell | inverted hull (a second, flipped, pushed-out mesh) (verify in UEFN) | doubles the draw and vertex count of the piece; not used in the example cast |
| Colour by palette | Nx1 strip + per-face palette UV, or vertex-colour zones | near-zero memory; colour count is the strip width |
| Colour by texture | painted albedo per character | biggest memory line; only where the look needs painting (faces) |
| 2D face | flipbook atlases for mouth, brows, gaze on the face material | shared atlases are cheap; per-character atlases are not |

Terminology trap: artists often say "flat shaded" when they mean the faceted look. Confirm the reading before any change:
the faceted look is a material feature and must never be "fixed" by flattening or splitting mesh normals (that raises
the vertex count). Equally, do not report faceting as a defect on a cast whose style is faceted. Flag only what is
outside the written style (seams, streaks, wrong colours, poke-through). Ask the art owner one question when unsure.

## 3. Shading: derived facet normals

The recipe (stock nodes only):
1. `P` = camera-relative world position (WorldPosition node; verify the exact output option in your editor).
2. `Nraw = normalize(cross(ddy(P), ddx(P)))` with the DDX / DDY nodes.
3. Face it toward the viewer: `FacetN = Nraw * (dot(Nraw, CameraVector) >= 0 ? 1 : -1)`.
4. A static switch parameter (example name `UseFacetNormal`) routes every former `VertexNormalWS` consumer, and the
   material Normal output, to `FacetN`. Put the switch body in one shared `MF_` that every master calls.

Rules that held in production:
- Ship WELD meshes (one smooth normal per vertex, no sharp edges). The facet comes from the material.
- After the edit, no direct `VertexNormalWS` consumer may remain outside the switch, or lighting mixes two normals.
- Two-sided cloth: on the OFF branch use `VertexNormalWS * TwoSidedSign`, else back faces of open garments render black.
- Measured cost (one master each, default permutation): +16 pixel instructions on a ~950-instruction face, +24 on a
  ~1,200-instruction cloth master, 0 extra samples. The weight of a face master is its texture samples, not the facet.
- Verse-facing and UI-facing materials need a parameter announcement before rename (section 7).

**HARD vs SOFT per piece.** Pick per piece, not per character:
- HARD (faceted) by default: bodies, faces, eyes, most clothing, hair, facial hair, hats, accessories.
- SOFT (smooth): scarves, socks and stockings, flowing (not pleated) skirts, gowns, silky tops, satin gloves, pyjamas,
  slippers.
- MIXED: a hard piece with a soft zone (a sandal with a sock). Drive per-zone softness from the vertex-colour zone
  weights through the shared facet `MF_` (inputs: soft normal, facet amount, zone weights).
- Expose ONE Hard/Soft control per wearable slot to players or designers, and bake per-zone softness into the piece as
  constants. In the example this replaced 55 sliders with 11 controls.
- A fully soft piece should switch the facet path OFF, not set amount 0 (same pixels, 1223 → 1192 pixel instructions).
Record the finish choice in a list per piece, and review it as a contact sheet of HARD / SOFT / MIXED renders.

Details, the line encoding and the outline options: [references/shading-and-lines.md](references/shading-and-lines.md).

## 4. Lines

Two line systems served the example look. Pick one or both, and write down where lines are allowed.
- **Barycentric edge lines (geometry data).** A bake writes per-corner line distances into two spare UV channels; the
  material draws a line where the decoded distance is near 0. Lines follow chosen edges (creases above an angle, large
  planar regions) and are excluded from chosen areas (in the example: eyes, lips, nose, ears, inner face, neck). Stored
  per corner, so any later topology edit (welding, re-triangulating, joining a neck) needs a re-bake. An exporter that
  fills missing UV channels with 0 fills every triangle with line colour; with 1, no lines draw.
- **Line-art SDF texture.** Painted line art converted to a signed distance field, thresholded in the material. It stays
  crisp at a smaller size than raw line art, but capping it (1024 → 512) softens edges by 1-2 px. Mask out regions where
  lines must not appear (the inner face) before the SDF step, not in the material.
- Decide which visible lines are style and which are defects. In the example the edge lines were wanted, but thin
  bright streaks on faces were a defect to remove without losing the facets.

## 5. Colour without big textures

- **Palette strip** (props, icons, simple characters): every face carries one palette index; a mesh UV points at the
  texel centre of that index in an Nx1 strip (example: 64x1, sRGB, nearest filter, no mips, exact-colour compression).
  Recolour by swapping the strip on an `MI_`. The strip, not the icon, is what saves memory.
- **Vertex-colour zones** (clothing, hair): R Primary, G Secondary, B Accent, black = Base, one role per face (never
  blend two roles inside a face), each role at least ~5 % of the rendered pixels or its colour control seems to do
  nothing. Prop convert and CPD stamping: `get_skill('uefn-vcol-items')`.
- **Shared skin-tone atlas**: one small atlas of tone rows bound on the wrapper `MM_`, no per-character override, no mips;
  characters choose a row / tone / undertone by scalar. Decode it as sRGB when you fit tones offline (section 8).
- **SDF logos and marks**: one binary mask per mark (white inside, empty border), converted to an SDF, threshold and
  tint in the material. Check the contour and legibility at the target on-screen size and at far mips.
- **Text is never pixels**: leave blank panels on the mesh or icon and draw text at runtime (UI or per-glyph layout).
- Item icons can be exact orthographic bakes of the same palette mesh (no anti-aliasing, one sample per pixel), so the
  icon always matches the 3D item. A 64 px icon is ~16 KB RGBA8 or ~4 KB BC7 regardless of colour count.

Details: [references/colour-tone-and-budget.md](references/colour-tone-and-budget.md).

## 6. Faces: 2D atlases and MPC lanes

- Lips, brows and gaze are **shared flipbook atlases** sampled by the face material (example cells: mouth 4x2 visemes,
  brows 4x1, gaze 14 rows). No per-character lip, brow or iris texture; per-character data is placement vectors
  (centre, size, crop, padding), a tint, and an integer character index.
- Place features from the character's reference image relative to the 3D eyes (one similarity transform maps the image
  eye pair onto the mesh eye pair, then carries the mouth and brow boxes). Raw landmark boxes were up to 0.10 UV off.
- Set every face parameter explicitly on a new character's `MI_`. A master default left in place (default mouth atlas,
  default brow position) looks almost right in a thumbnail and wrong in game.
- **Driving faces at runtime.** Verse could not set materials on a spawned pawn in the example, so 3D faces read a
  Material Parameter Collection. A cinematic sequence device scrubs a level sequence whose only track keys one MPC scalar
  linearly; setting a playback frame writes a value. One sequence per (lane, parameter). Each material reads only the lane
  whose character value equals its own index: `mask = 1 - saturate(abs(laneCharacter - CharacterIndex))`.
  UI portraits and world billboards can take direct material writes from Verse.
- Lanes are leased and released (4 talk lanes = 4 concurrent talkers; 16 ambient lanes with fewer parameters).
  Ownership, not a sentinel value, decides who reads a lane: a paused sequence holds its last frame.

Recipe, lane table and traps: [references/faces-and-mpc-lanes.md](references/faces-and-mpc-lanes.md).

## 7. Master material design

- One master per surface role (skin, face, cloth, hair, eye, UI face), versioned `M_<Project>_<Role>_vNN`; wrapper `MM_`
  holds the defaults; characters get `MI_`s. Only masters are versioned; a behaviour change is a new master version.
- Features are static switches that compile out. **Adding a switch must not change pixels at its default**: prove the
  OFF permutation renders bit-identical to the previous master, and diff the contract (parameters added / removed /
  default changed, MPC reads, function calls, texture samplers). The only diff allowed is the feature you added.
- Character states (damage, infected or monster variant, dirt, tears) are material parameters on the same mesh, ideally driven through the
  MPC lanes. No duplicate meshes or duplicate character blueprints per state.
- If the master's Normal input was stored as a constant, routing a new normal into it may silently fail; route outputs
  through `MakeMaterialAttributes` (observed once; verify on your master).
- `MaterialEditingLibrary.get_statistics` reads 0 until that permutation has compiled: render it, wait, read again.
- Parameter names are identifiers (no spaces). Generated Verse and UI bindings read them from the asset digest, so
  announce a rename or removal to the Verse and UI owners before it lands and regenerate in the same window.
- UEFN limits: no Custom node (UEFN material subset; forum feedback, verify), project assets must not parent to or
  reference `/Game/Effects/Fort_Effects/...` (validation rejects it at launch for everyone), and assets created with a
  `/Game/...` path can land in engine content: create under your project mount.
- Compile, launch or render re-saves of materials and `MI_`s are normal. Keep and submit them.

## 8. Skin tone consistency

Faces, necks and bodies often use different masters, so equal tone parameters still render different skin. Measure,
then fix with `MI_` values or tool code, not master edits:
- Fit tones from the reference with the palette texels **sRGB-decoded**. Comparing linear BaseColor with raw 8-bit sRGB
  texels picked rows 2-3x too dark in the example (55 of 79 characters on the darkest row).
- Watch master-side brightness terms: a fake up-light (`grey = mid + 0.5 * N.z * range`) brightens up-facing body
  parts; a painted face atlas below the midtone darkens the face; a toon shadow multiplier darkens it again.
- Gate on the **albedo** (base colour buffer) face/neck and face/chest luminance ratios, target 0.85-1.15, median of the
  5-95 % band per region. Report the lit ratio too, but lighting geometry skews it.
- Derive tone from the source art; never hand-set it per character. Record any art-owner override with its reason.

## 9. Memory budget for faces

Character face textures were the biggest memory line in the example (533.7 MB peak against a 300 MB limit). The fix
was settings per texture role, never a resampled source image (MaxTextureSize caps the built size):

| role | example recipe | measured |
|---|---|---|
| face albedo atlas (packed greys) | TC_Default (DXT1) + CompressionNoAlpha, max 1024 | 1,400,320 B (BC7) → 701,440 B resident |
| toon shadow map (ILM) | TC_Default, sRGB off, mips, max 256-512 | 177,152 B at 512 → 46,080 B at 256 |
| line-art SDF | keep G8 (TC_Grayscale), max 512; BC4 only with proof | 50-56 dB PSNR after the cap |
| shared flipbook atlases | BC7 if uncompressed; cells multiple of 4 px | lip atlas 50.4 dB |
| palette / data lookups | untouched, exact colours, no mips | - |

Result: per character blueprint 49 → 27 MB resident; alternate-state variants 100 → 34 MB. Rules and traps (uncompressed
`TC_VectorDisplacementmap`, sampler-class guard, re-imports undoing the settings): see
[references/colour-tone-and-budget.md](references/colour-tone-and-budget.md).

## 10. Verification (nothing is done until seen in context)

- Screenshot every new look **in context**: the real mesh with its real `MI_`, lit like the game, front, 3/4 and face
  close-up, plus in-game or published-playtest shots for anything Verse drives. Thumbnails and headless renders are not
  evidence for faces or UI materials.
- Force full mips before a capture (set textures to never stream in memory, or force mips resident); low mips hide brows
  and lines.
- A/B every budget or master change: two A captures must be byte-identical first (noise floor), then A | B | diff sheets
  with per-texture PSNR and max diff. Differences should sit on line and UV-island edges only.
- Read back every static switch and placement parameter from a fresh editor process, not from the session that set it.
- UI-domain materials: compile in a live editor and check the log for failed MI compiles; a headless
  `draw_material_to_render_target` of a UI material returns plain white.
- Validate new assets **and their dependencies**, not only placed actors.

## 11. Pitfalls

- Fixing a "flat shaded" request by splitting normals: vertex count up 3.7-5x, and it fights the material facet.
- An exporter or join that zero-fills the line UV channels: every triangle drawn as line colour.
- Topology edited after the line bake: lines in the wrong places. Re-bake after every topology change.
- Line art painted inside the face (eyes, lips) because the mask step was skipped before the SDF.
- Master defaults left on a new face `MI_` (default lips and brows): plausible in a thumbnail, wrong in game.
- Image left/right vs character left/right: landmark region names are usually image side. Image (top-origin) vs DCC UV
  (bottom-origin) needs a V flip somewhere; know where.
- A face index left at the "none" value matches every unowned MPC lane and sums their held values.
- A sequence that never started does not evaluate its tracks: play it once at rate 0, then pause and scrub.
- Palette decoded as linear when fitting tones; per-character tone overrides of the shared skin atlas.
- Every re-import resets compression and size to importer defaults. The budget step must be the last import step.
- A read-back from memory is not proof of a save (read-only files fail the save while memory reads the new values).
- Data atlases whose rows or cells do not align to 4 px blocks break under block compression (a 14-row atlas of 9.14 px
  rows reached 13/255 error; held uncompressed).
- `get_material_instance_scalar_parameter_value` returns 0.0 for a missing `MI_`: check the asset exists first.

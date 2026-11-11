# Heads, necks, hair and head items: detail

## Neck contract

- **Contract file:** a versioned JSON per body family holding the cuff ring's positions (authoritative) and weights.
  If two copies of the contract exist, keep one authoritative copy for positions, and record any offset of the
  other copy instead of using its positions.
- **Order of work:**
  1. Register the head.
  2. Size and seat it.
  3. Build the neck from a library neck that has a matching sector count.
  4. Weld.
  5. Restore the normals.
  6. Export.
- **Size and seat** come from one table with a row per head. Add a row in its own change. Never re-measure existing
  rows. A seat correction chosen by eye edits only that head's `seat_translate` and gets a note.
- **Neck geometry:**
  - The collar sits at the cuff's own angles (no twist).
  - Girth is monotone from cuff to collar.
  - Trim a generated throat by topology walk, never by a z-plane.
  - Do not close a neck with a centroid fan.
- **Keep the face surface:**
  - Face and eye positions, UVs, colour and weights stay unchanged.
  - The weld pass sets faces smooth, and Blender then drops custom normals. Record the face and eye corner normals
    after the seat, and re-apply them after the join and after the weld.
  - Gate it with a read-back: 0 corners off by more than 1 degree.
- **Output names are exact.** For example: slots `Body, Face, Eye_L, Eye_R`; armature object `root`; mesh object and
  data `SK_<id>_HeadPart` (example). The bone set must equal the body's.
  - Blender appends `.00N` when a name is taken, so claim the names first and assert them on the FBX read-back.
  - Observed: an armature named `root.002` made UE add a bone `root_002`, and Mutable then discarded the head. A
    `Body.002` slot left the neck without a material.
- **Repairs:**
  - Keep the previous vertex order and compare array by array: positions, polygons, every UV set, colour, weights,
    normals and bones.
  - Do not import and re-export a head to repair it: that drifted bones by 0.5 mm.
- **Fit and projection:** register a projection to the eye-gated head part, never to a neck-attached object. One
  calibration fitted the cuff as the chin.
- **Gate:** bottom ring within 0.001 mm and weight difference within 1e-6; bones match; slots as above; names exact;
  0 face corner mismatches. The closure probe on the welded file must show:
  - exactly the ring's boundary edges (for example 16);
  - 1 hole;
  - 0 non-manifold edges.
- **Look** at the 3/4, back and side of every head. A green check is not a looked-at neck.

## Hair fit per head

When to re-run: any change to the heads, the head items, the bodies or the preset outfits.

1. **Frame.** Compute each head's outer radial function `r(theta, phi)` about a cranium centre, on a fine grid.
   Smooth it (about 7 degrees) so that ears and noses do not print into the item.
2. **Warp.** A vertex keeps its offset `o` from the reference surface:
   `rho' = r_T + o * sqrt(r_T / r_R)` for near offsets (about 3 cm or less).
3. **Collision fixes:**
   - Each vertex and each 5 mm face sample ends at an offset of at least min(authored offset, clearance) from the
     target. Example clearances: hair 2 mm, hats 4 mm, glasses 3 mm.
   - Ear band: test against a protrusion-clamped surface. Without that clamp, low-poly rims flared into an 85 mm
     brim.
   - Fix hair only in the scalp cone, and cap the fix displacement at about 20 mm beyond the warp.
   - A face that crosses the head moves only its near corners. Without this, the far corners flare.
4. **Base mesh choice.**
   - Library hair base: the family **envelope** (the cell-wise max over all heads). It covers every scalp but
     floats on small heads.
   - Face-anchored items (beards, earrings): use the **medoid** head instead.
5. **A character's own hair:** start from its published file on its current head. Push outward only above the ear
   line, and change nothing else.
   - Re-deriving it from other reference heads flattened a mohawk, floated a beard 25 mm and puffed a bob.
   - A crown "floor" only pushes out: it fixes sinking, never floating.
6. **Tail** (hair below the cuff + 2 cm):
   - Keep it at least 3 mm outside the body and outside the outermost garment along the body normal.
   - Cap the push per pass and in total.
   - Blend the skinning from `head` to `neck` and `spine`.
   - Hoods lying on the back stay outside the hair.
7. **Mutable wiring:**
   - Per-head shape keys (`HF_<head>`), per-family keys and per-body-type tail keys.
   - Use one Morph Mesh Section modifier per head object, matched by section tags.
   - Generate the wiring map from a census of the existing objects, and gate a rebuild on parity in BOTH
     directions. Fewer entries means wiring was lost; more means an unapproved roll-out. Observed: a rebuild with
     the hooks off silently dropped the hair-fit wiring on 79 of 80 heads.
   - A rebuild writes fresh node GUIDs that children point at. To restore wiring, graft it onto the existing objects
     instead of rebuilding a subset.
8. **Shipping:**
   - **No shipped asset carries a morph target.** Bake a morph-free copy per look.
   - In one library the morph deltas were 67.9 MB, against 10.7 MB of mesh. A joint low-rank basis over heads did
     not compress them (k = 20 still left 20 mm worst-case error).
   - After an FBX import, zero every shape key: Blender sets them to 1.0, which moved items by 11-45 mm.
   - Observed: a legacy FBX reimport replaces the task's import options with the asset's stored import data. To
     import morphs, set the flag on the stored data (verify on your version).

## Rigid head items (hats, glasses)

- **Fit:** a head-frame map with ONE uniform scale. Glasses are anchored at the face front on the eye line, hats at
  the crown. Then move the item along the slot direction until its closest point over the head set is the clearance
  away.
- **Bounds:** glasses 12 mm and +5 %; hats 20 mm up, 15 mm down and +10 %. Past the bounds, keep the head-frame
  placement and record that the rigid fit did not reach the clearance. Do not inflate or float the item.
- **Multi-part items** (frame, temples, brim): group the parts and give every part the same transform. Export each
  part from its own fresh scene.
- **Contact is by design:** temples and bridges rest on the head. In one measurement, a 3 mm clearance over the whole
  head set needed 21-30 mm of forward movement and 6-40 % more scale. Use per-head rigid offsets instead.
- **Gate** (refuse the export on FAIL): every edge within 1 % of the source after the item's one scale, and a
  similarity residual of 0.5 mm or less. Facial hair: an affine residual of 0.5 mm or less.
- **Caches:** if fitted results are cached, key the cache by a hash of its inputs. A stale crushed cache was
  re-imported and melted the glasses on every head.
- **Hats** are judged by how the band seats in the front, side and back views. Authored crown air is not a defect.

## Inside test, acceptance and sheets

- **Use ray parity:** 4-6 off-axis rays with a majority vote. The other methods failed on real heads:
  - raw face normals were wrong on 14-16 % of faces of some heads;
  - normals oriented toward a centre were wrong on 5-6 %, in the neck band.
- **Never fire a ray through an open slot.** Run a per-slot closure probe first, and drop the downward ray only where
  that head's cuff is actually open. Rays that disagree are never counted as inside. Their cause is an open shell
  or grazing on a closed one, and the closure probe tells which.
- **Report per item:**
  - INSIDE above the ear line: must be 0.
  - Signed CLEARANCE: min, p90 and max. Never p50 alone: one bob had a p50 of 6.44 mm while it floated 78 mm at the
    hem.
  - FOOTPRINT (covered cells), which catches shrinkage.
  - Below the ear line, tucked rims are authored anchoring. Report them, and fail them only when they show on the
    **worn stack** (head + cap + the hair worn over it).
- **Clamp iteration:** a clearance clamp must use a SIGNED distance and must iterate. An unsigned nearest distance
  read a vertex 3.5 mm inside as passing, and one pass left 11 of 15 buried vertices.
- **Six views:**
  1. Front against the reference image.
  2. Side.
  3. Back.
  4. Top.
  5. Low angle.
  6. Side by side with the reference.
- **Render settings:** flat shading, a key light placed per view relative to the camera, and a geometry close-up of
  the eye band. Keep one known-defect case as the frozen calibration for the sheet.
- **A head sha mismatch:** compare positions before refitting. In one sweep, 9 of 11 flagged heads were weights-only
  revisions.

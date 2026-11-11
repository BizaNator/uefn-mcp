# 3D inputs, raw acceptance, picks, cleanup, eyes, one-part fixes

Detail for `uefn-ai-generated-heads` stages 4-9. Measured numbers come from one studio's run with an
image-to-3D service and Blender. Thresholds are that studio's conventions **(verify)**.

## 1. Inputs for the image-to-3D tool (tool-only edits; the lock is never changed)

| Problem | Input edit | Measured result |
|---|---|---|
| Sculpted lips on every seed | Flatten the mouth plane: inpaint the landmark outer-lip ring plus a margin from nearby skin (no AI), fill the silhouette lip bump to the hull, and keep the nose, folds and chin | 10 seeds failed on the unflattened plate, and the first seed passed after flattening |
| Lash/lid flaps fused to eyeballs | Lash-free edit of the plate | Passed first try on a heavy-eyeliner head |
| Small or dark plate fails | Square the crop so the head fills about 88%, then gamma-lift the median luma | Usable raw |
| Holes or soft alpha | Binarize alpha against the lock matte and fill holes from the nearest opaque pixel. Send opaque | Gate used: fail if alpha p5 < 250 or holes > 1.5% of the silhouette **(verify)** |
| Head shell stops at the jaw | Prefer **no neck**: build the neck from a library part at the rim (see below) | Neck-column experiments, below |

Neck-column experiment (kept for the record, not a default): a flat-colour column produced a flat
board, and a cylinder-shaded column produced a separate cylinder part. Only a cylinder whose top faded
from the jaw's own colour gave a continuous throat. Scaling the face to 0.86 lost the eyes and mouth,
while 0.93 kept them. An edit-model "add a neck" pass changed the face and was rejected.

Other observed tool behaviour **(verify per tool/version)**: the service refused inputs over 6144 px or
13 MB. Raws came back in the tool's own unit box (about 0.257 m per unit on one head), facing +X, and
sometimes yawed. Derive scale from the eye pair or from the lock, and never apply metre thresholds to a
raw. A pitched or rolled raw needs a new seed. Any input edit can change identity: one freckle-removal
edit changed the nose, brow and jaw.

Generation settings used in that project: quad output, face limit 6000. Go to 8000 or 10000 only after a
raw fails the eye, mouth or shell gate, and never reseed for skin density. Cap total generations and
credits with a budget guard. Make the client refuse duplicate submissions and resume a known task id.

## 2. Raw acceptance checklist (before cleanup, fitting, neck or hair work)

Record PASS / FAIL / NOT CHECKED for each item, together with the raw hash and an evidence path.

- **Shell topology**: front, oblique and side wireframes plus solid renders. Separate exporter
  triangulation from generated topology. Reject triangle fans, irregular patches or loss of the planar
  style. A high quad percentage alone is not a verdict. The studio rejected a main shell with more than
  50 non-manifold edges.
- **Flat mouth plane**: mouth-profile render plus wireframe. Fail on sculpted rolls, pursed lips, teeth
  or a mouth interior. Flat *shading* is not flat geometry. Never pass a raw on the promise that cleanup
  will flatten it.
- **Separate eyes**: exactly two loose, eyeball-only components. The delete test: the shell's
  boundary-edge count is the same before and after you delete the eye components. A nested iris or
  cornea part inside a globe is fine. One or zero loose eyes is a FAIL. Change the input. Do not rescue
  it by mirroring or searching sockets.
- **Underside**: a usable rim for the library neck. A generated throat is not required.
- **Identity**: skull, sockets, nose, cheeks, jaw, chin and ears compared with the locked images.
- **Disposition**: write a manifest with task, seed and input hashes, topology stats, renders and the
  verdict. A raw with no manifest has not passed, and nothing downstream may read it. An explicit owner
  rejection overrides any earlier PASS: mark it REJECTED, keep it as history, and start a new attempt.

Analysis tools lie in small ways. A "largest component" measure picked an internal 3273-face barrel
instead of the outer shell. Confirm on the renders that you are judging the outer skin and the real
eyeballs.

## 3. Picking between candidate heads

1. Inventory every candidate per character: the current head, each cleanup revision, alternates, and any
   raw that has not been cleaned yet (clean it first, the same way).
2. Measure and render every candidate the same way. Cast eye rays through each eyeball (lid shell over
   the eye, skin inside, loose flaps), check inside-out lid faces, socket symmetry, holes, one-sided
   see-through from behind, mouth or teeth parts, stray pieces, size against the standard, and eye line.
   Renders: clay front, three-quarter, side, an eye close-up with a **dark iris** (a lid over the eye then
   shows), and a back-low view.
3. Make one tile per character showing all candidates beside the locked front and side images.
4. **Look** at every tile. Write one verdict per candidate with an eye grade, a note and a "looked:" line
   naming what you saw. A verdict without that line is not a verdict.
5. Pick. Prefer a clean head with separate eyes over an old head with broken sockets. Owner rulings beat
   detector grades. **Keep both head sets**, so a new pick never deletes the old head. Pin picks by hash,
   not path: a later step in that project overwrote a "picked" path in place.
6. Merge edits into the picks file with a backup and an edit log. Never rewrite other rows. Keep a
   status vocabulary, and make the checker know every status the writers use (unknown statuses failed
   the check).

## 4. Cleanup

- Remove parts by exact polygon IDs plus ordered source vertex IDs, or by whole loose objects. Exclude
  removed objects from the export explicitly, because a hidden flag alone did not stop the exporter from
  including them.
- Never cut sockets using a fit that already failed.
- Retain the jaw contour. One head lost 33 jaw faces to a cut, and 27 were restored from raw
  correspondence.
- Reduce with a guarded decimator under a deviation bound. That studio used a 1 mm Hausdorff limit (ears
  3 mm) and a face budget of 1000-2000 triangles, target about 1500 **(verify: studio budget)**.
- Triangulate explicitly before any barycentric or line bake. Bakes that skip n-gons leave gaps. Keep a
  `newTriangle -> inputPolygon -> sourcePolygon` map. Downstream selectors use post-triangulation IDs,
  never a stale quad allowlist.
- Do not do BMesh round-trips on meshes with shape keys. Triangulate and cut before you add keys.
- `use_smooth=False` does not guarantee flat exported normals, because imported custom corner normals
  survive that flag. Leave normals to the surface-style step.
- **Apply-once transforms**: register (rigid) and then scale (uniform) to the standard head size. Record
  `transform_applied` and the matrix in the receipt. Refuse to re-register, refuse to scale an
  unregistered head, and support only unparented, unmodified, unkeyed meshes. Later gates only measure
  this state.
- Optional cranium conform to a standard scalp: protect explicit face, ear and eye vertex lists, use a
  15-20 mm falloff, and gate on scalp residual (that studio: p90 <= 3 mm, max <= 6 mm) and protected
  motion <= 0.5 mm. A conflict between the two gates is a REVIEW case, not permission to relax either.

## 5. Eye swap and lids

1. Scale first. Never swap eyes on an unscaled head.
2. The targets are the **generated eyes' own centres and radii** in the scaled frame.
3. Delete the provisional eye polygons. Append the single library eye mesh at each centre (that studio:
   an icosphere with 162 vertices / 320 faces and one eye UV, authored at 22.5 mm radius). Scale it
   uniformly by `radius / authored_radius` about its own centre, and bind it to the head bone. Keep one
   eye library. A near-copy with an extra UV layer is not the library eye.
4. Decide sides by position (`Eye_L` at +X where the rig's `_l` bones are, or your rig's convention).
   Image-left in a landmark set is the character's **right** eye, and that project found code comments
   that asserted both directions. Gate on the centroid sign.
5. Eye shading is a material effect. Keep the eye mesh normals smooth. Flattening normals splits vertices
   and costs budget.
6. Add a lid only where see-through is shown. Weld it into the skull (one component). Rewind whole
   components only, because a per-face flip tore edges. Seal it: every lid inner-rim vertex should sit
   0-0.5 mm inside the **faceted** globe, measured with a BVH against the triangles (facet sagitta was
   about 0.35 mm, so the ideal sphere is wrong). Never shrink the globe to fit. Move the globe first,
   then fit the rim. Re-seal after any rotation. Re-project the face afterwards.
7. Fan caps and bridge strips folded and were withdrawn. A bridge needs its outer rim coincident with
   the aperture edge and welded.

**Ray gates.** Cast rays at azimuth -60..+60 and elevation -20..+20 in 5 degree steps. The result must
have 0 back-face first hits and 0 rays into the socket. In that project a frontal screen (225 rays per
eye) reported 0/450, while an all-region gate (225 views times every lid-triangle centroid, 57,600 rays)
found 607. The dense gate is the acceptance bar. Bound every ray, because an open neck lets rays escape.
Before you change geometry, read the gate's witnesses: concentrated hits (77 of 83 on one triangle) mean
a one-facet fix, and diffuse hits mean a fit problem. A back-face count does not say whether a ray went
through a hole or into a fold. Trace each crossing and name the triangles first. Capping the nearest open
loops on one head raised the hits from 8 to 19.

Render judgement trap: cavity shading at zoom invents raised collars. Judge rim flushness by
measurement, and render with cavity off. Shape-keyed library parts silently ignore `co` writes: move every
key block, and verify on the evaluated mesh. Re-measure after every "cannot have changed" edit.

**Rig check on every export.** Export the armature and the mesh explicitly, with both selected. Re-import
and record armature presence, bone count, vertex group names, parent, modifier count, and per-vertex
weights unchanged. In that project a mesh-only export passed every geometry gate.

## 6. Fixing one head part

- Decide the fix from the symptom: lid rings on a head that must otherwise stay identical, torn lid rims
  from cleanup, a skull cut by the neck plane, or a missing side view (stop and relock; never hand-build
  a one-view workaround).
- Make cleanup changes opt-in per head. Every other head must stay byte-identical.
- Deleting inside-out lid faces is triage that hides the symptom. The real fix is winding plus seal. On
  one head, flipping the faces put light flecks over the eyes, because the ring was a fold, not a winding
  error.
- Keep a part contract and read it back from the FBX: exact armature name and bone count, exact material
  slot names, exact mesh object name, no `.001` suffixes.
- Compare against the live head: removed faces equal the receipt's count, and the body, eyes, bone groups
  and dimensions are identical. If anything else differs, stop.
- Deliver into a new revision folder. Swap only with a checked script that verifies hashes all-or-nothing
  and moves the old files to a `superseded_*` folder. Tell the integrator, who must re-import.

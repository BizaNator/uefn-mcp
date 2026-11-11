---
name: uefn-ai-generated-heads
description: Turn AI-generated character heads into clean, game-ready UEFN heads. It covers the whole path from image-generation views to an image-to-3D mesh and then a head you can ship. Steps are generating only the missing or rejected views, having the agent LOOK at every generated image against explicit gates (file counts, landmark counts and detector scores are not proof), locking a matched front + three-quarter image pair, retaining exact source inputs, preparing inputs for the image-to-3D tool, accepting or rejecting the raw mesh, choosing between candidate heads, bounded mesh cleanup that keeps the jaw and facial identity, swapping generated eyes for clean library eyes after the head is scaled, fixing one head part without rebuilding everything, remaking the head of an existing character, and 2D face/UI overlays of hair, glasses and hats built from part layers. Use it before you spend generation credits on a head, before you accept a generated head mesh, and whenever one head is flagged. It is for fictional or stylized characters only. Import, rigging, modular assembly and styling come after it (see Scope).
---

# AI-generated character heads for UEFN

The method in short: generate only what is missing, **look** at every output yourself, pin every
input by hash, change one stage at a time, and treat each later stage as unable to repair an earlier
one. Every rule here comes from one studio's head pipeline. Measured numbers are that project's
results. Thresholds marked **(verify)** are that studio's conventions or tool-version behaviour,
not engine facts.

This skill is for **fictional, stylized characters**. Do not use it to copy a real person's
likeness.

## Scope

| Topic | Lives in |
|---|---|
| Views, image gates, frame lock, prompting edit models | this skill + `references/image-views-and-gates.md` |
| Image-to-3D inputs, raw acceptance, cleanup, eye swap, one-part fixes, picks | this skill + `references/mesh-intake-cleanup-eyes.md` |
| 2D face/UI overlays, remaking an existing character's head, encoded-UV import trap | `references/faceui-overlays-and-remake.md` |
| FBX/skeletal import into UEFN, import settings, readback | `get_skill('uefn-character-import')` |
| Blender export conventions (units, axes, naming, FBX) | `get_skill('blender-to-uefn')` |
| Heads as swappable parts on a shared body/rig | `get_skill('uefn-modular-characters')` |
| Faceted/low-poly look, toon/facet materials, line work | `get_skill('uefn-stylized-characters')` |
| Animation and retargeting | `get_skill('uefn-character-animation')` |
| Asset prefixes and folders (`SK_`, `T_`, `MI_`...) | `get_skill('uefn-asset-org')` |
| Master material / MI stack | `get_skill('uefn-materials')` |
| Widget/HUD UI and talk portraits in Verse | `get_skill('uefn-ui')` |
| Screenshots as evidence; what a frame can and cannot prove | `get_skill('uefn-playtesting')` |
| Import/inspect loops and live editor tool discovery | `get_skill('uefn-production-loops')` |

## Pipeline

```
0  intake        pick and pin the sources (image + any existing mesh); record why
1  views         FRONT + THREE-QUARTER SIDE per character; generate only a view that truly does not exist
2  image chain   crop to head -> landmark map 1 (with hat/hair/beard) -> extract part layers
                 -> remove hat/hair/facial hair/accessories (keep brows, lips, eyes) -> landmark map 2 (bald) = THE KEY
                 -> face plates/albedo from map 2; nothing re-crops or resizes after map 2
3  LOOK + lock   agent views every image against the gates for its step; signed views become a write-once lock
4  3D inputs     plate from the lock -> flatten mouth form, remove heavy lashes, binarize alpha (tool-only edits, lock untouched)
5  raw mesh      image-to-3D (e.g. Tripo); raw acceptance checklist (shell, mouth, eyes, underside, identity)
6  pick          render every candidate the same way, eyes first; LOOK; one pick per character
7  cleanup       remove generated eyes/teeth/debris by exact component/face IDs; reduce to budget with a bounded deviation
8  scale + eyes   register and scale to a standard head ONCE -> swap library eyes at the generated eyes' centres/sizes
9  project + export   face projection keyed to the swapped eyes; re-project after any eye-area change; rig check; export
-> import / modular / style skills (Scope table)
```

Each stage gets one run on its exact pinned input and then one focused review. If a stage fails,
repair only that stage and repeat it. Do not restart generation. Do not redo work that already
passed. Do not run a corpus-wide audit because one character failed.

## Key facts and rules

**Views and images**
- Lock a **front and a three-quarter side** for every character before any 3D work. The side is about a
  40 degree turn, not a 90 degree profile (angle **(verify)** for your style). A one-view lock cannot be
  cleaned or projected later, so stop at intake.
- Generate a view only if it truly does not exist. Use a few seeds of an image-edit model on an
  existing source. Accept a candidate only if a face landmarker finds a full face. MediaPipe Face Mesh
  with iris refinement returns 478 points: 0 means no face, and anything in between is a partial
  detection. Then **pick by eye** from a contact sheet.
- Retain a README beside every non-owner source: seed, prompt, input hash, who picked it, and why.
- A filename or output tag ("side") does not rotate or re-pose anything. Open one actual output.
- The **bald landmark map is the alignment key** for every projection and 2D atlas. In one project,
  products re-cropped after the key matched its frame for 0 of 14 characters (IoU 0.677-0.967). Prove
  the frame with image registration (for example ECC). Landmark detection on an edited face misreads
  zoom.

**Looking is the gate.** File checks, landmark counts, colour metrics and a local vision model all
passed visibly ruined heads in that project. A local VLM scored 62% (15/24) on a labelled set and
reported 0.95 confidence on every answer, wrong ones included. Use numbers only to sort the review
order. The six gates and which step each applies to are in `references/image-views-and-gates.md`.

**3D inputs and raw meshes**
- Before you spend any seed, make the input fit the tool: flatten the **mouth form**, not only the lip
  colour (in one project 10 seeds on an unflattened plate all produced sculpted lips, and the first try
  on a flattened plate passed), make a lash-free edit when lashes or eyeliner are heavy, and send the
  plate opaque with binarized alpha.
- A three-quarter plate gave better raws than a front plate in that project. Use the front first only
  when its mouth is already flat.
- **Raw acceptance** happens before anything consumes the raw. Check the shell topology (wireframes, not
  a quad percentage), a flat mouth plane, exactly two loose, eyeball-only components, a usable underside
  rim for the neck, and identity against the locked images. Record PASS / FAIL / NOT CHECKED for each.
  An item left NOT CHECKED blocks the next stage.
- A generation-tool face limit is not your final budget. The final budget is set at cleanup.

**Cleanup, scale, eyes**
- Keep the raw immutable. Remove parts by exact polygon IDs and ordered vertex IDs, or by whole loose
  components. Never use a broad box, an "everything near the eye" selection or a low-Z skull cut. Keep
  the lateral jaw contour, and open only a small central rim for the neck.
- No global symmetrize, remesh, smoothing or face flattening unless someone asked for it. On a yawed
  source, world-X symmetry destroys identity.
- Register and scale the head to a standard head size **exactly once**, and record that in the receipt.
  Later stages only check that state. They never apply it again.
- Eyes: after scaling, swap in **one shared library eye mesh** at each generated eye's centre, scaled
  uniformly to that eye's size. Never search the mesh for sockets. The swapped eyes are then the
  reference for face projection. A landmark-vs-eye delta over a few mm is a recorded finding, never a
  reason to move an eye. Assert the side convention by position (for example `Eye_L` centroid x > 0).
- Add or weld a lid **only** where a ray gate shows see-through. Any lid must merge into the head
  surface, and the face is re-projected over it. Free-floating or unprojected eye geometry was rejected.
- "Flat shaded" or "faceted" usually means a **material** facet effect. Splitting mesh normals raises the
  vertex count. Confirm which one is meant before you change normals.

**One-part fixes and picks.** Fix one flagged head in place, scoped to its defect, and verify that
everything else is byte-identical. Swap files only by a checked script that moves the old files to a
superseded folder. Picks: render every candidate the same way and **look** at each one (eyes first).
Write one verdict per candidate with a "looked:" line, and keep the old heads. Owner rulings override
detector grades.

## Verification: what counts as proof

| Claim | Proof | Not proof |
|---|---|---|
| Image is usable | Agent viewed it on a contact sheet against the gates for that step; verdict recorded per image and per product, bound to file hashes | "GOOD 5/5", landmark count, VLM score, colour metric |
| Frame is aligned | Registration of the product onto the key image (scale and offset within tolerance) plus an overlay render | Landmark JSON exists; landmark detection on an edited face |
| Raw mesh accepted | Checklist PASS with raw hash, wireframes, mouth profile, eye-delete test (shell boundary-edge count unchanged after deleting eyes) | Generation succeeded; quad flag; eye-check numbers alone |
| Eyes correct | Dense all-region ray gate 0 back-face first hits; see-through 0; globe poke 0; side asserted; rig check | Frontal-only ray screen; an overlap helper using mixed spaces |
| Export intact | Re-imported FBX: armature present, bone count, vertex groups, weights unchanged, material slots and UV/colour layers by name | Export call returned OK |
| Head done | Owner/lead LOOK of the in-engine head after import (in your test project before delivery) | A proof sheet made before the eye/projection stages |

Verifiers must fail on empty sets: a gate that passes over an empty lid list or zero eyes did not run.

## Pitfalls (symptom -> cause -> fix)

| Symptom | Cause | Fix |
|---|---|---|
| Downstream stage refuses the head, or the projection uses an unlocked image | One-view lock, or a consumer globbing outputs that the lock does not list | Lock front + side. Consumers read only the files the lock lists, pinned by hash |
| Every seed gives sculpted lips | Input removed lip colour but not lip form | Flatten the mouth plane in a tool-only input, then reseed |
| Lash or lid flaps fused onto the eyeballs | Heavy lashes or eyeliner in the input | Lash-free input edit first, then raise the face limit |
| Generated board, or a separate cylinder under the jaw | Flat or cylinder-shaded neck column added to the input | Keep inputs neckless. Build the neck from a library part at the rim |
| Edit model draws a hat or glasses that were never there | Prompt named objects that may not exist | Name only the parts present. Use one blanket keep clause |
| "Remove head covering" erased hair and skull | Edit model takes words literally | Name hair as hair. Say what the revealed region becomes |
| Outputs land in another character's folder | Shared or empty save-context id in the node graph | A unique, wired context id per job. Assert on files under the right character |
| Run "succeeded" in under a second with no files | Fully cached graph prompt | Assert on new files, not on status |
| Wide head or torn socket found late | An earlier stage (often a double register/scale) | Find the stage that made it before you reseed |
| Lid rings visible in clay renders but not in engine | Back faces with one-sided materials are culled | Say so. Fix the winding per whole component. Do not claim a visible change |
| Per-face flip "fixes" the ray gate but tears edges | It was a fold in a correctly wound skull | Trace each failing ray and name the triangles. Repair the geometry or regenerate |
| Head exported with no skeleton | Deselect before export; mesh-only selection | Export armature + mesh explicitly. Re-import and record a rig check |
| Bary/edge-mask lines inverted in UEFN | The FBX importer V-flips every UV channel, and encoded data in `.y` inverts | `OneMinus` on `.y` in the material (see faceui reference) |
| Lip/brow/eye overlay drifts after a re-lock | Overlay keyed to an old lock revision | Rebuild the overlays for the new revision. Pair each overlay with the exact atlas it was registered to |

# Views, the image chain, the six gates, and how to look

Detail for `uefn-ai-generated-heads` stages 0-3. The example tool is a node-graph image workflow such
as ComfyUI, with an instruction-following image-edit model and a face landmarker such as MediaPipe
Face Mesh. Node names, thresholds and folder names are one studio's choices **(verify)**.

## 1. Sources and views

- Each character needs a **FRONT** and a **THREE-QUARTER SIDE** head source before the chain runs. If
  owner or art-team art exists, register it first. An owner-supplied three-quarter head is the side
  source.
- To make a view that does not exist, run an image-edit pass on an existing source with a few seeds
  (that project used 4). Front faces the camera. Side turns about 40 degrees **(verify)**.
- Accept a candidate only when the landmarker finds a full face (478 points for Face Mesh with iris
  refinement). Then look at a sheet of all the seeds and pick by eye.
- Landmarks on an **owner source** are advisory. On one cast they returned 0 on 9 of 155 registered
  source views, and all 9 characters still locked correctly. Apply the hard gates at the lock.
- Keep a source registry with one row per character: `[id, front_file|null, side_file|null]`. A null
  view must stop the run loudly. In that project a runner skipped it silently and produced a one-view
  lock. Back the registry up before you edit it, edit only your own row, and never edit it while a
  batch runs.
- Next to every generated, mirrored or extracted source, write `<stem>.README.md` with the seed,
  prompt, input hash, picker and approving message. A lock builder that reads only that exact name
  leaves provenance empty when the name differs.

## 2. The chain and why order matters

```
SOURCE (front = bust, side = three-quarter)
 1 crop to HEAD; hat, accessories and facial hair STAY
 2 landmarks -> MAP 1 (head with its hat/beard)
 3 part extraction against MAP 1 (hair, hat, beard, glasses, jewellery layers)
 4 remove hat, hair, facial hair and accessories; KEEP eyebrows, lips and eyes
 5 landmarks -> MAP 2 (bald head) = alignment key
 6 face products from MAP 2: plate for 3D (lips + brows removed, EYES KEPT), then eyeless albedo/line maps
 7 atlas / lock
```

- MAP 1 vs MAP 2 is what puts an extracted beard or hat back onto the blank face later (2D overlays).
- **Nothing may re-crop or resize after step 5.** In one project, products of a graph that re-cropped
  twice after detection never shared a frame with the key.
- The image-to-3D tool needs the eyes in the plate to place the face. The 2D products are eyeless by
  design, because eyes, brows and lips are drawn later by the face material.
- Glasses, hats and jewellery in the albedo come from the **source**. In that project, adding them to the
  removal mask did not remove them. Supply a clean source instead.
- When you compare two renders, first check which source image each one loaded (the sidecar JSON).
  Renders from different sources prove nothing about a graph change.
- Fix a character with a **per-view setting** (seed, mask dilation, edge shrink, prompt text), never with
  a graph change. Record the accepted recipe next to the output so the image can be rebuilt.

## 3. The six gates (apply by step)

| Step | Product | Gates | Must still be PRESENT |
|---|---|---|---|
| 0 | cleaned input | none (it is an input) | everything |
| 1-2 | head crop, map 1 | integrity, head-only | hat, hair, beard, brows, lips, eyes |
| 4-5 | bald head (map 2 image) | beard, hat, glasses, integrity, head-only, features | brows, lips, eyes |
| 6 | 3D plate | lips, stamp, integrity | eyes |
| 6 | albedo / line maps | lips, stamp, integrity | none |

1. **Beard**: any facial hair, including faint stubble or a coloured remnant of a partly removed beard.
2. **Hat**: any headwear, or a hard horizontal seam or colour step across the skull where one was removed.
3. **Glasses**: frames, lenses, temple arms, or the shadow where they sat.
4. **Lips** (style rule example): no modelled lips. Pass a flat, faceted or angular mouth footprint in the
   skin tone. Fail separate upper and lower lip volumes, a vermilion roll or stacked ridges. This gate is
   seed-dependent, so reseed.
5. **Stamp**: a debug rectangle or outline stroke from the graph. A silhouette outline bakes into the
   mesh as a rim.
6. **Integrity**: full jaw and skull, one face, no doubled geometry, and no bite out of the chin from
   background removal.

What failure means: gates 1-3 are **source contamination**. No reseed fixes them, so pick a different
source. Gate 4: reseed. Gate 5: fix the node. Gate 6: regenerate. Applying all six gates to every step is
an error. Failing a step-4 head for having lips is backwards, because lips must be present there.

## 4. How to look

- Build contact sheets that enumerate **character folders**, not products. Then a missing character shows
  as a marked empty cell instead of silently disappearing.
- Use whole heads for gates 1-3 and 6, and tight mouth crops for gate 4. About 16 characters per sheet at
  250 px stayed readable. Smaller than that, lip volume can no longer be judged.
- A greyscale albedo shows a beard or frame as form, which a skin-tone colour can hide. Judge the colour
  gates on a flat-colour or plate render.
- Record a verdict per image, per view and per product (PASS, or the names of the failed gates) in a
  dated file, not in chat. Bind the verdict to the hashes of the files you judged. A regenerated file
  needs a new look.
- A pass on one product is not a pass on another product of the same character. Say which product you
  signed.
- Do not hold the corpus for cosmetic perfection. A draft with recorded defects can ship. A silently
  misaligned one cannot.

## 5. What did not work (measured in one project)

- **File checks**: "5/5 products exist, non-blank, with landmark counts" passed a plate that had no head
  in it.
- **Local VLM as judge**: 62% (15/24) on a labelled set, strongly biased toward reporting lips, and 0.95
  confidence on every answer. A confidence threshold filters nothing. The same model class had 56%
  false positives on hats.
- **Colour metrics**: a lip-vs-skin chroma score ranks the extremes correctly but over-flags heads that
  are visibly flat. It measures colour, while the gate is about form. Use it only to set review order.
- **Detectors across products**: a black-stroke detector that found debug outlines on the flat plate
  flagged lashes and pupils on the eyes-present plate. Re-validate a detector on each product before you
  quote its number.
- **Landmark count as alignment**: the saved landmark companion images showed the raw portrait with hair
  and hats, so the key looked valid and was wrong.

## 6. Retention

- Keep the landmarker's own input image as primary source. It is the only record of what the key was
  computed from. Products cannot reproduce it: landmarks detected on 0 of 10 characters' eyeless
  products. Re-running the landmarker on the identical image reproduced the stored points only to about
  0.004 normalised, so even an exact rerun is not byte-stable.
- Move failed and superseded runs out of the character tree right away. A consumer that globs for "the
  landmarks" or "the plate" picks the wrong file silently. Make the export node refuse to write an empty
  landmark set (that project used a minimum of 400 points) and wire its ok flag into a gate.
- A lock is write-once. A changed source becomes a new revision folder. A head's UVs keep the lock
  revision they were projected from.

## 7. Prompting an instruction-following image-edit model

From the model card guidance and that project's runs **(verify for your model)**:
- Lead with the operation, and write an instruction, not a description of the result.
- Edit exactly what you name. Hold everything else with **one blanket keep clause** by type ("keep the
  face, eyes, eyebrows, lips, ears, pose, head size and position, and the render style"). Describing a
  kept feature in detail makes it drift.
- Use affirmative wording in one paragraph, with no shouting.
- Say what a revealed region becomes ("a smooth bald scalp that continues the forehead's facets").
- Never mention objects that may not be there. The model drew a cap and glasses that the source did
  not have.
- For RGBA, state that the image has an alpha channel and a transparent background. Cut with the alpha
  afterwards, because RGB under transparent pixels is filled with junk.
- Keep the reference size (no resize) so the edit does not shift the frame.

## 8. Runner traps

- One state file per runner, and never two runners on the same view. A runner that detects "new files in
  the folder" picks up a concurrent run's files.
- A signed view is decided. A default rerun wrote a newer indexed set with lips, and every consumer picked
  the highest index. Skip signed views unless you are given an explicit redo.
- Wait on the queue, not on a clock. A timeout that gives up while prompts are still queued leaves
  orphaned outputs that no state recorded.
- Assert on files, not on status. A cached prompt returns success and writes nothing.
- Graph-API node ids differ from UI ids. Subgraph nodes are `outer:inner`.
- Free GPU memory only when the queue is empty, and kill only by exact PID, never by pattern.

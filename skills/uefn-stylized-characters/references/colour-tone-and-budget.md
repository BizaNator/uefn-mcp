# Colour, skin tone and texture budget: detail

Part of `uefn-stylized-characters`. Asset names are examples.

## A. Palette-coloured props and items

- Build the item as a small faceted mesh; every face gets one palette index (`pal_NN`). The builder writes a palette UV
  per face pointing at the texel centre of index NN in an Nx1 strip (optionally a byte vertex colour too).
- Strip: Nx1 (example 64x1), sRGB, nearest filter, no mips, an exact-colour format (uncompressed RGBA8 or the
  editor-icon compression). Index 0 transparent, 1 outline is a useful convention. Extend a palette by appending ramps;
  never reorder indices that meshes already use.
- Recolour = swap the strip on an `MI_` (same draw call). Palette UV beats baked vertex colour only because the strip can
  be swapped.
- Optional emissive: a static switch (off by default) with a glow mask times a brand colour.
- Icons and inspect pages: orthographic bakes of the same mesh, one sample per pixel, no anti-aliasing, power-of-two tiles
  (64 / 128), with 2 px transparent padding. Text panels stay blank; UI draws the words.

Hard-won modelling rules:
- Overlapping parts must not share a front plane; give each its own depth or the bake z-fights.
- Outline polygons for extrusion must be simple and ordered, or they triangulate into stepped edges.
- Contrast by palette ramp, not by relief depth: a pink part on a pink box vanishes.
- Read it at the smallest size (64 px): shorten long thin items, enlarge the hero shape, add a silhouette feature.
- AI images are concept direction only; never ship reduced AI pixels as the icon.

## B. Vertex-colour zones on characters

- One corner colour attribute; one role per face: R Primary, G Secondary, B Accent, black (unmasked) = Base. Four colour
  controls per piece, `Base = 1 - saturate(R + G + B)`.
- Each role visible: at least ~5 % of the rendered pixels from the front (plus some weight for back views), counting
  occlusion by the body and other worn pieces.
- One zone layout per garment master, identical on every body-type variant.
- Pieces that differ only in zone layout can merge into one master when the common refinement has 4 regions or fewer.
- Logos and damage (tears) need their own UV channel; a re-export that copies UV0 into it loses both.
- Prop convert and CPD stamping: `get_skill('uefn-vcol-items')`.

## C. SDF marks and logos

- Source: an explicit binary mask (example 256² or 512², single channel, white inside, 24 / 48 px empty border).
- Build the SDF with a script, re-run it in verify mode, and bump a revision instead of overwriting a selected file.
- Check the contour, legibility at the target on-screen size, and the look at far mips.
- One cloth `MI_` sharing one SDF atlas across several graphics means a mark change hits all of them; use a 1x1 mark for a
  single-art look, a compact per-look page for mixed art.
- Dynamic sign text needs per-glyph layout (glyph and advance manifest, per-glyph UV rectangles), not one texture lookup.

## D. Skin tone across head, neck and body

Setup that worked:
- One shared skin-tone atlas (rows of tone ramps), sRGB on, sampled as Color, no mips, bound on the wrapper `MM_`s; no
  per-character atlas override. Characters pick `SkinToneRow`, `MidtoneAtU`, `SkinUndertone` (example names) by scalar.
- Tone values derived by a script from the reference art (sample, mask, record the source and its hash).

Three causes of mismatch found in the example (all fixed with `MI_` values and tool code, no master change):
1. Offline fit compared linear BaseColor with raw sRGB texels. Decode sRGB first. After the fix the error dropped from
   e.g. dE 11.9 → 4.2.
2. The body master's grey is a fake world-up light: `g = mid + 0.5 * N.z * range`. With range 1.0 and a detail brighten of
   2.0 up-facing skin went near white. Example fix on the body wrapper: range 0.1, detail brighten 1.0, detail darken 1.0,
   specular 0.5.
3. The face master's grey comes from the painted atlas (front median 0.37-0.47), which sits below the midtone, so detail
   darkens, then the toon shadow darkens again. Example fix per face: `AtlasGrayGamma = ln(target) / ln(atlasMedian)`,
   brightness 1.0, shadow darken ≤ 0.25, deep shadow darken ≤ 0.15; one measured calibration step per character
   (start target 0.56).

Measuring:
- Render body and head at the same origin with the real materials in three passes: lit, base colour (albedo), and a mask
  pass (neck tinted one colour, body another).
- Take the Rec.709 luminance median of the 5-95 % band per region; gate face/neck (or face/chest when the neck is under
  ~800 px) on albedo at 0.85-1.15. Report lit too.
- Isolate with debug views (front grey, side grey, blend, grey used, palette x detail, detail only) before changing
  anything. A face rendered with the body material brightening 4-20x proves the cause is material, not mesh.

## E. Face texture budget

The budget changes settings only (compression, MaxTextureSize, sRGB, CompressionNoAlpha, mips, never-stream). It never
touches the source image and never edits a material.

Trap that started it: face textures stored as `TC_VectorDisplacementmap` are uncompressed B8G8R8A8, about 22.4 MB per
2048 map with mips.

Example per-role recipe (common: sRGB, mips, LOD group, filter and address kept as authored):

| role | compression | max size | note |
|---|---|---|---|
| face albedo atlas | TC_Default (DXT1) + CompressionNoAlpha | 1024 | BC7 kept channels cleaner at 2x memory; small tint shift only |
| toon shadow map | TC_Default, sRGB off, NoAlpha if the source has alpha | 256-512 | 3D head unchanged at 256; portrait 47 dB |
| line-art SDF | keep G8; uncompressed legacy copy → BC7 linear; BC4 only with proof | 512 | |
| semantic masks | keep; uncompressed legacy copy → BC7 linear | 512 | only when referenced |
| shared flipbooks (mouth, brows, gaze) | BC7 only if uncompressed | keep | cells must be multiples of 4 px |
| palette lookups, UI overlays, eyes | untouched | - | exact lookups |

Guards:
- **Sampler class.** Change a texture's sampler class only when every consuming material declares the target sampler.
  Observed in the engine build used: an `MI_` override is validated by texture type only, and a LinearColor sampler
  returns a grayscale or mask texel raw, so a wrong class does not error, it just samples differently. Unknown or mixed
  consumers: refuse the class change and apply only the size cap.
- **BC4 for single-channel line art**: allowed only when the texture is truly one 8-bit channel (native readback, not the
  file name), sRGB off, every consumer reads only R, and the consumer list is complete. BC4 decodes into R. Proven by GPU
  A/B (line-pixel IoU 0.978-0.983).
- **Block alignment.** Atlas cells and data rows must be multiples of 4 px; a 1024x128 gaze atlas of 14 rows (9.14 px
  each) reached 13/255 error under BC and was held uncompressed, while a 1024x112 (8 px rows) version passed at 2/255.
- **Only shipped textures.** A texture in no shipped character closure gives no memory gain and no render proof: hold it.

Process:
1. Inventory every face-chain texture with its consuming samplers.
2. Plan per role; capture A (textures, heads, 2D portraits, measured closure MB).
3. Apply; capture B with the identical pass.
4. Sheets A | B | |A-B| x8, per-texture PSNR and max / p99.9 diff, cell-border diff, gaze data gate (each row within
   3/255, no blink flip).
5. Fresh-process readback gate: every target property reads back, and nothing is left dirty.

Measured results (80 characters, 472 shipped roots): 609 textures changed; union of shipped closures 3,995 → 612 MB;
mean per character blueprint 49.2 → 26.7 MB, alternate-state variant 99.8 → 33.8 MB, portrait `MI_` 42.6 → 20.3 MB. A/B PSNR
34.8-51 dB (median 43.7), differences on line and UV-island edges only.

Importer rule: every importer that writes a face texture ends with the budget step, because re-imports reset compression
and size to importer defaults. Verify the save landed: the call returned true, the file changed on disk, the package left
the dirty list. A read-only file fails the save while the in-memory readback still shows the new values.

Capture traps:
- Flipping never-stream in memory rebuilds the texture; wait until resident sizes are stable before capturing.
- A memory-size query can read 0 for a texture whose resource was built while its derived data was in flight; re-create
  the resource and measure again.
- Measure island memory with the UEFN memory calculation after the change (`get_skill('uefn-performance-audit')`);
  estimates of PC formats can differ from the cook platform.

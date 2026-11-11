# 2D face/UI overlays, remaking a head, and the encoded-UV import trap

Detail for `uefn-ai-generated-heads`. Material and parameter names are examples (`M_<Project>_FaceUI_vN`,
`T_<Name>_FaceUI_Overlay`). One studio built this in a UE project before moving it to UEFN.
Behaviour marked **(verify)** needs checking in your UEFN version.

## 1. 2D overlays from part layers

Goal: a 2D face (talk portrait, character panel) that shows the character's hair, hats, glasses,
jewellery and facial hair, built from the part layers extracted at the image-chain step.

**Compose offline, draw once at runtime.** Resolve the draw order offline into **one RGBA overlay per
character**. Then the runtime needs one sampler, two parameters and one "over" operation. N runtime
layers would cost N samplers and 2N parameters in every consumer.

Offline composition (front view):
1. Take the part layers from the lock's engine-frame stack, and check each file's hash against the lock.
   Drop alpha dust below about 3/255.
2. FRONT: over-composite in ascending depth order (for example hair, hat, headband, headphones, glasses,
   earrings, piercings, beard, moustache).
3. Cut hair and facial hair where the face material draws features. Use the landmark hulls: eye rings
   +3 px, brows +3 px, outer lips +2 px. **Never cut with the feature patches**: the eyes patch contained
   glasses frames and the mouth patch a moustache, and the first pass deleted both. Never cut glasses,
   headwear or jewellery.
4. BACK: the parts' `*_back` twins, shown only outside the face coverage of the target atlas.
5. OVERLAY = FRONT over BACK.
6. Use only part layers in the **plate/key frame**. Layers in the pre-removal (map 1) frame were offset by
   up to 89 px on one character.

**Frame.** Overlay UV = the face material's TexCoord0 = the target face atlas front UV. Prove the frame
per character by registering the albedo against the engine head plate (ECC affine). In that project
65/65 characters were identity: scale within 1% and centre shift under 4 px. To pair an overlay with a
different (older) atlas, fit an affine warp: silhouette moments, then ECC on blurred silhouettes, then
ECC on gradients. Keep each step only if correlation improves, with shear and anisotropy capped at
about 5-6%. On 20 known synthetic warps that solver averaged 0.23 px error. Look at every result anyway,
because the real error is shape. **Never pair an overlay with an atlas other than the one it was
registered to.** Record the target atlas hash in the overlay manifest.

**Material addition** (append at the very end of the face UI material):
```
ov        = TextureSampleParameter2D(OverlayTexture, UV = TexCoord0)   // Color sampler, Clamp
frontOnly = 1 - saturate(ViewSelect)                                     // front-view art; hidden in side views
a         = ov.A * OverlayOpacity * frontOnly
E         = E_prev * (1 - a) + ov.RGB * a                                // premultiplied "over"
C         = C_prev + a * (1 - C_prev)
E -> Emissive ; C -> Opacity / OpacityMask
```
- Defaults (opacity 0, a 4x4 fully transparent sRGB default texture) keep the output bit-identical to the
  previous version, so existing users do not change.
- Use a project default texture, not an `/Engine/...` one. That studio saw engine-path dependencies break
  deliveries, and a linear engine texture fails on a Color sampler **(verify)**.
- The material stays Masked (clip about 0.2), Unlit, with UI Emissive = colour x opacity (premultiplied).
  Hard-edged low-poly art loses about 1 px of anti-aliasing to the clip.
- No-contract-change alternative: a second UMG Image above the face image with the overlay as its brush,
  hidden in side views. That costs one widget per consumer. See `get_skill('uefn-ui')`.

**Texture contract.** 1024x1024 RGBA PNG, **straight alpha with colour bled under alpha 0** (it filters
cleanly in the shader and in a UMG brush). Import with sRGB on, BC7 (DXT5 acceptable), the UI texture
group, no mipmaps, and clamp X/Y. Max size 512 was enough for a 280 px portrait.

**Verify UI materials in a running session with a screenshot.** Thumbnails, widget preview renderers and
headless compiles did not show UI-domain materials correctly in that project **(verify)**. Grep the log
for `Failed to compile Material Instance`.

**Freshness.** Key overlays on lock revision + lock hash. A re-lock makes them stale, so rebuild, look
again, and re-run a read-only freshness check. That check returned exit 0 when all were fresh, 2 when the
files matched but a lock had moved, and 1 when a file was missing or changed.

## 2. Remaking the head of an existing character

Use this when a character already exists and needs a new head (a rejected head, a new look, a new lock),
and the body and clothing must not change.

- Get the owner's go first. Never regenerate an accepted head, image family or lock on your own. If only
  one defect was flagged, fix that stage instead (main skill, "One-part fixes").
- Route:
  1. **Lock**: reuse the current front + side lock if the look stays. Otherwise regenerate only the
     changed view and relock as a new revision.
  2. **Geometry**: image-to-3D, then pick, cleanup and scale, eye swap, projection, neck (keep an
     approved neck unless the head is re-cut), then lines and surface.
  3. **Face textures and MI**: replace them **in place** in the character's folder. Never add a second
     set.
  4. **Hair**: every head change re-fits the character's hair and scalp cap. Garments do not change.
  5. **Import**: same asset paths and names (`SK_<Name>_Head` example), so the parts that reference them
     do not need rebuilding (`get_skill('uefn-character-import')`, `get_skill('uefn-modular-characters')`).
  6. **2D face**: rebuild the overlays and re-template the face UI MI for the new lock revision.
- The owner looks at the new head in your test project before it reaches the shipping island.

## 3. Unreal's FBX import V-flips every UV channel

Unreal's FBX importer converts UVs from Blender's convention (V=0 at the bottom) to the DirectX
convention (V=0 at the top) by writing `V = 1 - V` on **every** UV channel.
- Texture UVs: the flip cancels out, so you see no difference.
- **Encoded data in a UV channel** (barycentric or edge masks for faceted line work, packed flags,
  per-corner attributes): every `.y` value means the opposite. `.x` is safe.
- Symptoms: a debug material that shows the raw channel is mostly black where the bake was mostly 1.0,
  inverted on/off regions, and errors only on nodes that use `.y`.
- Proof used: decode the FBX UV array (in one bake, 94% of loops had `y = 1.0`), and render debug MIs of
  `UV.y` and `1 - UV.y`. The inverted MI matched the data.
- Fix on the engine side: one `OneMinus` on the `.y` of each encoded channel in the material function.
  Leave the bake alone. Lightmap UVs that UE generates itself are not affected.
- If a channel carries a gate flag rather than line data, decode by region. Testing a whole pair against
  `(1,1)` produced false line findings.

Related style note: a faceted look on heads is usually intended, and it comes from the material (a
derived facet normal), not from split normals. Thin bright streaks along edges are a defect to remove
without smoothing away the faceting. See `get_skill('uefn-stylized-characters')`.

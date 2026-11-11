# Faces and MPC lanes: detail

Part of `uefn-stylized-characters`. Asset and parameter names are examples (`MPC_<Project>_NpcFace`, `Slot0_VisemeFrom`).

## A. Face material layout (one example)

Per character (on the character's face `MI_`):
- one albedo atlas of the face (in the example: R = front-projected grey, G = side-projected grey, blended by a vertex
  colour channel; tinted by the shared skin-tone atlas),
- one line-art SDF,
- one small toon shadow map (ILM: R shadow, G highlight, B deepest dark),
- placement vectors and a character index.

Shared by the whole cast (bound on every face `MI_`, never per character):
- mouth atlas (example 4x2 viseme cells) plus its coverage mask,
- brow atlas (example 4x1 paired cells, flipbook only),
- eye gaze pattern atlas (example 14 rows: idle, glance, scan, stare, dazed, talk ...),
- one grey iris family plus tint.

Placement parameters (4-float vectors, the first two used as UV):
`LipCenter, LipSize, LipCropMin, LipCropSize, LipTilePadding, BrowCenterL/R, BrowSizeL/R, BrowCropMinL/R,
BrowCropSizeL/R, BrowTilePadding`, plus atlas layout scalars (columns, rows, flip U/V, scale, offset).

Rules:
- Set every row explicitly on a new character. Never copy another character's `MI_`. A master default left in place
  (default mouth atlas, default brow centres) is a failure, even though it renders something.
- Keep placement in parameters. Do not drive lip or brow placement from vertex colour in a master that no longer reads it.
- The lip area can be a small flat plane on the mesh; the mouth is drawn, not modelled.

## B. Placing features from the reference image

1. Detect landmarks on the locked front reference (eye centroids, outer-lip box, brow boxes). Landmark (x, y) equals
   atlas (u, v) only if nothing cropped or resized the image after detection.
2. Find each 3D eye's UV position on the face mesh (fit the face corners around each eye globe).
3. Solve one similarity (scale, rotation, shift) that maps the image eye pair onto the mesh eye pair. Pair eyes by X
   position, never by slot name.
4. Carry each mouth and brow box centre and width through that transform.
5. Change a size only on a measured mismatch (example bands: lips 0.65-1.15 and brows 0.75-1.15 of the box width, L/R
   brows within 25 %); then set width to the cast median and keep the height.

Measured: reviewed placements matched landmark boxes under one scale (0.83) plus a shift within 0.004 UV; raw boxes
were up to 0.10 UV off. Region names in landmark files are usually image side (`left_brow` = the subject's right).

## C. MPC lanes: drive 3D faces from Verse

Why: in the example Verse could write material parameters on UI widgets and world billboards but not on a spawned pawn's
materials, so 3D faces read a Material Parameter Collection (verify against the current Verse API for your target).

Mechanism:
- A level sequence whose only track is a Material Parameter Collection track, keyed linearly from frame 0 to N, writes one
  MPC scalar. A cinematic sequence device plays it; Verse sets the playback frame (`SetPlaybackFrame` was the call used;
  confirm with `get_verse_symbol`) to write a value.
- One sequence per (lane, parameter), because a sequence evaluates all its tracks at one frame.
- A sequence that never started does not evaluate its tracks: once at start, set play rate 0, play, wait ~0.2 s, pause;
  then scrub.

Example lane table (one MPC, 100 scalars):

| parameter | frames | value | meaning |
|---|---|---|---|
| VisemeFrom, VisemeTo, BrowFrom, BrowTo | 0..7 | frame | atlas cell |
| VisemeBlend, BrowBlend, StateMode | 0..100 | frame/100 | 0..1 |
| Character | 0..127 | frame | owner index; one value reserved for "none" |
| GazeX, GazeY | 0..200 | frame/100 - 1 | -1..1 eye-local offset (±0.5 reads natural) |
| Blink | 0..100 | frame/100 | 1 = closed |
| EyeMode | 0..15 | frame | gaze atlas row |
| LookStrength | 0..100 | frame/100 | camera look-at strength |

Talk lanes `Slot<i>_<Param>` (4 lanes = 4 concurrent talkers); ambient lanes `Amb<j>_<Param>` (16 lanes, only Character,
EyeMode, LookStrength) for idle NPCs.

Material side, per lane i:
`mask_i = 1 - saturate(abs(Slot<i>_Character - CharacterIndex))`, then `value = sum(mask_i * Slot<i>_<Param>)`, and the
material falls back to its own idle animation when no lane owns it. Unowned materials must render byte-identical to the
non-lane version.

Verse side:
- One clock per talking NPC produces a read-only snapshot (visemes, brows, gaze, blink, eye mode, look strength, state
  values) at ~25 Hz while talking and on every change while idle. Viewers (3D lane, UI portrait, world billboard) apply
  it; none owns a clock.
- Lease a lane on conversation open, write the lane's Character value on the same tick, release on close. Ambient lanes
  are leased at spawn and released at despawn; NPCs beyond the lane count keep their material's idle look.
- An append-only character index table (id → integer) is generated into Verse; never renumber.
- Do not call `no_rollback` functions inside failure contexts; hoist the lease out of the `if`.

Traps:
- An instance left at the "none" index matches every unowned lane (their Character values are "none") and sums their held
  values. Every face, eye and UI face instance carries its own index.
- A paused sequence holds its last frame: ownership is the gate, never a sentinel value.
- Generated Verse follows the asset digest. A material import from another lane can rewrite the digest; an "unknown
  member" error means regenerate, never hand-edit generated files.
- A parent or parameter change on any face, eye or UI face master, or on the MPC layout, is announced to the Verse owner
  before it lands.
- Migrated sequences and materials need the project's access specifier (PRIVATE in the example) or upload and the digest
  ignore them.
- Editor tools may refuse to bind a cinematic sequence device into a Verse editable; bind through the device property
  API instead (tool-specific; verify on your tool set).

## D. UI portrait faces

- A UI-domain face material (portrait in a WBP) can take direct writes. It draws its own eyes; keep any eye twins it
  binds even when hidden.
- Templating portrait `MI_`s from the 3D face `MI_` per character is safer than a cast-wide template script that clears
  overrides first.
- Proof: headless `draw_material_to_render_target` of a UI material returns white; a material thumbnail (canvas tile) in a
  full editor session is the closest offline proof; the real proof is in game.
- Portrait eyes animate on real time even inside a thumbnail: freeze gaze parameters in a transient dynamic instance and
  pick open-eye captures by pupil pixels, not the first capture.

## E. Eye modes (example)

Map gameplay moods to gaze rows (append-only enum): neutral → idle subtle, calm → glance away, alert → horizontal scan,
fearful → darting, locked-on → stare, dazed → stoned, talking → talk. Resolve in a fixed order (physical state >
explicit > mood > NPC state > talking). The 3D eye keeps its own camera look-at and distance rows; the lane only
overrides row, look strength, glance and blink while owned.

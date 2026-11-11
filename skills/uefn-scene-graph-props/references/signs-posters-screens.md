# Signs, posters, shelf variety and screens

These are one project's systems, described generically. Every Verse name below is
**that project's own code** (its own components and functions), not an Epic API.
Use them as design patterns. Ground every Epic symbol with `get_verse_symbol`.

## Asset discipline (recommended)

- Use one set of sign and poster meshes in a few approved panel sizes. Pick the
  nearest approved panel rather than adding a one-off size.
- Design in code or material first:
  - text through one glyph atlas;
  - logos through SDF cells;
  - colour through vertex colour, CPD or palette parameters.
- If a location needs custom art, use **one** packed power-of-two atlas with no
  empty cells, at high compression and the smallest legible max size.
- Moderation: one project had textures flagged for a visible URL or domain, for a
  stock billboard sheet showing casino or betting ads, and for medicine or pill cues
  on an icon. Scan imported sign sheets for these before you ship.

## Modular billboard and road-sign kit

**Parts.** A pole (100 cm unit height, scaled in Z), a pole base, a frame (face plane
at x = 0, pole axis behind it), a catwalk (100 cm unit width), a light, a truss
segment, a unit panel and panel trim (100 x 100), and a street blade.
- One material slot each, on the shared palette material.
- 12-480 triangles per part.
- Simple box collision, except on lights and trim.
- Nanite off.

**One component builds everything.** Put a single component on an entity. Its
editables include `Kind` (pole, roof, wall, gantry, street, roadside, tower video
wall, tower neon, tower billboard), height, pole count, layout (single, V,
back-to-back), size multiplier, `HeadScale`, the V yaw, and panel widths, heights,
texts and LED flags.
- It builds the parts as child entities in `OnSimulate`.
- Faces look along the entity's Forward.
- Keep the geometry rules in **one** place: an offline Python module that tests pin.
  The Verse version follows it number for number, so a planner and a preview
  renderer can share it.

**Face slots.** `GetFaces()` returns a slot entity at each face centre, looking
Forward, with `WidthCm` and `HeightCm`.
- Every face shares one aspect at 1x (one project: 420 x 205 cm, 2.05:1).
- The slot's uniform scale carries the bigger sizes.
- A poster system then calls its own spawn function with the slot as the parent,
  and `HideDefaultAds()` hides the default art.

**Text.** One LED glyph atlas (5x7 dot cells) plus one readerboard material draws
every sign's text.
- *Printed mode* is a scalar on the same material. It turns emission off, so the
  sign reads by world light. Use it for road signs and other printed panels.
- *LED mode* stays emissive. Use it for LED boards, neon and screen ads.
- A fit routine re-wraps long lines (one project capped at 17 letters a row), sizes
  rows to the longest line plus a blank cell each side, and shrinks the dot pitch
  until the text fits. Text never clips at the edge.
- No per-letter or per-word meshes.

**Screens on towers.**
- Size the screen in facade bays (one project used 512 cm bays and 384 cm storeys).
  Hold it off the wall (`Standoff`) so it clears window trim.
- Swap channels by toggling `Visible` on one quad per channel. That project capped a
  wall at 24 quads.
- For rotating ads, park the inactive ad's root at scale 0.001 and show the active
  one at scale 1. Put a black backing behind it, and add a short static clip between
  ads.
- Use one rect or sphere light per head, not one per fixture, so the light count
  stays down where boards cluster.
- A facade socket component can snap the sign to (floor, bay, facade) at begin
  simulation. The editor shows the sign wherever you placed it, so place it at the
  computed pose.

**Placement planning.**
- Generate proposals offline. Gate each one: READY, NEEDS_TRACE (ground Z
  unknown), NEEDS_TEXT, or HOLD.
- Run read-only ground traces in the editor, then place READY rows from a spec with
  the spec-driven author tool. Place ONE entity first and read back an enum editable
  (EntityToolset takes the member name), then place the rest.
- The author tool never saves the level. The level owner saves.

**Traps.**
- Editable strings carry no newline. Use `|` as the line break.
- Child yaws (street blades) are **relative** to the entity. Planner data that held
  absolute yaws put every blade wrong.
- Rotation composition in Verse is `Pre * Post`, which applies Pre first.
- Coordinates: one project found that the Details panel's Y did not match its
  internal planning frame (**verify**: XYZ vs LUF display on your build). Enter
  owner-provided points through one converter function. A raw paste mirrored a site
  across the map.
- A Verse member named after a `/Verse.org/Verse` function (`Round`) is ambiguous.
  Choose another name. `abstract` is reserved, so an enum value cannot use it.
- Never call a function without effect specifiers inside an `if` or `for` header
  (error 3512). Bind the result first.
- Reused third-party billboard parts may face +Y. Yaw them -90 in the kit.
- Two folders holding the same mesh names make Verse identifiers ambiguous. Import
  only one folder, or use the full module path.
- A flag raised by a Scene Graph transform is global: every player sees it.
- Reuse VFX by class: `Play()`, then `Stop()` after a few seconds.

## One master poster material (no atlas)

**Parameters.**
- Field and motif colours.
- An SDF motif pattern (columns, rows, cell, tile, sharpness).
- Border colour and width (in metres).
- An emblem SDF with its rect, behind a 0/1 scalar `EmblemAmount`. It replaced a
  static switch, which cut per-MI shader permutations.
- `ItemImage` + `ItemRect`. The shader removes the 2 px pad of the 128 px tile.
- Emissive boost and roughness.

**Mesh UV contract.** This lets one per-item MI fit every poster shape (wall, sandwich
board, billboard, banners, vehicle side, roof sign, sign face):
- UV0: face 0..1, with a border band. Frames and posts sit at (0.01, 0.5) inside it.
- UV1: the item square.
- UV2: the emblem square.
- UV3: face width and height in metres.

Blender is V-up and UE flips V on FBX import, so the builder writes V-up values.

**Per-item MI only for items that can appear.** One project made MIs only for items
in its loot pools. A planner picks two dominant vivid colours from the item's own
image, picks a motif, and darkens the motif until field and motif contrast is
WCAG >= 2.0.

**Spawn API (one project's own).** `SpawnItemPoster(Parent, Local, Kind, ?ItemId, ?Stock, ?Seed):?entity`
and a poster component with `ItemId`, `StockIds`, `Seed` and `Reroll`. The component
assigns the item's MI to the generated mesh component's material slot field.

## Runtime poster composer

A Verse composer builds a poster at runtime from a **seeded recipe**: genre, palette,
layout rects, SDF cells, a text-bank line and wear.
- It uses only existing assets: the base face master, the SDF cells, the LED letter
  kit, and the item's own image through one image MI.
- Python is the **oracle**. It makes the same seeded picks and serves as the proof
  harness, never the deliverable.
- Keep salts append-only so existing posters keep their look.
- Consumers assign the composed base material to their face slot and keep the handle
  to remove or re-compose it.

**Traps.**
- Static switches cannot be set from Verse. An image-only quad needs its own child MI
  with the switch already set.
- A `color` used as data must be far out of range to read as "hidden" in any colour
  space (that project used `color{2, 2, 3}`). Better: don't store data in `color`.
- Check every SDF cell in a render before adding it to a recipe. Some cells render
  as fragments.

## Proof harness (offscreen captures)

- **Use a real RHI.** `nullrhi` compiles no shaders. The `-run=pythonscript`
  commandlet has no StaticMeshEditorSubsystem. Run the full editor offscreen
  (`-RenderOffscreen`) and pick a free GPU adapter.
- Capture base colour per mesh (orthographic, show-only), plus day and night shots.
  Label each shot (that project used 30 px or larger text on a dark bar).
  Exported PNGs had alpha 0, so flatten to RGB before viewing.
- Texture residency: blank logos and fragmented SDF cells came from low mips. Request
  about 120 s of residency on loaded textures, yield about 20 s before warmup, and
  renew residency at each capture. Do not save a NeverStream flag.
- Keep a populated control and an empty control in every A/B.

## Shelf and rack product variety (vertex colour roles)

- **Cause:** every product face was painted with one role (for example B, Accent),
  and the slot MIs differed only in that role's colour.
- **Master:** 4 roles per material: R Primary, G Secondary, B Accent, and black as
  Base (`1 - saturate(R+G+B)`). 3 product slots x 4 roles = 12 colours, with the
  same slots and the same draw calls.
- **DCC script:** for each connected island in a product slot, assign a role that
  cycles with a per-slot offset. Faces that look along the front axis take the next
  role, so each product is two-tone. The script must prove these are identical
  before and after:
  - the vertex multiset (within 1e-5 m);
  - the triangles per slot;
  - the slot order;
  - the collision hulls.
- **Editor:** one relay call per mesh. It creates or refreshes three shared product
  MIs (A, B, C), reimports over the same asset, and keeps non-product slot MIs. It
  refuses to save unless the object, triangle count, bounds, slots and collision
  count are all unchanged.
- **Limits:**
  - An island is whatever is vertex-connected. Stacked items that share one prism
    vary per column, not per item.
  - A HISM cannot vary per instance through CPD when the component has 0 custom
    data floats and the master reads primitive data.
  - CPD applies to every slot of that component. If an actor recolours its frame
    through the primary CPD, keep products off R.

## Screens and flipbooks from a carried item

**Flow:** pick up the item -> carry it -> use a TV -> a "Play" verb appears (disabled
without the item) -> the screen flips frame MIs every `FrameSeconds` -> the run ends.
- Each frame MI is a child of a CRT look preset, with the frame texture as its input.
- **Verse builds `MI_X{}` at runtime.** Never save a frame MI or a post-process
  as a placed device's default.
- Narration can reuse an existing dialogue or playback menu. One line per press.

**Generation counter.** Each channel change or play starts a new generation. The run
ends on eject, at the run time, when the TV is used again, or when the viewer is more
than about 9 m away. The screen then falls back to snow.

**Sound.**
- Play one looping bed per channel change, at the TV, with its own attenuation (one
  project: full to 3 m, silent at 9 m).
- A MetaSound preset with no attenuation plays 2D and is heard everywhere.
- A wave whose name contains a hyphen stayed out of the Verse digest. Set it on the
  asset instead.

**Breakable TVs.** On the 42.40 digest, `creative_prop` exposed only `CanBeDamaged`:
no damaged or destroyed event, and a prop shot to zero health was simply removed. So
"smash" was a menu verb that swaps in a cracked-screen MI for the session. A
permanently broken variant is a separate creative-prop class.

**Digest first.** Touch the new asset and compile before any Verse names it.

**Data-driven rows:** id, item id, label, prop tag, kind (`flipbook` with frames; a
reserved `show` kind for later), narration, `frame_seconds`, `run_seconds`. A
generator with `--check` lints unknown frames, duplicate tags and line budgets.

## Dot display (multi-row LED screen) contract (one project's design)

- **Construction settings:**
  - Rows: 1-8.
  - Cells per line: 3-19.
  - One quad and one dynamic material per row.
  - Pitch = `min(width/(6*cells), height/(11*rows+2))`.
  - Geometry never changes with content.
- **Commands:** Text, Pages, Scroll, Flash, Ticker, row colour and style all go to
  one dispatcher.
  - A valid command replaces the whole previous generation, which cancels page and
    flash waits.
  - An invalid row is a full no-op.
- **Shared feeds:**
  - Keyed and bounded (128 keys).
  - A feed keeps only the latest complete command, so a late subscriber replays it
    once. Publish a full Text command for the initial state.
  - No per-frame polling.
- **Payload bounds:** 64 lines, 256 bytes per line, 16 input pages, 64 wrapped
  pages. Lowercase is shown as uppercase. Unsupported bytes are dropped.

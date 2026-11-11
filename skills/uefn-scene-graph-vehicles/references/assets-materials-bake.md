# Vehicle assets: audio, materials, logos, variants, contracts, bakes

Part of `uefn-scene-graph-vehicles`. Asset names are examples (`MSS_VEH_<Class>`,
`SM_VEH_<kit>_...`). Numbers are one project's results.

## 1. Audio

Generic MetaSound and attenuation rules: `get_skill('uefn-audio-metasound')` and
`get_skill('uefn-audio-attenuation')`. This section is one project's observed vehicle
shape **(verify on your build)**.

- Engine and horn presets: duplicates of an existing looping MetaSound preset that
  exposes a `Sounds[]` array plus `PitchBase` / `VolumeBase` / random-spread inputs,
  each with its own Sound Attenuation asset set on `attenuation_settings`.
- Attenuation created in editor Python: `AssetToolsHelpers.get_asset_tools().create_asset(name, dir, unreal.SoundAttenuation, unreal.SoundAttenuationFactory())`,
  edit the `attenuation` struct (`attenuate`, `spatialize`, `falloff_distance`,
  `attenuation_shape` SPHERE, `attenuation_shape_extents` = (inner radius, 0, 0)),
  set it back, set PRIVATE, save. uefn-audio-attenuation marks this route unverified
  in UEFN; it was proven by ear in that project only.
- After a Verse build the presets appeared as Verse classes; Verse built them on the
  kit entity (`MSS_VEH_Engine{Entity := Host}`), set `Sounds`, `PitchBase`,
  `VolumeBase`, and for the horn `AutoPlay := false`. Generated field paths may need
  qualification.
- Engine load: lerp `PitchBase` idle 0.85 -> fast 1.6 and `VolumeBase` 0.55 -> 0.9
  from speed. Horn: `Play()`, `Sleep(0.6)`, `Stop()`.
- Starting falloffs there: engine inner 200 / falloff 1500 cm; horn 300 / 4000 cm.
- Suggested classes (starting points, tune by ear): small, sedan, clunker, lifted,
  truck, diesel. Bigger/older = lower horn pitch (1.2 small to 0.7 diesel), longer
  horn (0.5 to 0.9 s), louder and heard further (horn falloff 3000 to 7000 cm).
  Add a small random horn pitch spread (+-0.04) per car.
- Verse needs the concrete class to set `Sounds`: one branch per class when
  constructing, one cast per class in the load update. A preset change affects every
  car of that class; per-car variation comes from Verse inputs.
- A soft horn release belongs in the preset graph (envelope on stop), not Verse.

## 2. Material states (paint, wear, glass, tyres)

- One master for paint and one for glass; one MI per car at runtime binds both.
- Rebuild master expressions **in place** so references survive.
- Wear (dirt, rust, fade, mud) amounts are explicit saturated multipliers;
  multi-octave noise is not trusted to stay in [0,1]. Test the graph with an offline
  scalar evaluator: zero wear must be clean for noise samples inside and outside
  [0,1]. A scalar test is not GPU proof.
- Glass "down" is an opacity fade (0 closed, 1 removed), independent of object
  origin. Physical window rolling is a separate Scene Graph transform.
- Glass grime about a third of body dirt looked right there; random looks should
  default light (an earlier random wear read as "far too much").
- Default tyres dark: check imported tyre corners are all dark (288/288 there).
- Per-part materials (fog lamp, underglow) go on that part only, never vehicle-wide.
- Keep paint, glass and lamp state as prefab/manifest fields; do not rename runtime
  parameters casually.

## 3. Logo panels (UV2 + SDF)

- A dedicated UV channel (channel 2) of six disjoint planar panels chosen by face
  normal (front/back/left/right/top/bottom); opposite panels orient text separately.
  Missing earlier channels are reserved with zero coordinates.
- Add the channel without re-exporting rig data, and verify every non-UV FBX node is
  unchanged. Preserve vertex-colour masks.
- The vehicle master samples a shared SDF atlas (no custom HLSL). MI controls: panel
  centre/size, offset, scale, rotation, atlas row/column, fill colour, atlas texture.
  `LogoEnabled = 0` keeps the old appearance. Flip V once.
- A UEFN-side master older than the logo graph silently ignored the logo MI
  overrides; reparent the logo MI to a master copy that has the graph.

## 4. Variants and articulated add-ons

- One measured frame and one skeleton per size class; variants swap shells,
  bumpers, roof parts and add-ons. Reuse existing parts before authoring new ones.
- Add-ons carry their own pivot and anim range (serving hatch -90 about X, rear
  door 100 about Z, toolbox lid 85 about Y in that project). Check the whole opening
  arc clears neighbours, and read back every open axis.
- Lamp faces on add-ons use the same vertex-alpha bands (aux bands for fog/underglow).
- Enterable bodies: explicit box collision per part; capsule sweeps through open
  doors (68 cm wide, 180 cm tall there) must pass, and the closed door must block.
  176 cm interior height could not take a 180 cm standing capsule: no walk-in claim.
- Trailers: fifth-wheel surface and kingpin shoulder at the same height (both Z124
  there); keep a regression fixture of an old mismatch so incompatible geometry fails.
- Glass follows its door. Missing optional selections are explicitly None.

## 5. Contracts (manifest JSON)

- Unreal cm, +X forward, +Y right, +Z up; local transforms inverse-rotate the
  parent-relative offset by the parent's yaw.
- Source recipes may use Unreal yaw; runtime rotation is [RX,RY,RZ] RH
  Forward/Left/Up, so RZ = -yaw. Reject conflicting yaw and explicit rotation.
- Sockets: part-relative in the mesh, frame-relative in the assembly; read back each
  named socket after writing; preserve unrelated sockets.
- Hash source inputs with line endings normalised (P4 text files differ CRLF/LF
  across hosts).

## 6. Bake tiers

| Tier | Contents | Collision | Use |
|---|---|---|---|
| Traffic shell | Static parts merged (body, frame, roof, bumpers, mirrors, interior, fixed glass); doors+glass, hood, trunk, wheels, steering, interactables stay entities | One box, LOD0 | Near traffic |
| Full far mesh | Every part at rest, one mesh | None | Far ring props |
| Parked / searchable | Doors, hood, trunk baked open | One box | Lootable parked cars |
| Hitch | One door left separate | One box | Ride-along |

- Two slots (paint master MI, glass master MI). Bind every part's slots to one paint
  and one glass MI **before** merging, or the merge keeps one section per source MI.
- Geometry Script route with an explicit section table proved reliable; a
  MeshMergeUtilities route wrote one default-material slot in one project.
- `merge_static_mesh_actors` prefixes `SM_` to the name: pass it without. Without
  `bake_vertex_data_to_mesh` the result has no vertex colours (lamp bands lost).
  `imported_material_slot_name` is read-only; set `material_slot_name`.
- Gates: exact triangle count = sum of parts, per-triangle material attribution, no
  default material, slot count, vertex colour, UV channels, collision. Then re-read in
  a separate process and match triangle by triangle.
- Measured there: sedan full mesh about 3,650-4,340 tris, buses about 7,200-7,280,
  2 slots each. Entities per car with shells: sedan 36 -> 19, bus 69 -> 18.
- Rebake a shell whenever its kit regenerates; a stale shell keeps old parts. Keep a
  per-device toggle to fall back to the full kit.
- Seated drivers for traffic: upper half only, body and head separate, seat H-point
  and neck pivots, two LODs, no collision.
- Headless editor batch jobs: `-ExecutePythonScript` quits when the script returns;
  tick-callback scripts need `-ExecCmds="py <file>"`. Use a full offscreen renderer
  (not null RHI) for captures.

---
name: blender-to-uefn
description: Get static and skeletal meshes from Blender into UEFN correctly and provably - units and scale, forward/up axis and facing, applied transforms and pivots, armature and bone naming, FBX export flags, material slots, UV0/UV1/UV2 roles and vertex-colour data, LODs and collision, triangle/texture/pixel budgets, headless Blender and Unreal batch automation, import settings, readback after import and the failures that only show up later (wrong facing, white vertex colours, renamed bones, illegal property overrides, collision on the wrong LOD). Use when authoring, exporting, batch-building, importing or re-importing any mesh made in Blender for a UEFN island, or when an imported mesh faces the wrong way, is the wrong size, lost its vertex colours or UVs, blocks upload validation or collides wrongly.
---

# Blender to UEFN

Scope: one mesh (or a batch) from a Blender source to a validated UEFN asset whose size, facing,
slots, UVs, vertex colours, LODs and collision have been read back. This page covers the pipeline.
It points elsewhere for the following:
- asset prefixes, folders, and the known LOD-group FBX import bug: `get_skill('uefn-asset-org')`
- master/MI trees and texture sRGB/compression settings: `get_skill('uefn-materials')`
- the MASK vertex-colour convention and CreativeProp CPD convert: `get_skill('uefn-vcol-items')`
- the 512 build grid and Epic's per-piece LOD vertex budgets: `get_skill('uefn-building')`
- island memory and download size: `get_skill('uefn-performance-audit')`
- the import -> compare loop with native tools: `get_skill('uefn-production-loops')`

Deeper detail lives in `references/export-import-settings.md`, `references/headless-batch.md`
and `references/skeletal-uv-vcol.md`.

Names such as `SM_<Name>`, `MI_<Family>` and `/<Project>/...` are placeholders.

## 1. Decide the contract before you model

Write these down for each asset or kit, in a small JSON or markdown "contract" next to the source:

| Decision | Recommendation (option, not a rule) |
|---|---|
| Unit | Unreal works in cm. Pick ONE Blender convention: (a) Blender default metres, export scale 1.0; or (b) author 1 Blender unit = 1 cm and export with `global_scale=0.01`. Route (b) is the one the source pipeline proved. Whichever you pick, prove it with a bounds readback (section 7). |
| Forward | UEFN/UE Forward = **+X**, Up = +Z. Blender's front view looks along +Y, so a model "facing the viewer" faces **-Y**. Either rotate the mesh data +90 deg about Z before export (front -Y -> +X), or author facing +X. Weapon/held-item replacements should match the facing of the Epic template they replace (one source found Epic template guns point the barrel along UE +Y and rotated 180 deg yaw after import (verify)). |
| Pivot | Pick it on purpose. Common choices: base centre resting on Z=0 (props), front-face centre on the floor (machines with a stand spot), the grid corner of a kit piece (modular kits, so placement is grid-snapped). |
| Slots | As few as possible. A palette or atlas route can be **one slot = one draw call**. Name the Blender material exactly as the UE slot should be named. |
| Collision | Simple boxes or convex hulls, authored or added on import. Choose the profile by role: blocking prop vs a held/pickup mesh that must not push the player capsule or camera. |
| LODs | LOD0 only, authored LODs, or generated in-editor. Nanite on or off. Decide per asset class. |
| Budget | A triangle target per class, a texture size per role, and the pixel size of any icon (section 5). |

## 2. Checklist before export (Blender)

- [ ] Transforms applied: object location/rotation/scale zero/identity, or bake the rotation into
      the mesh data (`mesh.transform(Matrix.Rotation(...))`) so the FBX carries no object rotation.
- [ ] No negative scale anywhere. A mirrored variant (left-hand vs right-hand piece) is its own mesh.
- [ ] Pivot (object origin) is where the contract says.
- [ ] One mesh object per asset unless you want separate import meshes.
- [ ] Material slots in the intended order and name. `mesh.materials.clear()` resets every
      `material_index`, so assign indices AFTER rebuilding the slot list.
- [ ] UV layers named and in order: UV0 (base/atlas), UV1 (pattern/detail), UV2 (decal/logo/lightmap
      as your master expects). UV2 is not a copy of UV0 unless you meant it.
- [ ] Vertex colour as ONE corner/face-corner attribute, if used, holding data, not painted
      appearance (section 6).
- [ ] Single solids are watertight (non-manifold edges 0). Overlapping separate solids may report
      non-manifold edges; that is fine.
- [ ] Overlapping parts do not share a coplanar front face. Offset each one by a few mm, or bakes and
      renders z-fight (coplanar detail can also render black).
- [ ] Polygon outlines used for extrusion are simple and in order. Self-intersecting outlines
      triangulate into stepped edges.
- [ ] Collision meshes (if authored) named `UCX_<MeshName>_NN`, one convex box/hull each.
- [ ] Skeletal: armature object named `Armature`, mesh objects never named like a bone, <= 4
      influences, 0 unweighted vertices, every vertex group is a bone (section 4 + reference).
- [ ] Triangle count is within the class budget. Record it.

## 3. Export settings (FBX)

Source-proven static-mesh flags (Blender `bpy.ops.export_scene.fbx`):
`use_selection=False, mesh_smooth_type='FACE', add_leaf_bones=False, axis_forward='-Z', axis_up='Y',
bake_space_transform=False, global_scale=0.01` (route (b) units). This was combined with a +90 deg Z
rotation of the mesh data beforehand. `axis_forward='-Z', axis_up='Y'` are the Blender exporter
defaults; the Unreal importer with `convert_scene=True` maps them to UE axes.

- `mesh_smooth_type='FACE'` writes face smoothing, which suits hard-surface or faceted meshes. For
  skinned, smoothly shaded meshes use one smooth normal per vertex ("weld"). If you want a facet
  look on those, get it from the material, not from split normals.
- `add_leaf_bones=False` for skeletal export, otherwise extra `_end` bones appear.
- Keep an OBJ (or `.blend`) of the authored, un-rotated state beside the FBX as a review/bake source.
- Hash every output (sha256) and write a build receipt (tris, verts, slots, bounds, Blender version).
  Full flag table, the rotation pattern and the UCX pattern: `references/export-import-settings.md`.

## 4. Import settings (UEFN / Unreal Python)

Source-proven static import (Unreal Python `FbxImportUI` + `AssetImportTask`):
- `import_mesh=True, import_as_skeletal=False, import_materials=False, import_textures=False,
  import_animations=False, mesh_type_to_import=FBXIT_STATIC_MESH`
- `static_mesh_import_data`: `combine_meshes=True, generate_lightmap_u_vs=False,
  auto_generate_collision=False, normal_import_method=FBXNIM_IMPORT_NORMALS, convert_scene=True`
- `AssetImportTask`: `automated=True, replace_existing=True, save=False`. Then set things up and save
  explicitly.

After the import, in the same job:
1. Assign each slot an existing project MI (`set_material(i, mi)`). Do not import Blender materials.
   Never parent a project MI to stock Fortnite internals such as `/Game/Effects/Fort_Effects/...`:
   upload validation rejects it as a disallowed reference (AssetReferenceRestrictions).
2. Set Nanite on or off (`nanite_settings.enabled`).
3. Collision: either keep the authored UCX, or `remove_collisions` +
   `add_simple_collisions(sm, ScriptCollisionShapeType.BOX)`. Then set
   `collision_trace_flag=CTF_USE_SIMPLE_AS_COMPLEX` where simple is enough, and set the profile on
   `body_setup.default_instance.collision_profile_name` (e.g. `BlockAll` for a blocking prop,
   `OverlapAll` for a held/pickup mesh).
4. Save with `EditorAssetLibrary.save_asset(path, only_if_is_dirty=False)`.
5. New assets in a UEFN project: set the access specifier the project needs (the source used
   PRIVATE via `unreal.TechArtToolsBPLibrary.set_asset_access_specifier` (verify)). One new asset
   left without it stopped the "Make Assets Private" step for every later upload.

Direct UEFN import vs a separate Unreal project: one source found a direct UEFN FBX import landed the
front on -Y because UEFN applied its LUF axis convention (verify on your build; see the XYZ-vs-LUF note
in `get_skill('epic-valkyrie-mcp')`). That source imported into a matching Unreal Engine project and
migrated the packages instead. Whichever route you use, the facing readback in section 7 decides.
Never raw-copy `.uasset` files between projects; migrate.

## 5. Budgets

**Triangles.** Set a budget per class and flag outliers relative to their siblings. Observed
examples:
- small faceted props/items: hundreds of triangles (a full vending machine was 572)
- shoes: ~1-1.5k typical; 6-8k pieces were flagged as 5-6x their siblings
- baked far-traffic vehicle shells: ~1.3k-7.3k

Epic's architectural pieces have published LOD0/LOD3 vertex budgets: `get_skill('uefn-building')`.
A count you did not read from the mesh is not a count.

**Textures.**
- Power-of-two sizes with mipmaps (`NoMipmaps` fails publish validation: `get_skill('uefn-performance-audit')`).
- Share textures across MIs; vary scalars, not maps.
- A palette route uses a tiny strip, e.g. a 64x1 palette texture. Each face's UV0 points at a texel
  centre `((index + 0.5) / 64, 0.5)`, so one shared MI colours every mesh and a brand variant is a
  recoloured strip on a child MI, with no new mesh.
- sRGB/compression per map type: `get_skill('uefn-materials')`.

**Pixels (icons, pages, atlases).**
- Bake icons and UI pages from the mesh orthographically with one sample per pixel and no
  anti-aliasing, at the exact display size (e.g. 64 px icons, 128 px pages). They stay crisp and
  always match the 3D item.
- Design for the size it reads at: long thin items become strips at 64 px, so enlarge the hero
  shape and add a silhouette feature rather than detail.
- Contrast neighbouring parts by colour ramp, not by relief depth.
- Never bake words into pixels. Leave blank panels on the mesh and draw text at runtime in UI.
- Images that must stay images (posters, signs, screens, banknotes) must not be palette-snapped.

**Island limits.** Measure; don't quote from memory. Observed: the stager log line
`LogValkyrieModuleStagingContext: Display: Loose files total <N> bytes` gives the uncooked upload
bytes per Launch Session (one studio gated it at 2 GiB (verify)). Download size and the 400 MiB portal
block are covered in `get_skill('uefn-performance-audit')`.

## 6. Vertex colour and UV roles (what survives import)

- If a master reads vertex colour as a mask, use the convention in `get_skill('uefn-vcol-items')`
  and `get_skill('uefn-materials')`. Don't invent a second one. Keep a channel you don't use at a
  constant value and write down what it means (e.g. A reserved for emissive or wind).
- **One role per face**: all corners of a face carry the same value. A vertex shared by two
  colours interpolates across the face, so split such data per face or per UV island.
- **All-identical vertex colours import as NO vertex colours, filled white (1,1,1,1).** A mesh
  that is 100 % one role (e.g. all black = "base") then reads as the opposite role. Nudge one
  corner's alpha by 1/255 to keep the data.
- Blender's default FBX import decodes colours as sRGB (a stored 0.12 reads back ~0.01). Checkers
  must read the stored value.
- UE's UV (0,0) is the top-left texel (the first PNG row). The FBX path flips V on import; don't flip
  it a second time in your tool.
- Tools that rebuild a mesh often write UV0 into every UV layer, which silently destroys a
  decal/logo/damage chart on UV2. Gate on "UV2 != UV0" for meshes that need one. Details:
  `references/skeletal-uv-vcol.md`.

## 7. LODs and collision

- Generating LODs on a mesh whose **collision LOD index > 0** silently switches complex collision
  (line traces, hits, aim, contact checks) to the reduced LOD. The setting was clamped while the mesh
  had one LOD. Render and player movement look fine. After any LOD pass, set collision LOD = 0.
- Authored LOD groups in one FBX may import as separate meshes: `get_skill('uefn-asset-org')`.
  Import one test mesh and confirm the LOD count before a batch.
- Do not non-uniformly scale an instance whose simple collision box is **rotated**: UE scales a
  rotated box element in its own frame (one source measured 25-41 cm error). Make discrete
  height-step pieces instead, and only scale axis-aligned boxes.
- Far-only/background meshes can ship without collision.
- Fix collision with allowed routes (geometry, an invisible blocker, actor/component settings).
  A mesh BodySetup override such as `WalkableSlopeOverride` passed the editor build but failed upload
  validation with "Illegal property override", blocking every upload until reverted.
- Rebuilding a mesh from Python: `build_from_static_mesh_descriptions(descs)` defaults to
  `fast_build=True`. That sets protected `bDoFastBuild`, and Push Changes then fails with
  `Illegal property override: "bDoFastBuild"`. Always pass `fast_build=False`. In UEFN, Validate
  Assets -> "Fix: Reset Property to Default" clears it.

## 8. Batch / headless pattern

1. **Build** with `blender -b --factory-startup --python build_<asset>.py -- <ABS out> <args>`. Use
   absolute output paths (Blender's working directory may not be yours), print a one-line sentinel
   (`BUILD_OK {...}` / `BUILD_FAIL`), and write a `build.json` receipt with hashes.
2. **Preview offline** (Blender render or a flat preview) with markers on sockets/interaction points
   and a human-scale figure (e.g. 180 cm). LOOK at it before importing.
3. **Import** in a full editor process. Unreal: `UnrealEditor-Cmd <uproject> -ExecutePythonScript=<runner>`.
   The `-run=pythonscript` commandlet has no `StaticMeshEditorSubsystem` (it is `None`), so
   collision steps fail; fall back to `EditorStaticMeshLibrary` or use the full editor.
4. **Read back in a NEW process** (section 9). The asset registry does not refresh dependencies in
   the process that saved.
5. **Chunk** big batches. A long-lived UEFN editor crashed on the D3D12 descriptor limit after
   ~45 saves; work in chunks of ~35-45 from a fresh editor.
More detail (sentinels, locks, quitting, CRLF hashes): `references/headless-batch.md`.

## 9. Verification after import (the gate)

Read these back from the saved asset, write them to a JSON receipt, and fail the job on any miss:
- **Bounds and facing.** The front protrudes on +X, the extents match the contract to ~0.05 cm, and
  left/right are symmetric if expected. One kit preferred section vertex bounds
  (`get_section_from_static_mesh`) over `get_bounding_box` for exact extents (verify).
- **Counts.** Triangles/vertices equal the build receipt (`EditorStaticMeshLibrary.get_number_verts`).
- **Slots.** The slot count, and each slot's material path is the intended MI (no
  `WorldGridMaterial`/default material).
- **Collision.** Element count/type, trace flag, profile, collision LOD.
- **Nanite, LOD count**, as decided.
- **Vertex colours/UVs** are present and not uniform/white; UV2 != UV0 where needed.
- **Validation.** `EditorValidatorSubsystem.validate_assets_with_settings` (num_invalid 0). In UEFN,
  also the Fortnite validator (`FortEditorValidatorSubsystem.is_object_valid(asset,
  DataValidationUsecase.SCRIPT)` (verify)), covering the NEW assets AND their dependencies, not only
  placed actors.
- **Look.** An asset thumbnail or in-context capture (Epic MCP `EditorAppToolset.CaptureAssetImage`
  in the captured catalog; confirm it on the live list via `editor_relay_capabilities`).
- In UEFN with Epic's MCP, the captured catalog also lists StaticMeshToolset `GetTriangleCount`,
  `GetVertexCount`, `GetLodCount`, `GetBounds`, `IsNaniteMesh` and SkeletalMeshToolset
  `GetBoneNames`/`GetSkeleton`. Confirm each on the live list before calling it.
- Nothing is done until it has been seen in a launched session.

## 10. Pitfalls (symptom -> cause -> fix)

| Symptom | Cause | Fix |
|---|---|---|
| Mesh 100x too big/small | Unit convention vs `global_scale` mismatch | Pick one route (section 1); gate on bounds |
| Front faces -Y / sideways in UEFN | Blender front is -Y; or UEFN LUF axis handling on direct import | Rotate mesh data +90 deg Z before export; verify facing readback; consider import in UE + migrate |
| Mirrored piece has inverted normals/collision | Negative scale | Build the mirrored piece as its own mesh |
| Whole mesh renders white / wrong mask role | All vertex colours identical -> imported as none (white) | Nudge one corner alpha by 1/255 |
| Decals/damage land randomly, shredded | UV2 overwritten with UV0 by a rebuild tool | Restore UV2 from source; gate UV2 != UV0 |
| Bone renamed `body1`; extra root bone; skeletal pieces discarded "Skeleton is missing bones" | Mesh object named like a bone; armature object not named `Armature` | Name meshes `MESH_<slot>`, armature `Armature` |
| Second import gets `root.001`, `Material.001` | Several FBX imported into one Blender scene | Reset the scene (factory settings) before every import; check each file alone |
| Upload fails "Illegal property override" | `bDoFastBuild` from a fast rebuild, or a BodySetup override | `fast_build=False`; reset property; use allowed collision routes |
| Upload fails "Disallowed reference" | Project MI parented to `/Game/Effects/Fort_Effects/...` | Parent to a project-owned master |
| Traces/aim/contacts break after "LODs added" | Collision LOD > 0 now exists | Collision LOD = 0 |
| One `WorldGridMaterial` slot after a mesh merge | Merge utility dropped materials (cause unproved in source) | Merge with explicit per-section materials (e.g. Geometry Script); gate slots |
| Import "succeeds" but nothing changes | Editor holds a half-deleted package (load returns None) | Restart the editor, fix files on disk, re-import |
| Material override became NULL after a save | Saved on a machine missing the referenced asset | Sync everything before saving shared assets; read back slots |
| Headless run segfaults on exit | Shutdown noise after `LogExit: Exiting.` | Judge by your sentinel line + a separate readback |
| Push blocked by an un-specified new asset | Access specifier not set on a new package | Set it before submit (section 4) |
| Bakes/renders noisy or black patches | Coplanar overlapping faces | Offset fronts a few mm |

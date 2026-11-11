# Skeletal meshes, UV layers and vertex-colour data

## Skeletal export and naming

- Armature object name: `Armature`. Any other name became an extra root bone on import.
- Mesh objects must never share a name with a bone. A mesh named `body` renamed the bone to
  `body1` (also seen: `frame1`, `glass_l1`). Downstream systems that expect the real bone names then
  discarded the mesh ("Skeleton is missing bones that SkeletalMesh needs"). Use `MESH_<slot>`.
- `add_leaf_bones=False`.
- Skin gates before export:
  - the bone count equals the target skeleton's;
  - <= 4 influences per vertex;
  - 0 unweighted vertices;
  - every vertex group is a bone;
  - 1 mesh and the intended slot count per piece.
- Shape keys survive only if the pipeline keeps them. When a second tool rewrites the file, compare
  key sets before and after.
- Rig scale: check the unit scale on armatures used for review poses. One review applied a 0.01
  rig scale, so a requested 77 mm pelvis lift became 0.77 mm, and every contact measured on those
  poses was meaningless.
- Several pipelines rewriting the same FBX (fit, colour zones, UV repair) must each touch only
  their own data. Swap a file in only if its current sha256 equals the source you read; otherwise
  redo the pass on the new file.
- Editor-only references leak into the upload closure. Skeleton/animation preview meshes are one
  example; in Python, `Skeleton.set_skeleton_preview_mesh(None)` and
  `AnimSequence.set_preview_skeletal_mesh(None)`. Check with an ALL-minus-GAME dependency diff, in a
  new process.
- Assets built from a skeletal mesh (e.g. cloth assets made in Dataflow) can keep the SOURCE mesh's
  material paths. Swapping materials afterwards leaves the old references in the registry. Put the
  final materials on the source mesh while the derived asset is built (verify for your asset type).

## UV layer roles

A common, master-driven layout (adapt names to your master; verify what your master samples):

| Index | Typical role |
|---|---|
| UV0 | base colour / atlas / palette lookup |
| UV1 | tiling pattern or detail |
| UV2 | decal / logo / damage chart (one chart per printable region) |

Facts observed on import:
- The FBX importer flips V. UE's (0,0) is the top-left texel (first PNG row). Write UVs in Blender's
  convention and let the importer flip them; never flip twice.
- Layer NAMES may differ between sources (a third layer named `EdgeMask_A` still imported as UV2).
  UE goes by index.
- Unprinted corners at (0,0) sit outside every chart rect. Keep (0,0) outside your charts on purpose.

Gates worth automating for UV2 charts:
- UV2 is not equal to UV0;
- UV2 lies inside the defined chart rects or at (0,0);
- no area printed twice;
- no zero-area faces;
- one winding per chart, V up;
- chart scale vs the previous version stays within ~0.8-1.25.

Repairing a lost UV2: when only one layer is wrong, patch only that layer. One pipeline used a
lossless binary FBX reader/writer and copied UV2 back from the source by matching UV0 per corner,
tie-breaking by polygon identity, then 3D position. It proved every other node byte-identical
afterwards.

## Vertex-colour data

Mask convention: `get_skill('uefn-vcol-items')` (MASK R/G/B + black base) and
`get_skill('uefn-materials')`. Facts that bite regardless of convention:

- Store one colour attribute on face corners, named the way your importer expects (one source used
  `Color`), with one value per face.
- The values are DATA (one-hot roles), not painted appearance. Colour comes from the MI/instance
  parameters. Painted, blended colours (e.g. 0.85/0.12/0.12) made every face bleed into the other
  roles.
- **Uniform colours import as none (white).** Every vertex identical, e.g. a 100 % base (0,0,0,0)
  piece, imports with no vertex colour and is filled (1,1,1,1). Nudge one corner's alpha by 1/255.
  It stays invisible if alpha is unused or banded.
- Blender reading back decodes as sRGB by default: a stored 0.12 reads ~0.01. Read raw values in
  checkers.
- Converting a vendor-atlas mesh to vertex-colour regions: colour per UV island (triangles joined
  by shared vertex instances), never per triangle, so shared vertices don't interpolate across a
  boundary. Compare triangle order before and after, and refuse the write if it changed. Keep
  positions, normals, other UVs, LODs, pivot, bounds, build settings, LOD reduction settings and
  collision unchanged, and read them back. One writer silently reset build settings, so capture the
  full per-LOD settings first and restore them.
- Every region must be visible and big enough to matter (one rule: >= 5 % of rendered pixels and
  >= 3x3 cm). Identical preset colours hide a correct mask, so test with distinct colours.

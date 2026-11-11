# Skeleton, scale and orientation (detail)

Part of `uefn-character-import`. (observed) = measured in the source project's UEFN; (verify) = check yourself.

## 1. Skeleton identities

| Role | Package | Notes |
|---|---|---|
| Character Device / native mannequin | `/Game/Creative/Devices/Mannequin/Meshes/CP_Device_Mannequin_Skeleton` | 88 physical bones (observed) |
| Fortnite player, male and female | `/Game/Characters/Player/Male/Male_Avg_Base/Fortnite_M_Avg_Player_Skeleton` | 280 physical + 30 virtual bones (observed). Virtual bones are not export bones |
| Your shared deformation skeleton | e.g. `/<Project>/Characters/Shared/Skeleton/SKEL_<Project>Main` (example) | one asset for all bodies, garments, hair, LODs |

- UEFN supplies the two native skeletons. Never overwrite Fortnite content or migrate duplicate copies of these
  native packages into your plugin/project. If you author in stock Unreal, keep the same native paths and names
  there so references map cleanly.
- Per-character skeletons, marketplace skeletons and imported "mannequin" duplicates are migration debt. Inventory
  their dependents (animations, helpers, previews) before retiring them; never delete a referenced skeleton.
- Non-humanoid content (vehicles, creatures) does not belong on the biped skeleton; keep it separate.

### Recommended profile (one option)

- Device 88 core, unchanged, plus additive leaf bones (the source used seven weighted secondary leaves: belly,
  pectoral L/R, glute L/R, triceps L/R, for jiggle). Main bodies carry all of them, weighted; garments and hair
  may weight fewer bones.
- Each import/export should refuse: missing bones the profile requires, changed parenting, rest drift beyond import
  tolerance (the source used 0.001 cm position, 0.001 quaternion distance, 0.0001 scale), an unexpected skeleton.
- Count bones as a cheap tripwire (the source caught 77 bodies exported with 88 instead of 95 bones because the DCC
  source lacked the leaves), but accept on named hierarchy + reference pose.
- Device-core animation coverage is not full player coverage. Name which one you baked.

### Bone LODs

Use Skeletal Mesh LOD settings "Bones to Remove" per LOD. Keep required ancestor chains and any bone used by
animation, sockets, IK, a Control Rig or cloth at that LOD. Keep the same Skeleton asset at every LOD.

### Preview meshes are editor-only

`PreviewSkeletalMesh` / additional preview meshes on a Skeleton are editor-only data (UE 5.8 header). An asset-registry
dependency walk that includes editor-only references can drag an unrelated character chain in through the skeleton
preview. Measure the game-only closure separately. Saving the skeleton re-populates an empty preview automatically.

## 2. DCC export rules

- Armature object named exactly `root`. Blender appends `.00N` when a name is already used by another imported object;
  UE then creates an extra bone (`root_002`). Claim object, mesh-data and material names before export and assert them on
  an FBX read-back.
- Material slots: exact names you will bind by (the source used `Body`, `Face`, `Eye_L`, `Eye_R` for a head part).
- Max 4 influences per vertex (studio budget, verify).
- Blender (5.1, observed) discards custom normals when faces are set smooth after the normals were authored. Re-apply
  authored normals after any join/weld, and verify on read-back.
- One FBX round-trip read-back per export: mesh count, slots, UV sets, morphs, bone set, normals.
- FBX writers are not byte-deterministic: an FBX hash is a receipt, not an equivalence check.

## 3. Import rules

- Import onto the shared skeleton explicitly. Never import with an unset skeleton, never accept "Create Skeleton",
  never "update reference pose" on the shared skeleton.
- The source used: import normals (no recompute), morph threshold 0.0001 cm, no morphs on parts that do not need them.
  Treat these as one option.
- Record the actual FBX Up/Forward options per delivery. An already-aligned FBX must not also get the native facing
  correction below.
- Re-importing at the same package path keeps every referencer resolving; a side copy does not.

## 4. Scale and seating

- Unreal units are centimetres. Measured Fortnite heads (observed): female ~157-189 mm wide x 179-195 mm deep,
  male ~192 x 195 mm. A reference head at Fortnite scale measured F 180 x 203, M 182 x 193 mm. Heads 10-20 % larger
  looked wrong; a cast median 1.28-1.34x the UEFN mannequin head was an open stylistic decision.
- Order: scale and seat the head first, then build the neck. Never the reverse.
- Use a similarity (uniform) transform for size. The source rejected per-axis stretch above 1.06 and free-form
  conforms (ledges, stretched faces).
- Swappable heads (one option): every head part ends in the same neck seam ring (same vertex positions and weights) as
  every body of that gender, so any head fits any body. Walk the ring from the FRONT; sorting by `atan2(y, x)` starts
  at the character's right and twisted necks by ~88 deg. Keep the girth monotone (no hourglass).
- A head or neck change re-fits hair, hats and glasses before it counts as delivered.
- Runtime NPC scale did not work on this route (observed). Options for a big character: a separately scaled skeleton
  with its own IK rig + retargeter (untested), or a normal-size NPC with attached prop armour/hitbox pieces.

## 5. Orientation

- Epic LUF (UEFN display): Forward = old +X, Left = -Y, Up = +Z. It changes display/Verse conventions; it does not
  rotate migrated native packages. FBX import alignment is separate.
- Measure your skeleton's reference pose (`Skeleton.get_reference_pose()` and
  `AnimPose.get_bone_pose(name, AnimPoseSpaces.WORLD)` in stock UE Python, observed). The source skeleton:
  hand_l (33.80, 3.83, 90.57), hand_r (-33.80, 3.83, 90.57), foot_l (15.26, -4.42, 9.44), ball_l (15.80, 9.35, 3.14) cm
  -> anatomical forward +Y, left +X. Yaw -90 maps that to forward +X.
- Two contexts in the source (both observed):

| Context | Yaw on the root's direct children |
|---|---|
| Standalone CBP placed in a level (review levels, previews) | -90 |
| CBP spawned by a Guard NPC definition with an FN -> custom retargeter | 0 (in-session A/B: at 0 the NPC faced the player; at -90 it turned away) |

  Do not assume these numbers carry to another skeleton or retargeter: measure, then confirm in a session.
- Apply rule: every direct child of the CBP root has zero translation, unit scale, no socket; all identity or all the same
  yaw. Mixed or unfamiliar transforms block for review. Nested cloth/accessories inherit the rotation once; never change
  their local offsets. Make the correction idempotent (an already-corrected CBP gets no second rotation).
- Python: construct `unreal.Rotator(pitch=..., yaw=..., roll=...)` with named arguments.
- Verse/Unreal boundary: use the proper conversion APIs for vectors/rotations/transforms between Unreal XYZ and Verse
  LUF types; never copy Euler components or guess signs.
- Sources differ: one head generator's web export faced -Y and its API output +X (observed for that tool). Check each.

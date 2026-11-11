---
name: uefn-character-import
description: Bring a custom humanoid character into UEFN so it animates as an NPC on Fortnite motion. Covers which skeletons exist (Fortnite player, Character Device mannequin, your own shared deformation skeleton) and how to stay compatible with them, head and body scale, bone names and the forward-axis/facing fix, the Character Blueprint (CBP) that the NPC renders, the NPC character definition (Guard spawn modifier, IK retargeter, behaviour, mesh, inventory) and the spawner devices that use it, migrating or re-delivering from a stock Unreal project, and what counts as proof in a session. Use it before importing or rigging a character for UEFN, before building or replacing a CBP or NPC definition, and when a spawned NPC faces sideways, stands frozen, glides with no pose, is invisible on clients, or spawns as a default body with no behaviour.
---

# uefn-character-import

Generic playbook, distilled from one studio's production pipeline that shipped about 80 custom NPCs.
Facts marked **(observed)** were measured in that project's UEFN; **(verify)** means it may be that
project's convention or a version-specific behaviour, so check it in your editor before relying on it.
Names like `SK_<Name>`, `CBP_<Name>`, `NPC_Def_<Name>`, `<Project>` are placeholders.

## Scope

Covers: skeleton choice, scale, bone naming, facing, CBP structure, NPC definition, spawner binding,
migration / re-delivery, verification. Elsewhere (do not repeat them here):

| Need | Skill |
|---|---|
| Asset prefixes, folders, `MI_ -> MM_ -> M_` stack | `get_skill('uefn-asset-org')` |
| Master materials, MI trees, transparency, texture import settings | `get_skill('uefn-materials')` |
| NPC Spawner Verse (explicit `Spawn()`, confirm, retry, fallback), Guard Spawner known issues | `get_skill('uefn-level-scripting')` |
| IK-retarget / animation / Blender-import iteration loop, native placement probes | `get_skill('uefn-production-loops')` |
| "Missing Verse classes" / stale placed devices after a class change, Verse compile traps | `get_skill('uefn-verse-pitfalls')` |
| Playtest evidence, frame review | `get_skill('uefn-playtesting')` |
| Memory calculation / staging size | `get_skill('uefn-performance-audit')` |

Deeper detail: [skeleton, scale, orientation](references/skeleton-scale-orientation.md),
[CBP and NPC definition](references/cbp-npc-definition.md),
[delivery, re-delivery and proof](references/delivery-and-proof.md).

## Pipeline

1. **Pick the skeleton contract first.** Bind every body, garment, hair and LOD to ONE shared Skeleton
   asset that is the Fortnite mannequin hierarchy plus (optionally) additive leaf bones. Never a Skeleton per
   character, outfit or LOD. Resolve it by package path, never by name.
2. **Author in the DCC at Fortnite scale** (centimetres in Unreal). Scale and seat the head before building
   the neck. Armature object named exactly `root`; material slot names exact (no `.001` suffixes).
3. **Import** onto the shared skeleton (never "Create Skeleton", never update the shared reference pose).
   Record the FBX Up/Forward options you used. Keep imported normals if you authored them.
4. **Materials:** bind each slot by role/name, not index; follow `uefn-materials`. No Custom HLSL,
   no `/Engine/` references in anything the character ships.
5. **Assemble the CBP** (plain Actor Blueprint) with the mesh components, cloth and accessories parented to the
   rendered body, no construction/event graphs, and the facing correction on the components (not the skeleton).
6. **Create the NPC definition** by duplicating a definition that already works, then bind the CBP class,
   an IK retargeter whose target rig is on YOUR skeleton, the behaviour, the mesh, and the inventory.
7. **UEFN-side pass** on every delivery AND re-delivery: tick option on the driver mesh, facing readback,
   retargeter readback, illegal-override flags, PRIVATE on new packages (verify), Launch Session validation log.
8. **Bind spawners** to a saved definition; refresh placed spawners that preview the old CBP.
9. **Prove it in a session** (section "Verification"). A saved asset or a clean compile is not delivery.

## Skeleton, scale and orientation facts

**Native skeletons UEFN ships (observed; engine content, never copy or overwrite them):**

| Role | Package | Physical bones |
|---|---|---|
| Character Device / native mannequin | `/Game/Creative/Devices/Mannequin/Meshes/CP_Device_Mannequin_Skeleton` | 88 |
| Fortnite player (male and female) | `/Game/Characters/Player/Male/Male_Avg_Base/Fortnite_M_Avg_Player_Skeleton` | 280 + 30 virtual |

- A practical default: your skeleton = the Device 88 hierarchy, unchanged parents and rest transforms, plus any
  extra leaf bones you need (the source studio added 7 weighted secondary/jiggle leaves for 95). The full player
  superset (+extras = 287 there) is optional and not free; do not inflate every mesh to it.
- Added bones must never change a native bone's parent or rest transform. Compare named hierarchy and reference
  pose, not bone counts. Compatibility is not retargeting and does not fix a different rest pose.
- A mesh may weight fewer bones than the skeleton has, but its weighted bones must match by name and hierarchy.
  Optimise distant LODs with mesh LOD "Bones to Remove", not with a second, pruned Skeleton asset.
- FName comparison is case-insensitive: native `Root` / `Spine_01` vs DCC `root` / `spine_01` are the same bone.
- One project had two different assets both named `FN_Mannequin_Skeleton` (an imported copy and a
  `/Game/UEFN/Mannequin/` copy). A name-based scan planned both into one destination. Resolve by path.
- Studio budget: at most 4 skin influences per vertex on every mesh of the character (verify against your target).

**Scale (observed):** Fortnite heads measured about 157-189 mm wide x 179-195 mm deep (female) and
192 x 195 mm (male). Custom heads 10-20 % larger read as wrong next to Fortnite characters. Fix scale with a
similarity transform (uniform); a per-axis stretch distorts the face. "NPC scale in game doesn't work" was
observed for this route; a bigger NPC needs a genuinely scaled skeleton with its own retargeter (untried there)
or a normal-size NPC inside an attached prop shell.

**Orientation:**
- Epic's Left-Up-Forward (LUF) display: Forward = old +X, Left = -Y, Up = +Z. It does not rotate already-imported
  or migrated native packages. FBX Up/Forward alignment at import is a separate setting.
- Measure the actual skeleton: the source project's reference pose faced **+Y with the left hand at +X**
  (hand_l x = +33.8 cm). A standalone placed actor of that skeleton faces +X only with yaw -90 on its mesh
  components; the same CBP spawned through an NPC definition + retargeter faced the player at yaw **0**
  (A/B in a session). Facing depends on context: measure, then verify in a session. Details in the reference.
- Rotate only the direct children of the CBP root, all together, once. Never rotate skeleton bones, the rest
  pose, or only the visible mesh, and never stack a second correction on an aligned asset.
- Unreal Python `Rotator(...)` positional order is not the displayed order: one run set pitch instead of yaw.
  Use named `pitch=`, `yaw=`, `roll=`. Do not copy Unreal rotator values into Verse LUF fields.
- Generated/scanned head exports arrive in varying forward axes (one tool's web export faced -Y, its API output +X).
  Check every source before applying a fixed rotation.

## CBP, NPC definition and devices

**CBP shape that worked in UEFN (observed; one option, details in the reference):**
- Plain `Actor` Blueprint (not a Pawn), root SceneComponent.
- A **hidden driver** `SkeletalMeshComponent` (single-node animation) that receives the retargeted Fortnite pose.
- The **visible body** on the same mesh. The studio used a ControlRigComponent to copy driver -> body for jiggle;
  without secondary motion the driver itself can be the visible mesh (verify).
- Cloth (`ChaosClothComponent`) and skinned accessories parented to the rendered body with
  `use_attached_parent_as_pose_component` = true. Rigid accessories are static meshes on bones/sockets, NoCollision.
- No AnimBP class, no Leader Pose (`SetLeaderPoseComponent`), no UserConstructionScript / EventGraph nodes.

**NPC definition (Guard type, observed):** the `CharacterModifier_GuardSpawn` carries the `CharacterBlueprint`
(the generated class, `CBP_<Name>_C`) and an `IKRetargeter`. The hidden Fortnite pawn animates, the retargeter maps
its pose onto your driver mesh. Also set: behaviour script (an instance of your Verse NPC behaviour class), the
definition's skeletal mesh = the body the CBP renders, and exactly one EMPTY `CharacterModifier_GuardInventory_C`
(no inventory modifier = the Guard preset loadout). Create new definitions by duplicating a working one.

**Devices:** every spawner that receives a definition at runtime (Verse `SetNPCCharacterDefinition`) still needs a
saved definition of the same type on the device. Placed spawners with a preview child actor hard-reference the old
CBP class: re-set the definition and re-save them after a CBP replacement.
Spawn-reliability patterns are in `uefn-level-scripting`.

## Verification (what counts as proof)

Static checks (necessary, not sufficient): skeleton package path on every mesh, bone names/hierarchy, max
influences, slot names, driver tick option, facing yaw readback, retargeter readback, inventory modifier count,
a closure walk from the NPC definition with 0 missing packages, Launch Session validation log with 0
`UEFNValidation: Error:` lines, all read in a **fresh editor process**.

Runtime proof, in a launched session, on a **client frame** (server log is not visibility proof):
1. The NPC spawns with your body (not a default body) and its behaviour runs.
2. It faces the player at spawn and while talking/looking.
3. Idle breathing starts at once; walking moves legs and arms (no gliding, no whole-body rotation).
4. Cloth, hair and accessories follow; anything attached to something else (a seat, a vehicle, furniture) is shown
   in place, front and side, before it is called done.

Symptom map: 90 deg off = facing; frozen pose that turns as a whole = driver tick option; no pose at all on a custom
skeleton = retargeter target rig; body invisible on clients = animation preset clips on another skeleton; default
body with no behaviour = spawner has no saved definition.

## Pitfalls (symptom -> cause -> fix)

1. **NPC stands in one frozen pose and rotates as a whole** -> UEFN gives a component tick option that is not
   serialized in the package its own default, `OnlyTickPoseWhenRendered`; a hidden driver then never updates. Stock UE's
   class default `AlwaysTickPoseAndRefreshBones` is not written on save, so a migrated package cannot carry it ->
   set the driver to `AlwaysTickPoseAndRefreshBones` (body `AlwaysTickPose` or the same) **inside UEFN**, save, read
   back. Repeat on every re-delivery.
2. **Walking NPCs freeze / glide, no pose reaches the body** -> retargeter's target rig is on the Creative mannequin
   skeleton, not yours -> an IK retargeter from the Fortnite source rig to an IK Rig on your skeleton.
3. **Body faces 90 deg away** -> facing correction for a placed actor applied to the NPC shell (or missing) ->
   measure, apply one coherent yaw on the root's direct children, verify in session.
4. **Default-looking pawns with no behaviour ("no brain"), although Verse SetNPCCharacterDefinition reports success** ->
   the spawner's own saved definition is null -> bind one saved definition of the same type; runtime look swaps then work.
   Check the spawner's saved properties before chasing timing theories.
5. **NPC has a brain and deals damage but is invisible on clients** -> the definition's animation preset uses clips on a
   different skeleton (e.g. a zombie preset on `SKEL_Zombie`) -> movement that retargets from the Fortnite character
   (`RetargetFromFortniteCharacter`, verify the label) with your retargeter, or clips on your skeleton.
6. **Head/mesh silently missing after import; an extra bone `root_002`** -> Blender suffixed the armature object
   (`root.002`) because the name was taken; UE imported it as a bone the skeleton lacks; a Mutable (Customizable Object) build discarded the mesh
   with only a warning -> claim names before export and assert them on an FBX read-back. Same for material slots
   (`Body.002` left a section with no material).
7. **Launch Session validator reports the CBP** -> `DisablePostProcessBlueprint` = True on SCS SkeletalMesh templates
   (a constructor set it on head parts) -> set False on every skeletal template, read back, also fix the source so
   the next migration does not bring it back.
8. **Validation errors on shipped materials** -> Custom HLSL nodes, or an `/Engine/` reference such as
   `/Engine/EngineMaterials/DefaultPhysicalMaterial` on an MI -> remove/replace; follow `uefn-materials`.
9. **Placed NPCs still show the old character after replacement** -> spawner preview child actors cache the old CBP
   class -> re-set the definition on each placed spawner and re-save those actors.
10. **Adding a Verse `@editable` broke placed devices / saved definitions** -> class redefinition stales placed
    instances -> on classes with saved definitions add plain fields with defaults and `<override>` them in
    subclasses; see `uefn-verse-pitfalls`.
11. **A "fix" repeated on re-delivery reappears** -> it was applied only in UEFN while the source package still has
    the bad value -> fix at the source and re-run the UEFN-side pass every time.
12. **Skeleton assignment fails from Python** -> `SkeletalMesh.skeleton` is read-only in UEFN Python (observed) ->
    Content Browser right-click > Skeleton > Assign Skeleton (pick the verified shared skeleton), or the reflected
    native `mesh.call_method('SetSkeleton', (skel,))` (observed; verify on your version). Never accept
    "Create Skeleton" on a skeleton-less mesh. Never live-reload skeletal meshes.
13. **A side copy breaks references or collides** -> re-delivering under a new name or folder -> replace in place at
    the same package path so every referencer keeps resolving (re-import or migrate over the owned package).

More re-delivery traps (stale cloth assets, FBX re-triangulation, rename fallout, blanket saves, editor close) are in
[delivery-and-proof](references/delivery-and-proof.md).

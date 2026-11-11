# CBP, NPC definition and devices (detail)

Part of `uefn-character-import`. (observed) = worked in the source project's UEFN; (verify) = check yourself.

## 1. CBP structure (one option that passed UEFN validation and animated)

| Part | Setting |
|---|---|
| Blueprint | Plain `Actor` parent (checked with `unreal.BlueprintEditorLibrary.get_blueprint_parent_class(bp)`; the Blueprint `parent_class` property is not exposed). Not a Pawn |
| Root | SceneComponent (the source named it `CharacterMotionRoot`). Only structural children directly under it |
| Driver | `SkeletalMeshComponent`, hidden (`visible` false, `hidden_in_game` true), single-node animation, the body SK. Receives the retargeted pose |
| Rendered body | Visible `SkeletalMeshComponent` on the same SK. Override materials go here. Single-node, or AnimationBlueprint mode with NO AnimBP class (the ControlRigComponent creates its instance at runtime, observed) |
| Secondary motion (optional) | One ControlRigComponent mapping every bone driver -> rendered body (BONE, world space, weight 1); update on tick, reset transform before tick, lazy evaluation off |
| Cloth / skinned parts | `ChaosClothComponent` children of the rendered body, `use_attached_parent_as_pose_component` = true; simulate only pieces that need it |
| Rigid accessories | StaticMeshComponents on bones/sockets, NoCollision; hair and head accessories on `head` |
| Graphs | UserConstructionScript and EventGraph removed, then compile and save |

Without secondary motion a simpler CBP (one visible SkeletalMeshComponent that receives the pose) may work (verify);
the tick-option rule below then applies to that component.

### Tick options (observed, critical)

- `VisibilityBasedAnimTickOption`: driver `AlwaysTickPoseAndRefreshBones`; rendered body `AlwaysTickPose` or
  `AlwaysTickPoseAndRefreshBones`. Any `OnlyTick*` value is forbidden on both.
- Stock UE 5.8 class default is `AlwaysTickPoseAndRefreshBones`, so a stock save does not serialize it. UEFN's default
  for an unserialized value is `OnlyTickPoseWhenRendered`. A hidden driver that ticks only when rendered never updates,
  so the body shows one static pose. Set the value in UEFN and save there; UEFN writes it because it differs from UEFN's
  default. A byte check: the CBP's name map then contains
  `EVisibilityBasedAnimTickOption::AlwaysTickPoseAndRefreshBones`.

### UEFN validation rules seen in practice

| Rule | Status |
|---|---|
| No AnimBP class on any component or in the closure | custom AnimBPs failed UEFN validation (observed) |
| No Leader Pose component / `SetLeaderPose*` | not available; use cloth pose-follow instead (observed) |
| No `MaterialExpressionCustom` (Custom HLSL) in any reached material/function | observed |
| No `/Engine/` package references in owned packages | `DefaultPhysicalMaterial` on an MI was an error (observed) |
| `DisablePostProcessBlueprint` False on every SCS SkeletalMesh template | True was reported by the Launch Session validator (observed) |
| Package paths <= 150 characters | studio gate; a 155-character zombie CBP path failed it (verify UEFN's real limit) |
| Power-of-two textures | studio gate (verify) |
| No Dataflow / World / Level / external actors in the shipped closure | studio gate; cloth assets must have runtime Dataflow detached (verify) |

Read validation from the Launch Session editor log (`UEFNValidation: Error:` lines). The source avoided running
`check_validation` through an MCP relay because it froze/crashed the editor (observed there; see
`uefn-editor-dialogs` for modal handling).

## 2. NPC character definition (Guard type, observed)

| Field | Value |
|---|---|
| `CharacterModifier_GuardSpawn.CharacterBlueprint` | the generated class `CBP_<Name>_C` |
| `CharacterModifier_GuardSpawn.IKRetargeter` | a retargeter from the Fortnite source rig to an IK Rig on YOUR skeleton |
| Behaviour script | an instance of your Verse NPC behaviour class (compile first so the class exists) |
| `skeletal_mesh` | the body the CBP renders (not an unrelated heavy body: pointing at a separate full body cost ~183 MB of staging in the source) |
| Inventory | exactly one EMPTY `CharacterModifier_GuardInventory_C`; no modifier at all = the Guard preset loadout |
| Access | PRIVATE asset access specifier (verify for your publishing setup) |

- Create a new definition by duplicating one that already spawns and animates
  (`unreal.EditorAssetLibrary.duplicate_asset(src, dst)`), then change only the fields above. Read every field back.
- A tool that "fixes" inventory by removing the modifier changes the loadout; never run it on a definition whose
  inventory holds items you want.
- The legacy Custom-type route (animation preset + template) was retired in the source because its helper wrote the
  wrong facing and saved the CBP before refusing; if you use Custom type, the animation preset's clips must be on the
  body's skeleton or the body does not render on clients (observed).
- One definition per character is simpler than a healthy/zombie pair; the source switched to changing the look in
  place with material parameters (one CBP, one definition).
- Setting PRIVATE from Python in the source: `unreal.TechArtToolsBPLibrary.set_asset_access_specifier(asset,
  unreal.AssetAccessSpecifierType.PRIVATE)` (observed in that editor; verify it exists in yours). An added asset without
  it blocked the next private upload at "Make Assets Private" (observed).

## 3. Verse behaviour classes with saved definitions

- Do not add a new `@editable` to an NPC behaviour class that saved definitions or placed devices already use: class
  redefinition stales placed instances (Script null after reload, observed). Put tunables in plain `<public>` fields with
  defaults and `<override>` them in subclasses. A `var` cannot be overridden: copy a plain field into it at start.
- Behaviours should not hold device references; let placed devices register themselves and query through an interface.
- More in `uefn-verse-pitfalls` and `uefn-verse-naming`.

## 4. Spawner devices

- Any spawner driven at runtime by Verse `SetNPCCharacterDefinition` still needs a saved definition of the same type on
  the device. With a null saved definition, the call "succeeded" but every NPC spawned as a default body with no
  behaviour (observed). Read the spawner's saved properties first when NPCs have no behaviour or default looks.
- Placed Character/NPC spawners with a preview ChildActorComponent hard-reference the old CBP class after a CBP
  replacement: re-set the definition on each placed spawner and re-save those actors. In-place replacement (same
  package path) with no previewers needs no refresh.
- Progression-critical spawns: explicit `Spawn()`, confirm `SpawnedEvent`, retry, fallback: `uefn-level-scripting`.
- A test harness device with one button per character spawner was the fastest repeatable proof (spawn, talk, walk).
- The source's Launch Session refused to stage above ~2 GiB of NPC content (79 definitions staged 1.95 GB; verify);
  bind spawn-test spawners in batches if you hit it.

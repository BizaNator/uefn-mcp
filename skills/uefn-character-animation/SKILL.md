---
name: uefn-character-animation
description: Author and deliver character animation for UEFN. Covers keyed or procedural clips in Blender on a Fortnite-compatible mannequin skeleton, FBX export and import settings (frame rate, root motion, axes, scale), skeleton compatibility versus IK retargeting, the bone compression UEFN accepts, playing clips on players and NPCs from Verse (play_animation_controller, UpperBody layer), item and prefab animation fields, cloth and jiggle that must follow an animated body (ChaosCloth follower, ControlRigComponent, tick options), verification, and pitfalls in symptom, cause, fix form. Use it before authoring a new clip, importing animation, wiring an animation into Verse or a prefab, or when an NPC stands frozen, faces sideways, glides, or its clothes do not follow.
---

# UEFN character animation

Field-tested rules from a production island's item-use clips, NPC delivery and body-jiggle work. Names like
`A_<Name>` and `CBP_<Name>` are **examples**. Anything marked "(verify)" was observed on one project or build, so
check it against the current editor and Epic docs before you rely on it.

Related hosted skills (this page does not repeat them):
- `get_skill('uefn-production-loops')`: the inspect, change, compare loop for animation and IK retargeting, and the evidence each claim needs.
- `get_skill('epic-valkyrie-mcp')`: Epic's 43.00 IK Retargeter and Sequencer toolsets. Take tool names from the live list only.
- `get_skill('uefn-verse-pitfalls')`: Verse Skeletal Animation (`PlaySkeletalAnimation`) is Experimental and frozen. Do not build on it.
- `get_skill('uefn-level-scripting')`: `animated_mesh_device` `Play` / `Pause` / `PlayReverse` for a placed prop.
- `get_skill('uefn-held-items')` and `get_skill('uefn-itemization')`: the item prefab that plays a use clip.
- `get_skill('uefn-scene-graph-kits')`: keyframed transform motion (not skeletal).

## 1. Scope and choosing a skeleton

- Three skeletons matter. (1) The Fortnite Device/Character-device mannequin. (2) The Fortnite player skeleton. (3) Your
  own studio deformation skeleton, if you have one. Measured on one build: the Device skeleton has 88 physical bones, and
  the player has 280 physical plus 30 virtual (verify on your build). Never overwrite or copy Fortnite's own skeleton
  assets into your project under their names.
- **Compatibility is not retargeting.** A skeleton that keeps the native bone names, parents and reference transforms
  can play native clips directly. Different proportions or a different rest pose need an IK Retargeter. Adding bones
  (for example jiggle leaves) is fine only when every existing native bone keeps its name, parent and rest transform.
- One shared Skeleton asset per character family. Do not create a private skeleton per mesh or per LOD. A mesh may have
  fewer physical bones than the skeleton, but its weighted bones must match by **name and hierarchy**, never by index.
- Clips authored on a skeleton compatible with the player skeleton were observed to play on players too (verify on yours).

## 2. Authoring in Blender

- Author on the real target armature. Export the target skeleton and a base pose (for example the idle) from Unreal to
  FBX, import that into Blender, and key on that armature. Never rebuild the rig by hand.
- Keep the armature **object** named `root`. It becomes the root bone on export, so assert the name in your build script.
- Procedural clips work well as data plus a solver: a spec file of timed targets (hand position relative to the mouth,
  palm or finger direction, elbow pole, per-bone rotation offsets), evaluated with your own FK and analytic two-bone IK,
  then keyed on **every bone, every frame**. A clip that blends back to its base pose should key frame 0 and the last
  frame exactly on the base pose. Then an UpperBody blend in and out is clean.
- Keep the pelvis, legs and root on the base pose, with root motion off, for any clip played on the UpperBody layer.
- Measure the base pose's elbow pole. Never guess it. A guessed pole flares the elbow on every transition.
- Interpolate the **whole hand frame** (quaternion slerp). Do not interpolate finger and palm vectors separately: that
  passes through odd poses (fingers pointing sideways), and a straight hip-to-mouth path goes through the chest. Route
  through a waypoint (elbow at the side, forearm up).
- Held items: Epic's torch/held-item convention is grip at the mesh origin, long axis along mesh +Z, attached to the
  `weapon_r` socket bone (verify for your item template). `weapon_r` sits near the wrist. The fist extends about 8-10 cm
  past it, so aim the **item** axis at the target (mouth, enemy) and place the grip short of the target, not at it.
- Proof renders: drive a mannequin mesh with the clip's local bone transforms (what Unreal does on a compatible
  skeleton). Do not copy world rotations. Render sheets from more than one view (three-quarter, side, top).

## 3. Export from Blender

Exact operator settings are in `references/fbx-roundtrip-settings.md`. The essentials:
- **Set the scene frame rate right before export.** Every FBX import into Blender resets the scene rate to that file's
  rate (a mannequin FBX set 25 fps). A 2.0 s clip then exported as 2.4 s. Set `render.fps` and `fps_base = 1.0` in the
  export function, not once at startup.
- Armature only, `add_leaf_bones=False`, bake all bones with force start/end keying, step 1, simplify 0, no NLA or
  all-actions baking. Unit scale 1 with `FBX_SCALE_NONE`.
- **Round-trip gate**: re-export the base pose alone as a control clip, import it onto the target skeleton without saving,
  and compare bone poses and length with the original. One pipeline measured 0.0005 cm / 0.003 deg. Fail at
  0.01 cm / 0.01 deg or any length error. Rerun the gate after any change to export or import options.

## 4. Import into Unreal / UEFN

- Import as animation only, onto the existing skeleton: no mesh, no materials, no textures, type detection off.
  Use the exported time range and the file's own sample rate (not the default rate). Keep `remove_redundant_keys` off
  when you need a byte-exact round trip.
- Set root motion explicitly after import (`enable_root_motion`, `force_root_lock`) to what the playback context needs.
- Import with `save=False`, fix compression (section 6), then save that one asset.
- **Reimport in place grows the package** (about 30% observed). For a clip nothing references yet, delete and import
  clean. Once a prefab or level references it, reimport in place and accept the size.
- Do not export an AnimSequence with a preview mesh or material baking under a null-RHI/headless editor. It crashed
  in CPU skinning (verify on your engine version).
- New project assets in UEFN should be PRIVATE unless something outside the module must reach them. After overwriting a
  file on disk, re-apply the access specifier, save and validate.
- Moving clips between projects: a migrate only remaps references to packages **inside** the migrated set. Include the
  skeleton in the set (skip on conflict, leave the destination copy untouched), then byte-check that no reference to the
  old project path remains. A dangling skeleton reference in UEFN is a broken clip.

## 5. Retargeting

- NPCs that use a custom body: the NPC definition's spawn modifier carries an **IK Retargeter** from the Fortnite source
  rig to an IK Rig on your target skeleton. The hidden Fortnite pawn animates and the retargeter poses your mesh.
- The retargeter's **target** IK Rig must be on the skeleton your rendered body actually binds. A retargeter whose target
  is the Creative mannequin skeleton gave no pose at all on a custom-skeleton body ("walking NPCs froze").
- Some editor paths clear the retargeter (changing the movement route, a generic NPC-configure helper). Read it back after
  every NPC edit.
- Thin sources: how to build the IK Rig chains and the retarget pose was not documented. See section 11.

## 6. Compression (upload blocker)

- Use the engine's built-in default bone compression (`/Engine/Animation/DefaultAnimBoneCompressionSettings`) and default
  curve compression. **UEFN rejects ACL compression** (`/ACLPlugin/ACLAnimBoneCompressionSettings`). Stock UE 5.8 import
  defaulted to ACL in one pipeline, and a reused marketplace clip carried it into upload validation.
- FBX does not carry compression settings. Every importer, every project, must apply the rule before the first save.
- Assigning the setting is not enough to recompress. In one pipeline, `AnimationLibrary.set_bone_compression_settings`
  alone did not refresh the compressed data. Fire a property-change notification (edit the property through the editor
  property API) so Unreal invalidates and rebuilds it (verify).
- Validate every clip a prefab or device references before you wire it, not after the upload fails.

## 7. Playing clips in UEFN

- Verse (43.00 digest): `using { /Fortnite.com/Animation/PlayAnimation }`, then
  `if (Controller := Char.GetPlayAnimationController[]) { Instance := Controller.Play(Anim, ?Layer := play_animation_layer.UpperBody) }`.
  `Play` also takes `?PlayRate`, `?PlayCount`, `?StartPositionSeconds`, `?BlendInTime`, `?BlendOutTime`, and returns a
  `play_animation_instance` (`Stop`, `Await`, `CompletedEvent`, `InterruptedEvent`). `PlayAndAwait` is the suspending form.
  Layers: `FullBody`, `UpperBody`. Confirm with `get_verse_symbol` before shipping.
- A long ambient clip can stand in for a missing one: play a **segment** with `?StartPositionSeconds` and stop it after a
  duration. Find the segment by sampling bone poses (for example hand-to-head distance) in editor Python.
- Prefab or component `@editable ?animation_sequence` fields (verify for your build):
  - Never create the asset wrapper with Python `new_object`. That wrapper is a private object, and placed copies made the
    level refuse to save ("Illegal reference to private object").
  - Pointing the field at the module's public asset wrapper saved and read back in the editor, but **resolved to nothing in
    a session**: the clips silently did not play. The fix that worked: store a name token on the prefab and resolve it to
    the asset in Verse code that references the asset directly.
  - Prove playback by a runtime log line (`<item> playing <clip>`), never by an editor readback.
- NPC locomotion: the native animation preset fills idle, forward, back, left and right. The clips are in place, so a nav
  speed that does not match the stride slides. Fill every slot with a compatible clip. Do not reuse the forward clip for
  every direction to pass a check.
- Placed props: `animated_mesh_device` (see `uefn-level-scripting`). Cinematics: Sequencer plus the Cinematic Sequence device.

## 8. Cloth, followers and secondary motion on an animated character

UEFN has **no Blueprint scripting and no AnimBP graph**. Custom post-process AnimBPs were rejected by UEFN validation
(restricted AnimGraph and EventGraph content). `SetLeaderPoseComponent` is Blueprint-only, so Leader Pose cannot be set.
What worked on a data-only character Blueprint (plain Actor, construction script and event graph removed):

- **Followers**: a `ChaosClothComponent` with `use_attached_parent_as_pose_component` = true, attached under the visible
  body. With simulation off it is a cheap skinned follower (about 2.4 µs per tick measured, verify). Writing
  `leader_pose_component` as template data does **not** work: at runtime it points at the class template, not the instance.
- **Rigid parts** (hats, glasses, single-bone hair): attach to the animated bone or socket with a recorded offset, or author
  the mesh in bone space. Do not combine rigid socket motion with leader/follower motion on the same part.
- **Driver + rig + rendered body**: a hidden animation-driver SkeletalMesh, a ControlRigComponent that maps every bone from
  the driver to the visible body in world space (input and output rows for all bones, weight 1), and the visible body.
  Map **all** bones. Mapping only the jiggle bones loses the locomotion pose. Rig flags that worked: update on tick on,
  reset transform before tick on, lazy evaluation off. Cost: about 100-120 µs per NPC measured (verify).
- **Tick options**: the hidden driver must be `AlwaysTickPoseAndRefreshBones`, and the visible body `AlwaysTickPose` or
  `AlwaysTickPoseAndRefreshBones`. UEFN applied its own default (`OnlyTickPoseWhenRendered`) to a value the package did not
  serialize, so the driver of a hidden mesh never updated. Set the value in UEFN and save it there.
- **Jiggle**: translational springs on dedicated weighted leaf bones (one spring per leaf, offset clamped to a max cm, then
  written back as a translation). The visible body must carry those leaves **with weights**. On a body without them the rig
  still runs and nothing moves. Unweighted bones deform nothing. No collision, no morphs, no teleport reset: a respawn
  reinitializes it. Curve forwarding through this component route was not established.
- **Cloth assets and skeleton mismatch** (the "leader-pose skeleton mismatch" failure class):
  - A ChaosClothAsset ships the reference skeletal mesh named in its cloth collection, and the cook takes it.
  - Merging inputs keeps the **superset** skeleton. A reference with fewer bones cannot stand in for a garment with more.
  - Two skeletons with the same bone names but different leaf rest positions counted as **incompatible**, and the merge
    **silently dropped the render data** (CAs came out near-empty).
  - Fix: one reference skeleton per character or body type. Check that every built CA has render data and a material slot.
- A cloth asset is **derived**. Changing the source garment or body SK does not update it. Rebuild every CA built from a
  changed SK, assert the rebuilt package is the one the Blueprint references, and submit any helper asset the build created
  (such as a new reference skeleton) in the same change.
- LOD bone reduction: use `Bones to Remove` on mesh LODs with the same Skeleton asset. Keep every bone a mapping, spring,
  attachment or cloth needs, or disable that work at the reduced LOD.
- Facing: measure the skeleton's forward axis from the reference pose. Rotate the direct children of the motion root
  together (driver, rig, body), never only the visible mesh, and never the skeleton rest pose. The correct yaw can differ
  between a standalone placed Blueprint and the same Blueprint spawned by an NPC definition, so test each context.

## 9. Verification

1. Spec gates in Blender before export: first/last frame equal to the base pose, lower body still, IK reachable, contact
   distances (hand or item to target) within tolerance, no forward lean beyond a threshold.
2. FBX round-trip gate (section 3).
3. Import receipt: length, skeleton path, bone and curve compression paths, root-motion flag, per clip.
4. UEFN validation on the exact clips and the assets that reference them (0 invalid).
5. Session witness: a runtime log line for the play call, then eyes on the player or NPC. For NPCs: idle at spawn,
   walking with leg and arm motion, facing the player, clothes following. Editor readback and a populated animation
   picker are not proof of runtime motion.

## 10. Pitfalls (symptom → cause → fix)

| Symptom | Cause | Fix |
|---|---|---|
| Clip imports 20% longer or shorter | Blender scene fps reset by an FBX import | Set fps in the export function; round-trip gate |
| Upload validation rejects a clip | ACL bone compression | Default engine compression with a property-change refresh |
| Clip shows a skeleton error after migrate | Skeleton outside the migrated set, old path kept | Include the skeleton, skip conflict, byte-check refs |
| NPC frozen in one pose, rotates as a whole | Hidden driver ticks only when rendered | Driver `AlwaysTickPoseAndRefreshBones`, saved in UEFN |
| NPC has no pose at all on a custom skeleton | Retargeter targets the wrong skeleton, or was cleared | Retargeter whose target IK Rig is on the body's skeleton; read it back |
| NPC body faces 90 degrees off | Facing yaw for the wrong context | Measure, rotate the motion-root children together |
| NPC slides while walking | In-place clip stride vs nav speed | Matching clips or play rate; check in level |
| Jiggle rig runs, nothing moves | Body lacks the weighted leaf bones | Re-export body with the leaves and weights |
| Some bones off by a few cm on a follower | Rig maps bones the driver/body lacks | Map only bones both sides have |
| Garment crumpled after a body/mesh change | Stale cloth asset built from the old SK | Rebuild derived CAs in the same change |
| Garment CA near-empty, renders nothing | Incompatible reference skeletons, render data dropped | One reference skeleton per character/type; check CA render data |
| Prefab clip field set, nothing plays in session | Asset wrapper empty at runtime | Resolve the clip in Verse from a token; prove with a log line |
| Level refuses to save after wiring a clip | Private wrapper object from `new_object` | Use an editor-made or public reference, never `new_object` |
| Held item sticks out sideways during "eat" | Hand aimed, item axis not | Aim the item's +Z axis at the target, gate on item tip distance |
| Elbow flares on transitions | Guessed IK pole | Measure the base pose's pole |
| Package grows each reimport | Reimport-in-place overhead | Delete and import clean while unreferenced |

## 11. Known gaps (sources were thin; verify against Epic docs)

- **Retargeting**: IK Rig chain setup, retarget pose, root and pelvis settings, and the 43.00 IK Retargeter toolset calls
  were not documented by the sources. Only "which target rig the NPC definition needs" was field-proven.
- **Montages, notifies, additive clips, blend spaces**: not used. UEFN playback here is AnimSequence through
  `play_animation_controller`, the NPC animation preset, `animated_mesh_device`, or Sequencer.
- **Root motion in UEFN**: all clips here had root motion off. Root-motion clip behaviour on players or NPCs is unverified.
- **Compression tuning** (error thresholds, curve codecs, size per clip): only "default, not ACL" is proven.
- **Facial and curve animation**: morph targets had no runtime driver on these NPCs, and curves through the
  ControlRigComponent route were not established.
- **Upper-body blend on a live player** (the Fortnite player mesh, the blend weights) was not measured beyond "it played".

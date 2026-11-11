# Item kits and weapon templates as prefabs

Field notes from one project that built more than 200 item prefabs by script on
UEFN 42.30, with a follow-up on 43.00. Names such as `SM_ITEM_<Asset>` and
`PF_ITEM_<Asset>` are example conventions.

## Prerequisites

- The kit's mesh and icon are already in the island project, and the island Verse
  has been built since they arrived. The build generates the mesh component class
  (for example `Assets.<Folder>-SM_ITEM_<Asset>`). If the build has not run, the
  class does not exist and the spec fails.
- The editor has two endpoints open: Epic's UEFN MCP (EntityToolset) and a Python
  relay.
- Project Settings > Beta Access > Custom Items and Inventory is on
  (`get_skill('uefn-itemization')`).
- Held and weapon meshes have the pivot at the grip and the collision preset
  OverlapAll. One playtest showed that a BlockAll held mesh blocks the player
  capsule and pushes the camera. Run a read-only check of every item mesh's
  collision preset before each weapon pass.

## Spec-driven entity to prefab

1. Generator: manifest -> entity spec JSON. The spec lists the entity, its
   components, every property value, the prefab name and the prefab folder. Use the
   same component set as a known-good hand-made prefab: kit mesh, icon (texture
   wrapper), description, item component, pickup interactable. Add identity
   components only when the manifest carries an authored catalog id. Never invent
   ids or grant logic for another system's owner.
2. Author script: `--dry-run` first, then a real run that writes a receipt. Exit 0
   means every property read back as set. Order: CreateEntity -> AddComponent /
   SetComponentProperty -> relay `create_empty_prefab` +
   `create_prefab_from_entities` -> delete the leftover level instance.
3. Speed: EntityToolset `FindEntities` walks the whole level. It took about 45 s
   each on a large level. For batches, look up and clear names with a relay
   `find_entity` / `destroy_entity`, and skip the existence check (about 5 s per
   item in that project).
4. Message fields (Name, Description, Short Description): on 42.30 no API set
   message text. Two routes worked:
   - type the text into the Details panel (computer use);
   - **(verify)** point the field from Python at a public module message object
     that the generator emits as a Verse message constant.
5. Inspect the prefab: correct folder, correct components. Keep prefabs PUBLIC if
   other modules must spawn them by class (one project's choice). Keep everything
   else PRIVATE.
6. A prefab duplicated from another item carries that item's images, texts and id.
   Reset every field from the new item's row.

**Generated Verse:** do not write one `.verse` file per item. Group generated
declarations into batch files (one project used 75 per file). The staged-file cook
cap is on `get_skill('uefn-scene-building')`. Any change that adds a `.verse` file
should state the new count.

## Weapon / held template prefab

### Template contents (measured on 42.30; recheck on yours)

| Template | Root components | Mesh | Stats |
|---|---|---|---|
| `held_item_template` | pickup, pose modifier (fire torch), `fort_held_item_component`, mesh, rarity, description, icon, item | plain `mesh_component` whose asset is a wrapper; can be repointed by script | none exposed |
| `shotgun_template` | as above + `fort_multi_trace_weapon_component` | class-bound gun mesh; replace in the Prefab Editor | Damage was per pellet (template had 12 BulletsPerShot), FireRate, MagazineCapacity, MaxRange, ReloadTime, MuzzleOffset, spread, recoil, FX, sounds |
| pistol / SMG / assault rifle | as above + `fort_trace_weapon_component` | class-bound gun mesh | as above, Damage per shot |

On 43.00, the trace component digest shows public read fields with explicit `Set*`
methods (Damage, MaxRange, FireRate, ReloadTime, MagazineCapacity, MuzzleOffset, the
audio arrays, the FX). `BulletsPerShot` exists only on the multi-trace component.
Confirm each one with `get_verse_symbol`.

### Steps

1. Script: create or reuse the prefab next to the kit, then reparent it to the
   template (`create_empty_prefab` + `reparent_blueprint`;
   `EntityPrefabFactory` has no parent-class property). Through the class default
   object, set the held mesh (held template only), icon, rarity, category, gun stats
   and muzzle. Then compile and save. The script is idempotent and has `--dry-run`.
   Rarity and category values are objects under the itemization runtime module.
   Read their exact paths from the editor. Do not type them by hand.
2. Do the manual steps in the Prefab Editor:
   - gun templates: delete the class-bound gun mesh, then `+ Component` and add the
     kit mesh;
   - fill the message fields if your route needs them.

   Save and close.
3. Verify: `CreateEntity` the prefab class. `GetComponents` must list the kit mesh
   and no template mesh. Delete the instance. Rerun the collision check, then compile.
4. Pilot first: one playtest checks the in-hand orientation, the muzzle position and
   pickup before you run any batch.

### Hand frames (one project's measured convention)

- Gun templates hold the mesh with **+Y forward, +Z up, +X left while aiming and
  firing**. The idle hand is pitched about 90 degrees from the aim hand. An idle
  screenshot or a top-down capture does not prove the frame. Prove it with a
  side-on camera while aiming and firing.
- `held_item_template` holds Epic's torch mesh upright: grip at the origin, long axis
  +Z. Roll long melee kits whose long side runs along -Y so the long axis points +Z.
  One project measured that a UE Rotator roll of +90 maps (X, Y, Z) to (X, Z, -Y).
- Items that aim (beams, horns, nozzles) are held forward on +Y, not upright.
- `MuzzleOffset` is a Verse LUF transform (Left = UE -Y). With the barrel on +Y, the
  muzzle is (Forward 0, Left -x, Up z) of the authored muzzle point. One project's
  example: (0, -39.8, 10.1).
- The FBX import-rotation option was ignored on that build. Rotate the mesh after
  import, about the grip, with Geometry Script.

### Pose modifier (43.00, verify)

`fort_item_owner_pose_modifier_component` exposes `EquippedPose` and
`SetEquippedPose(?fort_character_pose_modifier)`. The public pose types use the
`fort_character_pose_modifier_` prefix: `fire_torch`, `consumable_small`,
`consumable_large`, `flashlight`, `map`.
- **Saved default:** pick Equipped Pose on the inherited component in the Prefab
  Editor.
- **Runtime override:** query the component on the held item, then call
  `SetEquippedPose(option{...{}})`. In an offline comparison, bare arguments, direct
  field writes and new component constructors all failed.

## Traps

- EntityToolset fails with "Refusing to edit the class-default/archetype object".
  Go through the relay CDO instead.
- The gun mesh field is protected from Python. `new_object` of a component on the
  CDO hung the game thread.
- A Prefab Editor click on a multi-monitor virtual desktop misses at screenshot
  coordinates. Add the virtual-screen origin, using a DPI-aware cursor helper.
- After an incremental compile, a "Verse Validation Errors / missing Verse classes"
  dialog can name `TRASH_` objects or generated asset classes. Save nothing while it
  is up. Recompile cleanly. Treat it as real only if it persists and a placed prefab
  is missing members in a session. Do not make assets public to clear it: PRIVATE
  packages still get their class. Never press Continue on it (see
  `get_skill('uefn-editor-dialogs')`): one project saw placed devices stripped after
  Continue.
- A trace weapon given only a gun grant reported "No Ammo" on reload. Grant the
  matching stock ammo too before you judge firing.
- Test swap, holster, drop, pickup and "no fire after release" as separate
  observations. Do the same for muzzle, tracer, impact, audio and ammo use.
- `AnimPoseExtensions.get_anim_pose_at_time` on an Epic weapon montage crashed the
  editor (one project).

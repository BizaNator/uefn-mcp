# Saves, dirty state, placed Verse devices and validation (S1-S26)

Observed on one very large World Partition island (one external-actor package per placed actor, under
`__ExternalActors__`), UEFN 42.20-43.00, Perforce for revision control. The dialog rules (never Continue
or save on Verse Build/Validation Errors) and the missing-classes reload are in
`get_skill('uefn-editor-dialogs')` and `get_skill('uefn-verse-pitfalls')`; these entries add evidence and
recovery that those pages lack.

Habits these entries add up to (recommendations):

- Snapshot the dirty-package list before any compile, save or launch. Save only packages you dirtied.
  Never Save All on an editor other people use, and never clear someone else's dirty flag.
- Before saving a placed Verse device, make sure its class compiled in this editor and `Script` is not null.
- After saving anything shared, read it back against the previous revision (size, class, references).
- Restore damaged packages by copying the last good revision's bytes. Do not "repair" by re-saving.

---

### S1. Continue or save on a Verse modal empties a device

- **Symptom:** a device class failed to load at save time; the saved controller actor shrank from 33,298 B to
  18,282 B with its class default, prop references and linked devices gone. A device duplicated from it was
  saved the same way. Afterwards every fresh open of the level stopped on a
  `Failed to load verse class ... <device>` modal, and uploads were blocked.
- **Fix / avoid:** never press Continue and never save while that modal is up (hosted rule). Recover as a
  version-control fix-forward: find the last good revision by comparing file sizes in the file log, copy those
  bytes, delete broken new shells, sync, reopen. Never re-save to repair.
- **False signal:** a Python `assetForEditor` read returns NULL after a fresh load on every
  `creative_prop_asset` wrapper, healthy ones included. Check references in the native Details panel or in
  the package's asset-registry dependencies instead. Byte size plus a missing class default is the real sign.
- **Confidence:** observed once (with the false signal confirmed on a healthy device).

### S2. A stale editor strips devices and Verse references when it saves

- **Symptom:** after one person's bulk "save and push everything" change, other machines showed missing Verse
  classes on two devices. The depot copies had `Script` null and every Verse value gone.
- **Cause (observed):** that editor had not rebuilt Verse after those classes changed, and its save wrote the
  devices without class data.
- **Related cases (same mechanism):**
  - Launch Session (`CheckPackagesNeedResave`) auto-checked-out and re-saved NPC character definitions; the
    re-saves dropped their behaviour-script entries and the launch validator reported
    `Missing NPC Behavior Script`. Head bytes were fine. Repeated twice (a second time from a bulk save).
  - A local test with uncommitted Verse class edits that placed devices depend on made upload preparation
    re-save the host device stripped, so the test proved nothing.
- **Fix / avoid:** when a missing-class device appears on several machines, read the package's file log; if
  the last edit is a bulk push, restore the previous good revision and check the hash matches. Diff every
  bulk change for device actors, the main map, shared masters and NPC definitions before submit. Never submit
  launch auto-resaves of Verse-referencing assets without diffing them against head. Do runtime tests with a
  separate test-only device, not by editing classes that placed devices use.
- **Contrast:** material and material-instance re-saves caused by compile, launch or render were normal and
  safe to keep. The danger is asset types that hold Verse references.
- **Confidence:** repeated (4).

### S3. Placed devices go stale after a class change, a hot compile or a session

- **Symptom:** `Script` null on placed devices after a Verse change added an `@editable`; or after a hot
  compile touched the device's module; or `CLASS_NewerVersionExists` on devices in a long-running editor.
- **Observed rules:**
  - A class redefinition (including a new editable or new session vars) forces a re-place. Rebinding the same
    stale actors was not reliable; placing fresh devices from the compiled class was.
  - Device actors saved after a session had been launched in that editor reopened with `Script` null, even
    after a clean reopen and BuildAll. Actors saved in a freshly opened, never-launched editor persisted.
  - A hot compile nulled the live instance every time while the saved package stayed correct; a scoped reload
    in the same session still showed null and proved nothing. Only a true reopen showed the real state.
  - Testing someone else's class change in a long-lived editor staled that editor's own bound devices.
- **Fix / avoid:** batch class changes, then place devices once. Judge staleness only after a fresh open;
  replace a device only if it is still null then (otherwise each replacement makes a new actor ID that the
  next hot compile stales again). Freeze stale actors: no save or write, and check they are not dirty before
  every save batch, including periodic autosave (`editor_settings_*` in `get_skill('uefn-tool-contracts')`
  can change autosave **(verify)**). Defer redefinitions of heavily bound devices.
- **Confidence:** repeated (5).

### S4. Saving with an unsynced dependency writes a NULL reference

- **Symptom:** a large shared HISM actor's material-slot override became NULL; the effect it drove was missing
  for 20 revisions before anyone noticed.
- **Cause (observed):** the saver's machine did not have the newly added material instance synced. The editor
  dropped the reference it could not resolve and saved anyway. No error, validator clean.
- **Fix / avoid:** sync all content to head before saving shared actors (no partial syncs; reload the actor if
  loaded). After saving a big shared actor, compare its material overrides against the previous revision.
  When something "lost its material", look for a save by a machine with a stale sync.
- **Confidence:** observed once.

### S5. Auto-dirtied packages block an upload

- **Symptom:** session upload refuses while packages are dirty; some packages re-dirty on every level load,
  and you cannot check them out (exclusive locks elsewhere).
- **Fix (observed):** `unreal.EditorLoadingAndSavingUtils.set_package_dirty_flag(pkg, False)` on only those
  packages, then an exact reload of those packages: dirty count 0, no save, disk bytes unchanged. A plain
  reload is refused while a package is modified. If the launch re-dirties them, save locally only, launch,
  force-sync those files back, verify the hash, never submit them.
- **Caveat (observed):** on a shared editor, clearing dirty flags wiped another person's 114 unsaved actor
  deletes. Clear only packages you dirtied. Force-saving static mesh packages auto-dirtied the placed HISM
  actors that use them; clear only the flag on those, never save them.
- **Unknown dirty packages:** ask who owns them before any close or discard. They may be someone's live,
  unsaved work with no version-control copy. Default to keep.
- **Confidence:** repeated (3).

### S6. Launch Session saves your temporary test edits

- **Symptom:** a device editable set only for a repro (a startup command) was saved to disk and opened in the
  default changelist by Launch Session. A later upload would have shipped it. Separately, a launch saved
  native runtime damage state (`SavedHealthPct`) from a previous session into a placed building door.
- **Fix / avoid:** "set it, test, clear it, don't save" is not safe, because the launch saves. After any test
  session, check opened files and diffs and revert test packages. Prefer runtime debug actions over editing
  device editables. Never submit a default changelist built up by launches without reviewing it.
- **Confidence:** repeated (2).

### S7. A compile tool saves every dirty package

- **Symptom:** a compile through a client tool pre-saved other people's in-progress actors (resurrecting
  temporary meshes, saving half-done edits).
- **Fix / avoid:** use a compile path that saves nothing (the native BuildAll did not save in that project
  **(verify)**), or snapshot the dirty list and do not compile while others have unsaved work. The hosted note
  is in `get_skill('uefn-memory-reduction')` § Traps.
- **Confidence:** repeated (2).

### S8. A scripted edit that never dirties the package

- **Symptom:** a relay transform change was saved and submitted, and version control reverted the file as
  unchanged. A relay `set_editor_property` on static mesh assets (collision LOD) left them clean;
  `save_packages` said `All files are already saved`.
- **Cause (observed):** the property was set without `Modify()`, so the save wrote nothing.
- **Fix / avoid:** call `modify()` (or mark dirty) before the save; confirm the package is in the dirty list;
  for assets use `save_loaded_asset(asset, only_if_dirty=False)`; prove each file with mtime or a depot diff.
  A submit that "reverted unchanged" on a file you meant to change is a failed edit.
- **Confidence:** repeated (2).

### S9. A timeout does not stop a runaway save loop

- **Symptom:** a script with its save call outside the actor filter re-saved 2,421 external actors. A
  game-thread timeout returned to the caller but the loop kept running. All files were opened with exclusive
  locks, and 49 "adds" were actors deleted at head (submitting them would have resurrected them).
- **Fix / avoid:** assert the exact package count before any scripted save; after a timeout, check whether the
  script is still running before calling again. Recovery: count opens and exclusive locks, shelve to a
  recovery changelist, revert (keeping local files for adds), reload the level without saving, re-sync the
  deleted files.
- **Confidence:** observed once.

### S10. Renaming a mesh breaks a Scene Graph prefab

- **Symptom:** after a mesh rename with redirector fix-up, the next unrelated save raised
  `Verse Validation Errors: Missing Verse class` and blocked the editor.
- **Cause (observed):** the prefab and its placed entity referenced the mesh through its generated Verse asset
  class, which a redirector does not follow.
- **Fix / avoid:** before any rename or move, search prefabs and `.verse` files (and the assets digest) for the
  name and update every user in the same change. If the modal appears: never Continue; restore an asset with
  the old name, rebuild, then repoint the prefab.
- **Confidence:** observed once.

### S11. "Zero referencers" does not mean unused

- **Symptom:** assets with 0 registry referencers and 0 level hits were deleted; the Verse build failed.
- **Cause:** Verse code referenced them directly by asset name.
- **Fix / avoid:** before a delete, search all `.verse` files and the Verse assets digest for the name (any hit
  means keep), then registry referencers, then level hits, keep a restore pointer, delete, and require a
  0-error build before submit.
- **Confidence:** observed once.

### S12. A deleted placed-actor package fails silently

- **Symptom:** clouds, a fake sun and other placed custom actors were "just gone"; sequences and devices that
  bound them still existed and nothing errored.
- **Cause (observed):** a bulk cleanup deleted thousands of placed-actor packages by a date filter that also
  caught old custom actors.
- **Fix / avoid:** when something placed is missing, read its package's file log. Restore that same package
  from its last good revision; that keeps the actor GUID, so sequence and device bindings reconnect. Do not
  recreate the actor fresh. Filter bulk deletes by explicit asset lists, not dates.
- **Confidence:** repeated (3 casualties).

### S13. Ghost actors that exist on one machine only

- **Symptom:** a blocker inside an actor that no other machine had.
- **Cause (observed):** an old local copy of a package that was deleted at head, with no have-revision.
- **Fix / avoid:** check the package's head action before editing. If head is a delete: move the local file out
  of the content tree (do not delete it), reload, do not edit or re-add it, and scan for other untracked
  local files whose head is a delete.
- **Confidence:** observed once.

### S14. Binary grep cannot prove a component is missing

- **Symptom:** grepping two prefab `.uasset` files for `description_component_0` found nothing; the editor
  showed both had the component.
- **Cause:** Unreal stores an FName's `_N` number apart from its string.
- **Fix / avoid:** use grep as a lead; prove absence with a read-only editor readback.
- **Confidence:** observed once.

### S15. Widget Verse fields vanish on a fresh editor open

- **Symptom:** a new widget's Verse fields appeared in the digest after a registry refresh in the same session,
  and code using them compiled. A fresh open then failed the startup compile with error 3506 (three times).
- **Root cause (observed):** the saved widget had no `VerseTypeEditorWidgetExtension` object (working widgets
  had 3 hits for that string). Without it, Verse exports the class with no fields on a fresh load.
- **Fix / avoid:** open the widget in its editor (that created `VerseTypeEditorWidgetExtension_0`), compile,
  save only that package. Quick check on any Verse-exposed widget: search the saved `.uasset` for
  `VerseTypeEditorWidgetExtension`; 0 hits means its fields will vanish. Require a fresh-load proof before
  landing Verse that uses new widget fields.
- **Related:** a Verse-only sync missed new sounds a Verse file referenced, and BuildAll failed. Sync content and
  Verse together.
- **Confidence:** observed once (root-caused); the sync case observed once.

### S16. Visibility enum literals on widget bindings cannot be scripted

- **Symptom:** `SetConversionFunctionArgumentLiteral` rejected `ESlateVisibility` values; writing raw
  `saved_pins` was reverted to cached Visible/Collapsed on compile.
- **Fix / avoid:** hand-edit those pins in the widget editor, or design bindings that avoid enum literals.
  Related MCP gap (Parameter Name stays None): `get_skill('epic-valkyrie-mcp')`.
- **Confidence:** observed once.

### S17. Device references that will not bind

- **Symptom:** `@editable` `button_device` / `trigger_device` fields stayed None when targeted at
  `BP_Creative_Button_C` / `BP_Creative_Trigger_C` actors; the dropdown listed nothing and the eyedropper
  selected the actor but left None.
- **Cause (observed):** those editable types accept only the current Creative device family (for example
  `Device_Button_V2`); older Blueprint devices are filtered out.
- **Fix / avoid:** place a current-catalog device at the same transform, bind it, prove it, then retire the old
  one (search Verse refs first). A relay inspector labelled valid V2 refs `unknown_reference_object`; verify with
  `GetDeviceProperties`. Details-panel lock trap: with the panel locked to another device, picks landed on the
  wrong object. Unlock, select the controller, check its name, pick, read back.
- **Confidence:** repeated (2 independent).

### S18. Placed content references something that is not in revision control

- **Symptom:** other machines saw `This level contains devices that refer to missing Verse classes`, or every
  launch failed `hard references a missing package` (`AssetValidator_AssetReferenceRestrictions`), while the
  author's machine validated clean.
- **Cause (observed):** the device's class `.verse`, a sound it referenced, or an external actor it pointed at
  existed only locally (written by a local tool, or opened for add and never submitted).
- **Fix / avoid:** for any change that adds or edits placed Verse devices, confirm each device's class file and
  every referenced package (sounds, materials, meshes, external actors) is at head or in the same change.
- **Confidence:** repeated (3).

### S19. New assets without the private specifier stop the upload

- **Symptom:** the next private upload stopped at Make Assets Private / Save Content until two newly added
  material instances were saved private.
- **Fix / avoid:** every new package (materials, meshes, character Blueprints, widgets) gets the private pass
  before it is submitted; one missed asset blocks everyone's next upload. The dialog itself:
  `get_skill('uefn-editor-dialogs')` (Make Assets Private). **(verify)** whether your project needs it.
- **Confidence:** observed once.

### S20. Upload validation is stricter than the editor build

All three passed the editor build and failed launch or upload validation for everyone at that head:

| Change | Error |
|---|---|
| `WalkableSlopeOverride = Unwalkable` on a mesh's BodySetup | `Project validation failed - Illegal property override` |
| A level appended to GameFeatureData `AdditionalLevels` | `Illegal property override: AdditionalLevels`, `FlowStep_RunLocalValidation` failed |
| A project material instance parented to `/Game/Effects/Fort_Effects/...` | UEFNValidation AssetReferenceRestrictions, `Disallowed reference` |

- **Fix / avoid:** collision changes go through allowed routes (component step-up settings, an invisible
  blocking prop, moving geometry). Do not route tests through GameFeatureData; use a data layer with a loader
  or a separate project. Parent project assets to project-owned masters; placing stock effects directly was
  fine. For any mesh, physics or material-parent change, run launch validation (or a test upload) and validate
  new assets and their dependencies, not only placed actors. Python-made changes are not checked against
  publishing rules either (`get_skill('uefn-python-scripting')`).
- **Confidence:** repeated (3 different properties; the GameFeatureData case twice).

### S21. Level Sequence spawnables are rejected

- **Symptom:** converting cameras to spawnables produced `MovieSceneSpawnableActorBinding`, which
  `FortValidator_FortExposedAssets` rejected as disallowed; legacy `AddSpawnable` APIs returned invalid bindings.
- **Fix / avoid:** bind possessed, placed actors (cine cameras and cosmetic stand-ins, hidden in game, no
  collision), played by a Cinematic Sequence device. Possessing actors from the main level can pull large
  dependency closures into memory; check the memory calculation after adding one (L-section, P5).
- **Confidence:** observed once.

### S22. Removing Verse control of a camera leaves it auto-adding

- **Symptom:** every session spawned the player in an aerial view with no avatar, blocking all playtests.
- **Cause (observed):** Verse used to add and remove a fixed-point camera device; when the Verse binding was
  removed, the device still had `AddToPlayersOnStart=true`.
- **Fix / avoid:** when removing Verse control of a camera, HUD or similar device, also turn its native
  auto-start options off, or delete the device. Diagnose by matching the player's view pose to placed camera
  devices.
- **Confidence:** observed once.

### S23. Scripted static builds: mobility and per-instance data

- **Mobility:** a script set each HISM component Static as it attached it; the saved actor had 22 Movable and 1
  Static. Later `AddComponent` calls promoted earlier children. Set root and all components Static after the
  final attach, then assert mobility in the saved readback.
- **Merges:** a merge that keyed on mesh + materials ignored Custom Primitive Data, so tinted pieces lost their
  colours. Key merges on mesh, materials, collision, shadow and CPD.
- **Confidence:** observed once each.

### S24. LOD generation moves complex collision to a reduced LOD

- **Symptom:** after a LOD batch, line traces (weapon hits, aim, contact checks) missed parts of meshes that
  rendered and blocked movement normally.
- **Cause (observed):** meshes had collision LOD index 2 but only 1 LOD, so it clamped to LOD0; generating LODs
  created a real LOD2, and complex collision switched to it. Simple collision was unaffected.
- **Fix / avoid:** every LOD or "Fix Asset" pass sets collision LOD to 0. Audit meshes where collision LOD
  index > 0 and LOD count > index.
- **Confidence:** repeated (2 the same night).

### S25. Verse tree hygiene on a shared editor

- Any compile builds every local `.verse` file under the project, including someone else's half-edited files;
  a half-wired file broke other people's compiles repeatedly. Stage candidate Verse outside the content tree
  and copy it in only right before your own build.
- A shelf created from the live tree leaves the edited files in place until reverted.
- A git worktree created under `Content` duplicated the whole Verse tree (budget tool counted 1,773 files).
  After removing it, the running editor still had the folder registered as a Verse module and every BuildAll
  failed before compiling (1,516 x error 3005 `invalid relative module`, `Could not create project`); the file
  count no longer showed anything. Keep worktrees and copies outside the project; after removing a stray
  Verse folder, expect an editor restart. Cap details: `get_skill('uefn-scene-building')`.
- **Confidence:** repeated (half-wired files 5+); worktree observed once.

### S26. Asset-creation limits seen on UEFN 43

- `create_asset` with a `/Game/...` path silently created the asset in engine content, outside the project and
  revision control. Use the project mount (`/<Project>/...`).
- The Niagara palette had no Custom HLSL node, and UEFN Python had no Niagara graph authoring API. Niagara
  Function Script assets could be created for project content.
- Project assets must not reference `/Game/Effects/Fort_Effects/*` (S20).
- **Confidence:** observed once **(verify)** on newer builds.

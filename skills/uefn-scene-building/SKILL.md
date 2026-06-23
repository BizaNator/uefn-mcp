---
name: uefn-scene-building
description: Build a UEFN lesson/tutorial scene in the live editor (place Fortnite prefabs + devices, theme it, save, screenshot) and attach the screenshots to a Verse Cortex article. Use when building sample maps/scenes for lessons or capstone islands.
---

# UEFN scene-building pipeline

Drive the live UEFN editor (on HYDRA, project PipelineBuild) via uefn-mcp's
`run_editor_python` relay + the asset/device/screenshot tools to assemble a small
themed scene, save it, screenshot it, and feed the images into a lesson article.
This is the repeatable loop — don't re-derive it.

## Prereqs (one-time per editor session)
- UEFN open on the build host with **PipelineBuild** loaded (hosts the relay).
- Relay armed: in the UEFN Python console run
  `import runpy; runpy.run_path(r'A:\BrainDeadPipeline\uefn_pyrelay.py')`
  (auto-arms via the project's `Content/Python/init_unreal.py` on launch).
- uefn-mcp reachable; verify with `take_screenshot` or `list_level_actors`.

## The loop
1. **Pick a theme** for the lesson and stick to it for that lesson:
   - Continuing lesson / same arc → reuse the SAME gallery set (e.g. ArtDeco_Bank).
   - New lesson / new topic → swap to a different set (Beach, PrincessCastle,
     MilitaryBase, Spooky, ShootingRange, STW).
   - Use **GrayBox ONLY** when the lesson is about greyboxing / basic shapes /
     layout-design concepts — otherwise real Fortnite assets make far better
     tutorial shots.
2. **Place the shell** — floor + walls from the chosen set via `place_prop`.
3. **Place props + devices** — `place_prop` for set dressing, `place_device` for
   interactive devices the lesson teaches; arrange a clear, readable composition.
   Group them with `set_actor_folder` (e.g. `Lesson_<slug>`).
4. **SAVE** — call `save_editor` (or `run_editor_python` with
   `unreal.EditorLoadingAndSavingUtils.save_dirty_packages(True, True)`).
   **Mandatory after placements:** otherwise UEFN pops a "Select Content to Save"
   MODAL that blocks the game thread and freezes the relay. Saving is safe even
   during a Verse compile run (level/content packages are independent of Verse).
5. **Frame + screenshot** — position the viewport (set a camera/`run_editor_python`
   on the editor viewport) and `take_screenshot` from 2–3 angles.
6. **Attach to the article** — copy the PNGs to
   `/opt/verse-cortex/webui/static/lesson-shots/<slug>-<n>.png` and reference them
   in the guide JSON (`screenshots`/inline markdown in `body_md`) so the lesson
   shows the built scene.

## Working Fortnite asset paths (verified)
- **Galleries / sets:** `/Game/Creative/Sets/<Set>/...` — sets incl. GrayBox,
  PropSets/Primitives, ArtDeco_Bank, MilitaryBase, PrincessCastle, Spooky, STW,
  ShootingRange. Floor `S_<Set>_Floor` (512×512), Wall `S_<Set>_Wall_01` (512×384).
- **More meshes:** `/Game/Environments` (~13.7k), `/Game/Athena`, `/Game/Creative`.
- **Devices:** `/Game/Creative/Devices/<Device>/BP_Creative_<Device>.BP_Creative_<Device>_C`
  (e.g. Button, ItemGranter, Timer, Teleporter). Enumerate via `list_device_classes`.
- **Discover more:** `list_assets` (AssetRegistry by path/keyword/class). Note:
  `/Game/Playsets` has no static meshes; `actor_label` is not a settable property.
- **Place mechanic:** `unreal.load_object(None, "<pkg>")` →
  `EditorActorSubsystem.spawn_actor_from_object(mesh, loc, rot)` → FortStaticMeshActor.

## Tools used
`list_assets`, `place_prop`, `place_device`, `set_actor_transform`,
`set_actor_property`, `duplicate_actor`, `set_actor_folder`, `save_editor`,
`take_screenshot`, `list_level_actors`, `get_actor_details`.

## Coexistence / safety
- Only ONE `compile_project` at a time — don't compile while a corpus/compile run
  owns the build channel. Scene-building uses the relay channel only.
- Be a courteous editor user (one relay call at a time).
- Capstone islands (UEFN-254): compose a domain's verse-library `.verse` files into
  the project, build the matching scene with this loop, screenshot, publish to
  verseisland.com.

## ★ WORKING-ISLAND loop — proven flow (relay vs vision split, 2026-06-23)
A "working island" = an interactive device wired to placed actors. The repeatable
flow, with EXACTLY which steps are relay/tag-automatable vs vision-only:

1. **Author the Verse (RELAY).** Prefer **tag-based discovery** over `@editable`:
   `FindCreativeObjectsWithTag(my_tag)` (the non-deprecated form takes a tag
   *type* `castable_subtype(tag)`, NOT an instance `my_tag{}`). Define tags as
   `my_tag := class(tag) {}` and add `using { /Verse.org/Simulation/Tags }`.
   Cast the returned `creative_object_interface` to the concrete type:
   `if (Btn := button_device[Obj])`, `if (P := creative_prop[Obj])`. Movement
   (`MoveTo`/`GetTransform`/`TeleportTo`) lives on `creative_object`, reachable
   after the prop cast. Working device archived at
   `data/verse-library/verse-working-island-tag-loop/01-device.verse`.
2. **Install + compile (RELAY).** scp the `.verse` into
   `…\PipelineBuild\Content\Verse\scripts\<FOLDER>\` → `compile_project` until
   0 errors. The compiler error text tells you the fix (e.g. "Did you forget
   using { /Verse.org/Simulation/Tags }").
3. **Place button + prop (RELAY).** `place_device` (BP_Creative_*_C) +
   `place_prop` (CP_*_C — never raw mesh). Use a far-away location + own folder.
   Schema: `classPath`/`assetPath` (string) + `location` as an ARRAY `[x,y,z]`
   + optional `label`. `set_actor_folder` separately (no folder param on place).
4. **Tag the actors (RELAY).** `set_actor_property(label,'tags',['my_tag'])`
   sets `AActor.tags`. ⚠️ OPEN: actors ALSO carry a `GameplayTagContainer`
   (`get_gameplay_tags`, `editor_only_instance_tags`); whether UEFN's Verse
   `FindCreativeObjectsWithTag` reads `AActor.tags` or the gameplay-tag
   container is unconfirmed (runtime playtest needed to settle — see step 6).
5. **`check_validation` + `save_editor` (RELAY).** Validate your new actors
   (filter by label prefix) → save ONCE (`save_dirty_packages(True,True)`), not
   on a timer.
6. **Build Verse Code = `compile_project`** — it compiles/validates AND
   generates the VerseClass assets to disk
   (`/<proj>/_Verse.Verse-scripts-<FOLDER>-<class> [VerseClass]`, visible in the
   AssetRegistry). NO vision click needed for this.
7. **Place the Verse device — VISION-ONLY (relay-spawn does NOT work).** KEY
   FINDING (2026-06-23): after `compile_project` the generated `VerseClass`
   loads via `load_object`/`load_class` (no `_C`), but is a bare script class
   (no Actor super) → `spawn_actor_from_class` rejects it
   ("Cannot nativize 'Class' as 'ActorClass'"). You CAN relay-spawn the generic
   wrapper `/CRD_VerseDevices/VerseDevice.VerseDevice_C`, but its binding to a
   specific VerseClass is in private serialized data NOT exposed to the Python
   API (not in `ToyOptionsComponent_C`, not a reflected editor property). So
   binding a placed Verse device to its logic is still **drag-from-Content-
   Browser (vision)** — confirms UEFN-256's blocker. `compile_project`
   generating the VerseClass does NOT make it relay-placeable.
8. **Launch playtest = `cu_hotkey ["alt","p"]` (Alt+P).** Push Verse =
   **F6** (`cu_hotkey ["F6"]`); F5 = Refresh Selection. `push_verse_changes`
   (:1962) and F6 both require a RUNNING playtest — they hang/error with no
   session.
9. **Publish — VISION-ONLY** (in-editor publish modal / Creator Portal).

**Validation gotcha:** Alt+P pops "Run Validation Fix-up?" if ANY actor fails
validation. Raw `FortStaticMeshActor`s (pre-fix lesson props) fail
AssetReferenceRestrictions and BLOCK the whole-project playtest. CP_*_C props +
BP_Creative_*_C devices validate clean. Don't blind-click "Run Fix-up" (it can
mutate other scenes) — clean the offending actors or playtest a clean project.

**Net automation verdict:** steps 1-6 + the hotkeys are fully relay/tag/CU-
automatable. Vision is required ONLY for (7) the Verse-device drag-in binding and
(9) publish. The earlier hope that compile_project makes the device relay-
spawnable is DISPROVEN — it generates the VerseClass but not a bindable
placeable actor.

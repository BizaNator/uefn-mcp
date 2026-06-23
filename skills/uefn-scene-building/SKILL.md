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

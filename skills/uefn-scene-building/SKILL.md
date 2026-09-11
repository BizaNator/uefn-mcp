---
name: uefn-scene-building
description: Build a UEFN lesson/tutorial scene in the live editor (place Fortnite prefabs + devices, theme it, save, screenshot). Use when building sample maps/scenes for lessons or capstone islands. Corpus/article publishing is Verse Island, not this client.
---

# UEFN scene-building pipeline

Drive the live UEFN editor via uefn-mcp's `run_editor_python` relay + the
asset/device/screenshot tools to assemble a small themed scene, save it, and
screenshot it. This is the repeatable **client** loop — don't re-derive it.
Attaching shots to a hosted article is a hosted-MCP step (`call_hosted_mcp`
on this same stdio server; sign in once via the system browser). Do not implement the
corpus ingest here. Do not add a second remote MCP server.

## Prereqs (one-time per editor session)
- UEFN open on the build host with **PipelineBuild** loaded (hosts the relay).
- Relay armed: in the UEFN Python console run
  `import runpy; runpy.run_path(r'A:\BrainDeadPipeline\uefn_pyrelay.py')`
  (auto-arms via the project's `Content/Python/init_unreal.py` on launch).
- uefn-mcp reachable; verify with `take_screenshot` or `list_level_actors`.
- **Editor closed, or open but sitting at the Project Browser?** Don't wait for a
  human and don't try to click it open — the CU bridge is started by the project's
  `init_unreal.py`, so it doesn't exist until a project is loaded. Launch it:
  `npm run relaunch -- -ProjectPath <dir>` (add `-UseScheduledTask` from any
  non-interactive shell, or the editor lands in session 0 and **rubber-stamps Verse
  compiles as PASS**). That flag is a one-shot interactive launch, not an ONSTART
  / watchdog task. Full rule: `uefn-mcp-setup` skill §6.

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
5. **Frame + screenshot** — `look_at` the actors (or `set_viewport_camera`)
   then `take_screenshot` from 2–3 angles.
6. **Keep screenshots local** (`UEFN_SHOTS_DIR` / the tool return). Publishing
   them into the Verse Island corpus is a hosted-MCP / site step, not this package.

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
- **⚠️ `/Game/` in `run_editor_python` is the shared FORTNITE EDITOR content, NOT your
  project (2026-08-20).** A UEFN project loads as a PLUGIN inside the Fortnite editor
  process — `unreal.SystemLibrary.get_project_directory()` returns
  `.../Fortnite/FortniteGame/`, never your project path. Your project's own content
  mounts at `/<ProjectName>/...` (e.g. `/Template_CharacterCamerasAndNPCs/Materials/...`)
  — that's ALSO the namespace the Verse compiler uses for asset-reflection `using`
  clauses. Creating/saving assets under `/Game/...` silently "succeeds" and even
  `list_assets`/`load_asset` back successfully afterward — `/Game/Materials` happens to
  already contain base-Fortnite materials whose names can coincidentally collide with
  ones you'd invent (`M_Opacity`, `M_VertexColors` exist in BOTH roots) — but the files
  never land in your project's `Content/` folder on disk (the Epic-enforced authored /
  import root) and never reach your project's Verse digest. Always resolve
  `/<ProjectName>/...` first (list
  `unreal.EditorAssetLibrary.list_assets("/<ProjectName>", include_folder=True)` if
  unsure of the exact name) before creating or moving any asset you expect Verse or the
  project's own Content Browser to see. Do not import those assets into `Content/Verse`
  — that folder is this product's Verse-source convention, not an Epic requirement.

## Tools used
`list_assets`, `place_prop`, `place_device`, `list_verse_devices`, `place_verse_device`, `spawn_actor_class`,
`set_actor_transform`, `set_actor_property`, `set_actor_properties`,
`duplicate_actor`, `set_actor_folder`, `save_editor`, `take_screenshot`,
`list_level_actors`, `get_actor_details`, `select_actors`, `focus_selected`,
`look_at`, `get_viewport_camera`, `set_viewport_camera`, `session_control`,
`teleport_player_to_viewport`, `ensure_editor_keybinds`.

## Coexistence / safety
- Only ONE `compile_project` at a time — don't compile while a corpus/compile run
  owns the build channel. Scene-building uses the relay channel only.
- Be a courteous editor user (one relay call at a time).
- Capstone islands: compose Verse into the project, build the matching scene
  with this loop, screenshot locally. Publish/hosting is Verse Island.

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
7. **Place the Verse device.** UPDATE (2026-09-09): call **`place_verse_device`**
   (`verseClass` = short name like `loot_spawner_controller`, or a `load_path`
   from `list_verse_devices`). That is the CLIENT tool. Do not use `place_device`
   (BP_Creative_*_C only). `spawn_actor_from_class` still rejects the bare
   `VerseClass` (`TypeError: NativizeClass: Cannot nativize 'Class' as 'Class'`
   — the class is not an Actor subclass). The tool uses **`spawn_actor_from_object`**
   which DOES work and is the PREFERRED relay method — try it before falling back
   to vision. Equivalent raw Python if you must:
   ```python
   cls = unreal.EditorAssetLibrary.load_asset(
       "/<Project>/_Verse.Verse-Scripts-<Folder>-<device_class>")
   actor = unreal.EditorActorSubsystem().spawn_actor_from_object(
       cls, unreal.Vector(x, y, z), unreal.Rotator(0, 0, 0))
   ```
   Produces a `VerseDevice_C` wrapper actor structurally identical (same
   component set: `BaseBuildingStaticMeshComponent`/`BoxComponent`/
   `ToyOptionsComponent_C`/`Creative_VisibleInGame_Component_C`/
   `Creative_Enabled_Component_C`) to one placed by hand or via drag-in.
   Verified structurally + by clean `check_validation`, NOT yet by a live PIE
   playtest — confirm functional behavior before trusting this for anything
   validation-sensitive. If it ever regresses, the VISION drag-in recipe below
   is the proven fallback (2026-06-23): dragging the asset from the Content
   Browser mints the bound `VerseDevice_C` actor via a single `cu_drag`.
   Verify success by actor count + class (`VerseDevice_C` actor whose label
   contains your device name) and `check_validation` (stays clean). Because of
   tag-discovery (step 4) there is NO @editable binding step — once the
   `VerseDevice_C` exists it just works. **Note:** `@editable` fields (e.g. a
   prop-asset reference) are NOT reachable via `get_actor_property`/
   `set_actor_property` or `actor.get_editor_property(...)` on the
   `VerseDevice_C` wrapper — they live on private Verse instance data, not the
   wrapper's UPROPERTYs (`ScriptDevice: Failed to find property '<Name>' on
   'VerseDevice_C'`). Configuring them still requires the Details panel UI
   (vision) or shipping sane `@editable` defaults in the Verse source itself so
   the device works correctly as-placed.
8. **Launch playtest = `cu_hotkey ["alt","p"]` (Alt+P) — PROVEN.** Click the
   viewport first to focus it, then Alt+P. Spin-up ~60-90s (Fortnite load
   screen → "Game in Progress" + spawned character). Confirm via
   `get_session_diagnostics` (Match State EnteringMap→WaitingToStart→InProgress
   in FortniteGame.log = it ran) and a `cu_screenshot`. Push Verse = **F6**
   (`cu_hotkey ["F6"]`); F5 = Refresh Selection. `push_verse_changes` (:1962)
   and F6 both require a RUNNING playtest. **Stop cleanly:** the editor toolbar's
   stop control flips "Game in Progress" → "Session Disconnected" / "Launch
   Session" — that's the graceful stop (better than killing FortniteClient).
9. **Publish — VISION + WEB PORTAL boundary (mapped 2026-06-23).** In-editor:
   **Project ▾** toolbar dropdown → CREATOR PORTAL section has *Upload to Private
   Version…* (enabled — cooks+uploads a private/draft build), *Manage Team…*,
   *Publish Project…* (**GREYED/DISABLED** until the project is registered as a
   published island in the Creator Portal), and *Open Creator Portal…* (opens
   create.fortnite.com). **The in-editor flow ENDS at "Upload to Private
   Version".** Getting an island CODE requires the web Creator Portal
   (create.fortnite.com) to register/publish the island — do NOT force web auth
   from the agent. So: Upload to Private Version (in-editor, automatable via the
   menu recipe) → register/publish island on create.fortnite.com (human/web) →
   "Publish Project…" then unlocks in-editor.

**Validation gotcha:** Alt+P pops "Run Validation Fix-up?" if ANY actor fails
validation. Raw `FortStaticMeshActor`s (pre-fix lesson props) fail
AssetReferenceRestrictions and BLOCK the whole-project playtest. CP_*_C props +
BP_Creative_*_C devices validate clean. Don't blind-click "Run Fix-up" (it can
mutate other scenes) — clean the offending actors or playtest a clean project.

**Net automation verdict:** steps 1-8 are fully relay/tag/CU-automatable
end-to-end (`place_verse_device` / `spawn_actor_from_object` + Alt+P playtest). Only the public
*Publish* (island code) needs the web Creator Portal. `compile_project` generates
the VerseClass; `place_verse_device` places the bound `VerseDevice_C`
(preferred). Drag-in is the vision fallback if that ever regresses.

## ★ Proven CU recipes for Slate (THE reusable techniques, 2026-06-23)
The CU bridge (:8766) tools — `cu_screenshot`/`cu_click`/`cu_move`/`cu_drag`/
`cu_key`/`cu_hotkey`/`cu_type` — drive the desktop at 1920x1080. Screenshots are
large; crop with `region:[x,y,w,h]` and save/inspect a PNG. Driver:
`python3 /tmp/wl/mcp.py <tool> '<json>'` (also `raw.py` to save screenshot PNGs).

### Recipe A — DRAG the compiled Verse device into the level (PROVEN)
1. **Navigate the Content Browser to the device** (persistent panel — click+
   screenshot is safe here, NOT a dropdown):
   - Expand the project content node in the source tree (bottom-left, e.g.
     "PipelineBuild Collection" → `All > PipelineBuild > Verse`).
   - Click the **Verse** folder, then click the **search box** ("Search Verse")
     and `cu_type` the device name (e.g. `working_loop`). The search is recursive
     → the `working_loop_device` **Verse Class** asset (cube icon) appears as the
     single result.
2. **Single `cu_drag`** from the asset thumbnail center to the viewport center,
   e.g. `cu_drag {x1:<asset>,y1:<asset>,x2:450,y2:350,duration:1.2}`. One
   mouse-down→move→up. A ~1.2s duration lets UEFN register the drop and mint the
   `VerseDevice_C` wrapper. (Logic device — drop location is irrelevant for
   tag-discovery.)
3. **Verify by API, not vision:** actor count +1 and a new `VerseDevice_C` actor
   whose label contains the device name; `check_validation` stays clean. This is
   far more reliable than reading the viewport.

### Recipe B — Slate menus/dropdowns (auto-dismiss workaround, PROVEN)
UEFN Slate dropdowns auto-dismiss between a `cu_click` and a *separate* later
`cu_screenshot`. The fix that WORKS: **fire the click and the screenshot in ONE
shell command with no wait between** so the menu is still open when captured, e.g.
`python3 mcp.py cu_click '{...}' >/dev/null 2>&1 ; python3 raw.py cu_screenshot '{"region":[...]}'`.
Then read coords off that crop and click items in subsequent paired commands.
- Use **full-desktop coordinates** for clicks (a region crop's local coords are
  NOT desktop coords — scale them back: desktop = region_origin + crop_xy).
- `cu_move` to an item first, then `cu_click` the same point (hover then click)
  improves Slate hit registration.
- Keyboard-nav (`cu_key` enter/tab/arrows) is UNRELIABLE on these menus — Tab
  opened the chat overlay, Enter didn't activate a hover-highlighted item. Prefer
  precise move+click on the menu item over keyboard-nav.
- The in-session Esc menu ("End Game"/"Respawn"/"Island settings") is a stable
  overlay; to STOP a playtest cleanly, prefer the **editor toolbar stop control**
  (flips to "Session Disconnected") over the in-session End Game button (its
  hit-rect is finicky) or over killing the FortniteClient process.

### Recipe C — Publish menu (Project ▾ dropdown)
Click the **Project ▾** toolbar button, capture in the same command (Recipe B).
The CREATOR PORTAL section: *Upload to Private Version…* (enabled) is the
in-editor endpoint; *Publish Project…* is greyed until the island is registered
on create.fortnite.com; *Open Creator Portal…* opens the web portal. Island code
= web portal step (don't force web auth from the agent).

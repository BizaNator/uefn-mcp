# Data layers, sessions, cooks, measurements and playtests (L1-L10, P1-P17)

Observed on one very large World Partition island with ~60 data layers that start Unloaded and are switched
on at runtime, UEFN 42.20-43.00. Measurement definitions and the stuck-calculation classifier are in
`get_skill('uefn-performance-audit')`; reductions and the 43.00 data-layer overcount are in
`get_skill('uefn-memory-reduction')`. The playtest runner and evidence rules are in
`get_skill('uefn-playtesting')`.

The common thread: **the editor loads every data layer and sees only editor collision.** Anything that
depends on streaming, runtime layers, or runtime-only devices needs a session check.

---

## Data layers and streaming

### L1. A new data layer never shows up in game

- **Symptom:** content on a new layer whose initial runtime state is Unloaded never appears in a session. All
  editor checks pass, because the editor loads the layer.
- **Cause:** nothing switches the layer on. In that project the loader was a Level Sequence with DataLayer
  tracks (Unloaded / Loaded / Activated ranges), played by a device that a zone controller triggered.
- **Fix / avoid:** name the loader in the same change that creates a layer (a sequence track or a controller
  entry). Prefer an existing layer that already loads. Verify by reading the loader's actual sections: a layer
  listed in a registry or layer-list actor is not necessarily in the loader.
- **Confidence:** repeated (2).

### L2. Loading layers in the editor cannot be undone from Python

- **Symptom:** a census script editor-loaded all ~60 unloaded layers; afterwards 76 extra actors stayed loaded
  on mixed layers.
- **Cause (observed):** UEFN Python had no data-layer undo and no read of the editor-loaded state.
  `unload_actors(GUIDs)` needs a baseline GUID set that nobody saved.
- **Fix / avoid:** census unloaded layers offline (package bytes, asset registry). If a layer must be loaded,
  save the loaded-actor GUID baseline first. Extra loaded actors with 0 dirty packages are harmless until the
  next normal relaunch; a same-map reload of a huge level was judged riskier.
- **Confidence:** observed once.

### L3. Ground on a neighbouring layer: player falls through the world

- **Symptom:** stepping out at a district edge dropped the player below the world. An editor check of 637 route
  samples had passed.
- **Cause:** the only floor there belonged to another district's layer, which was not loaded while the player
  was in this district.
- **Fix / avoid:** ground must be on the same layer as the content on it, or always loaded. Add one runtime
  step-out test near layer boundaries. Treat editor route checks as layout checks only.
- **Confidence:** observed once.

### L4. Placed Verse devices refuse a data layer

- **Symptom:** `DataLayerEditorSubsystem.add_actor_to_data_layer` (and the client scene tool) returned false
  for placed Verse device actors.
- **Fix / avoid:** leave such devices always loaded, and keep them light: no project Verse tags, no saved heavy
  definitions, no hard references to meshes, materials or Scene Graph assets; assign heavy things at runtime.
  This confirms the community note in `get_skill('uefn-memory-reduction')` (devices in data layers) on one
  project. **(verify)** on your build.
- **Confidence:** repeated (several device types).

### L5. Prop Manipulator ignores props on a runtime layer

- **Symptom:** target props on a runtime-loaded layer took visible damage, but always-loaded Prop Manipulators
  sent zero `DamagedEvent`.
- **Cause:** the manipulator associates with props at game start (hosted note on runtime-spawned props in
  `get_skill('uefn-verse-pitfalls')`); props streamed in later by a layer are the same case. The 42.40 Verse
  API had only Enable/Disable/Show/Hide/RestoreHealth, no rebind.
- **Fix / avoid:** props driven by a begin-play-binding device must be always loaded; hide/show them for gating.
- **Confidence:** observed once.

### L6. Always-loaded devices with saved references into a runtime layer

- **Symptom:** after moving ~225 actors onto a runtime layer, Map Check reported 23 runtime-layer mismatch
  errors; the saved device references can be null in game.
- **Fix (observed):** give each target a unique tag, find targets by tag at runtime, clear the saved
  references. Errors went to 0 and the targets stayed on the layer. Moving the targets off the layer instead
  kept them loaded when the area closed.
- **Fix / avoid:** before a bulk relayer, list which Verse devices hold saved references to the actors moving.
- **Confidence:** observed once (23 errors).

### L7. The asset validator misses streaming references

- **Symptom:** a change passed the Verse build and the changed-package validator (76 valid, 0 invalid) and still
  shipped 7 Map Check errors: a non-spatial controller referenced 7 spatially loaded targets that can be null at
  runtime.
- **Fix:** set those targets `IsSpatiallyLoaded=false` (7 errors to 0), or use the tag lookup in L6.
- **Avoid:** for changes that place or rebind devices and their targets, require a full Map Check with 0 new
  errors, not only the validator. A level open on a second machine is a good independent catch. Note that
  non-spatial actors are charged everywhere in the memory calculation (P5).
- **Confidence:** observed once.

### L8. Spatial-load flag reads differently after a fresh editor process

- **Symptom:** native chair devices saved and hot-reloaded with `is_spatially_loaded=true` read false after a
  fresh editor process (12 of 12 on one machine, 79 of 79 on another).
- **Fix / avoid:** trust the fresh-process value; such small devices being always loaded was harmless. Record
  flags from a fresh open, never from a hot reload.
- **Confidence:** repeated (2 machines).

### L9. Nested creative props: tag works, transform does not

- **Observed (runtime):** `FindCreativeObjectsWithTag` found a creative prop nested as a Blueprint
  ChildActorComponent inside another creative prop, and `ContainsTag` worked, but its `GetTransform()` read
  (0,0,0). A separate actor attached to a parent was found at its correct world position.
- **Fix / avoid:** nested props are fine for tag-driven logic; use attached separate actors for anything
  positional (distance, nearest, markers).
- **Confidence:** observed once.

### L10. Editor sweeps cannot see runtime-only blockers

- **Symptom:** an opening cut into a fence was "clear" in every editor capsule sweep, yet always blocked in game.
- **Cause:** an always-loaded, Gameplay-Only, invisible Barrier device's face sat 10 cm past the fence.
- **Fix / avoid:** prove any access change (cut, gate, door, gap) with a runtime walk-through. When something
  "still blocks", list Barrier devices whose bounds cover the spot first.
- **Confidence:** observed once.

---

## Launches, cooks and server startup

### P1. Session will not auto-start: beacon "Connection TIMED OUT"

- **Symptom:** after the cook, the launch logs a `ValkyrieBeaconClient` `Connection TIMED OUT` (30 s) and the
  session does not auto-start; later variants hung ~45 s after start (`ApplicationHangDetected`).
- **Cause (observed, repeated):** server startup cost. Large Verse files of data-as-code were the main factor:
  three 545-713 KB files of giant if-chain functions (not OnBegin data) pushed activation past 30 s; stubbing
  them locally let the launch activate in 27.6 s. Other contributors: big literal data built in `OnBegin` before
  the first `Sleep`, and ~15 whole-level tag scans in begin-play code. A layout file that grew from 89 KB to
  391 KB of nested literals caused the 45 s hang. A beacon-timeout override and "press Join fast" did not help.
- **Fix / avoid:** split generated data files into chunks (that project used ≤ ~150 KB per file, with a
  generator guard), drop unread data, build lazily in small steps with `Sleep(0.0)`, move bulk data out of
  Verse, and resolve world lookups once per zone activation instead of per tick or in begin code. Treat any
  change that adds more than ~100 KB of Verse literal data as a startup suspect and launch it locally first.
  Keep within the staged-file cap too (`get_skill('uefn-scene-building')`).
- **Control first:** launch a blank island on the same machine. Blank passed (content active 0.004 s after the
  cook) while the big island failed, which ruled out Epic's backend.
- **Not proof:** a "pass" that joined an idle server left in PreGame via Refresh. Require fresh launches both
  ways before blaming a change. A timeout can also auto-reconnect ~3 s later and the client joins normally;
  check the client before calling the playtest failed.
- **Confidence:** repeated (many launches over two weeks).

### P2. Hangs that no changelist explains

- **Symptom:** every new version froze ~45 s after start; four bisect splits found nothing; the control, a
  re-upload of the last good version's exact inputs, hung too, while the original upload still started.
  Identical inputs produced different memory peaks (189,173,339 vs 189,184,147 bytes).
- **Cause (observed):** local editor state on the uploading machine after an editor crash; a build cooked on a
  second machine started fine. (A second, later hang was real content; do not merge cases.)
- **Fix / avoid:** first test on a new hang: relaunch the last good published version (environment vs
  content), and re-upload the last good inputs, in parallel with any split. Compare exact peak bytes: same
  inputs with different bytes means it is not content. Cook once on a second editor. Bisect in local sessions
  where possible (faster than uploads). After an editor crash on the uploading machine, move its cache folders
  to quarantine (never delete) before trusting later uploads **(verify)** which folders.
- **Confidence:** repeated (2 cases).

### P3. First Play after a new upload hangs ~5 minutes

- **Symptom:** the client joins, then sits in `DownloadContent ... Content Beacon: server generating manifests`
  until travel releases at ~299-314 s. A second Play often released at ~41 s.
- **Cause (observed):** server-side preparation of a freshly uploaded version. A fresh client restart helped
  sometimes but did not prevent it.
- **Fix / avoid:** expect ~5 minutes on the first Play of every new version; wait or Play again. Do not report
  it as a startup regression.
- **Confidence:** repeated (5 of 6 first Plays in one day).

### P4. Short server cook: memory calculation `sampled=1`

- **Symptom:** the memory calculation sampled 1 location instead of ~1,190, walked ~19.6k world packages
  instead of ~22.9k, and read ~157 MiB instead of ~180 MiB. The island still rendered in a session. The local
  upload log showed no error.
- **Cause (resolved as a server flake):** the result followed the uploaded module's version number, not the
  content (broken/healthy in a repeating pattern across two machines), and identical content re-uploaded came
  out healthy. Several "this change breaks the cook" bisect steps that night were coincidences.
- **Fix / avoid:** read every version's memory calculation; treat `sampled` far below normal (that project used
  < 100) as an incomplete run, never a data point. Re-upload; the server deduplicated identical content and
  returned the old broken version, so change a build stamp to force a new cook. Never blame a change from one
  short cook; repeat the step.
- **Confidence:** repeated (6 broken versions in one night).

### P5. Comparing memory numbers

- **Compare like for like:** an upload memory calculation on one machine (74,070) was wrongly compared with a
  different method on other machines (57-60k) and reported as a regression; the same machine's previous run
  was 76,171. Compare only runs of the same method and machine.
- **What it reads (43.00, observed):** the calculation read the cooked module, so loading or unloading layers
  in the editor beforehand changed nothing. The log printed one line, `Memory calculation complete: peak=...`
  in bytes (earlier builds: `reporting peak=`), with no separate Verse/Assets rows; watchers must accept both
  forms. That project read the result as a share of a 300 MiB budget; the hosted page describes a
  100,000-unit bar **(verify)** which your build reports.
- **Things that moved the peak (one project):**
  - Actors set non-spatial (`IsSpatiallyLoaded=false`) are charged in every cell (one set cost ~2.9k units).
  - One always-loaded, unlayered placed actor whose class had a hard dependency on the project's compiled
    Verse package pulled the whole compiled Verse debug data in: ~180 MiB jumped to ~621 MiB. Removing its
    Verse tag alone did not fix it; removing the actor set did. Check a new always-loaded actor's class
    dependency closure, not only its tags.
  - Putting movable lights on a runtime layer lowered the target cell but raised the island peak in another
    cell. A/B lights separately, and always compare the island peak cell.
  - A run with Verse charged on every tagged actor (220,167, failed) happened once and was never explained;
    a guard script that flags such runs before any push was the reliable answer.
- **Method:** bisect by removing the whole added set first, then narrow, with test uploads one change at a
  time; two plausible single suspects were wrong in a row.
- **Upload gotcha:** a private-version upload with a long description failed (`commit message too long`) and
  created no version. Keep labels short.
- **Confidence:** repeated.

### P6. A memory calculation in progress blocks Verse builds

- **Symptom:** after an upload, while Launch Memory Calculation waited on "fetching manifests", every BuildAll
  returned but no compile started (25+ minutes). Gates run in that window proved nothing.
- **Fix (observed):** pressing Done on the `Private version has been created!` dialog abandoned the stuck
  calculation and the queued build ran (SUCCESS in 1.5 min). The calculation can stall again if re-requested.
- **Avoid:** a compile gate only counts once the log shows its own `Verse compile starting` after
  `Memory calculation complete`. Unsticking the calculation itself: `get_skill('uefn-performance-audit')`.
- **Confidence:** repeated (2 uploads).

### P7. A compile during a client join kicks the client

- **Symptom:** a PC client still joining a session fell back to the lobby when a BuildAll ran. Already-joined
  sessions survived compiles.
- **Fix / avoid:** hold compiles from Launch Session until the tester is in game, and around Stop Session.
- **Confidence:** observed once.

### P8. "Saved progress is unavailable for this island"

- **Symptom:** clients showed `WE HIT A ROADBLOCK: Saved progress is unavailable for this island ...
  (errors.com.epicgames.common.processing)`; launches stuck at `Synchronizing project metadata 0%`; beacons
  timed out. A machine on a different account was unaffected. No persistable shape had changed.
- **Fix (observed):** close the editor cleanly, close the stale disconnected Fortnite client, reopen, launch once.
- **Avoid:** treat it as transient first. Do not reset saves or change persistence code for it.
- **Confidence:** observed once (3 machines at the same time).

### P9. Repro sessions leave hidden modals

- **Symptom:** after a Launch Session repro, the log frame counter froze, a queued BuildAll never started and
  Epic MCP init timed out. `get_editor_dialogs` reported 0 dialogs.
- **Cause (observed):** a runtime-error notice window and two nested "reload package?" prompts for an actor
  reverted on disk during the session. Only a per-window desktop screenshot found them.
- **Fix / avoid:** after any session or repro, take a window screenshot to confirm no prompt remains before
  handing the editor on. Decline in-place reload prompts for World Partition actors (reload crash risk); treat
  that actor as no-save until the next normal relaunch. Hidden-modal procedure: `get_skill('uefn-editor-dialogs')`.
- **Confidence:** observed once.

### P10. One Verse runtime error halts all Verse for the session

- **Symptom:** some interactions dead (all Verse-driven ones), native ones (blinds, fire toggles) fine, for the
  rest of the session. Bisecting the day's changes found nothing.
- **Cause (observed):** an unrecoverable Verse runtime error when a player left: the code subscribed a method of
  a temporary object (`X{}.OnRemoved`). After it, no Verse ran. An idle kick and rejoin counted as a leave and
  confounded one test.
- **Fix / avoid:** when interactions die partially, check for the unrecoverable-runtime-error popup or the
  `[Verse Runtime Errors]` log section before backing anything out. Subscribe stable functions; search for
  `Subscribe(...{}.` patterns. Test in a fresh session with no leave or rejoin.
- **Confidence:** observed once. Runtime-limit errors from large spawns are covered in Scene Graph kit skills.

### P11. Logs that cannot witness server Verse

- A Fortnite client log does not contain server Verse prints. "0 print lines in the client log" is not evidence
  that server code did not run. A Launch Session from the editor writes server `LogVerseFramework` lines to the
  editor log (`UnrealEditorFortnite.log`); use that, or a player-visible cue.
- If your project gates log verbosity at runtime (for example a debug flag turned on by a manager device), early
  `OnBegin` lines at Normal level can be dropped for every device; only Error-level lines always print. A
  missing startup line is not "disabled".
- Check which map loaded (the `LoadMap` line) before trusting a startup timing; one "1.5 ms first GC" was measured
  in an empty edit map.
- **Confidence:** repeated.

---

## Playtest automation, comparisons and environment

### P12. Agent input does not reach the Fortnite client

- **Symptom:** keyboard and mouse sent by a computer-use helper (`SendInput` with virtual keys, no scan-code mode)
  were ignored by the Fortnite client; the helper's self-test only proved that it sent input. On one machine it
  could not press lobby Play on a private code or operate in-session menus.
- **Observed:** another machine's input path did drive a real client (walked, got prompts, opened checkout). The
  cause on the failing machine (raw input, anti-cheat or UIPI) was not established; do not assume one.
- **Fix / avoid:** test input end to end on each machine before relying on it; route input-dependent checks to a
  machine or person proven to work. Sessions that need no input (devices printing results) still work. The
  hosted runner's input requirements: `get_skill('uefn-playtesting')`.
- **Confidence:** repeated (2 machines failed, 1 worked).

### P13. Hitches and FPS that are not regressions

- First-travel hitches after a debug teleport were zone streaming, not code. Walk in, or let the zone load fully
  before measuring.
- A 3-6 fps "regression" between sessions vanished when the old version was replayed in the same client session
  as the new one (both ~49-55 fps). The frame-counter method had about ±2 fps noise, and client uptime, server
  instance and lighting/time state shifted results by several fps. Measure before and after in one session, or
  carry a control.
- **Confidence:** observed once each.

### P14. Fortnite update windows

- During a Fortnite/UEFN update window, a closed or crashed editor may not reopen: one clean close + reopen
  stuck at UEFN Home (`servers undergoing maintenance` plus `new UEFN version available`) while an earlier
  reopen had worked. Keep editors open through the window; do session work (push, upload, Launch Session)
  before it starts. Sessions and uploads were blocked for hours while Epic services were down.
- A relaunch through the launcher after a release silently auto-updated the editor; the next build at head
  failed (61 x 3588 for locals named `Last`, `get_skill('uefn-verse-pitfalls')`). Before a planned close, check
  for a pending update and prepare compile fixes. Mixed editor versions need fixes that compile on both.
- After the version change, re-verify tool names (C16 in crashes-and-relay.md).
- Install failures: `get_skill('uefn-epic-update-troubleshooting')`.
- **Confidence:** repeated (one window, several observations).

### P15. Live pushes

- Partial (Verse-only) pushes were the normal fast path. One dropped the running session; the fallback was a full
  content update and a relaunch.
- A Verse-only push was refused while content changes were pending; a half-built widget (empty binding condition,
  `Condition ' => ()': The condition path is invalid`) failed local validation, stopped the running game and
  blocked everyone's push. Save only widget states that compile.
- **Confidence:** observed once each.

### P16. Syncing under an open editor

- Syncing and reloading changed packages in the open editor generally worked; a close and reopen was not needed
  for a memory calculation or most syncs.
- Close and reopen was needed when another machine's change deleted external actors the editor held (a CLI sync
  hung on those deletes), and when new external-actor packages arrived from another machine (0 of 8 appeared).
- The editor's revision-control connection dropped after ~3600 s idle; reconnect before an in-editor sync.
- A normal sync silently keeps writable files that were never opened; check for writable-but-unopened files
  (reconcile preview or `p4 diff -se`) before trusting "synced to head". Revision control in general:
  `get_skill('uefn-p4')`.
- **Confidence:** repeated.

### P17. Persistence before publish

- In that project, before publish, player persistence survived stop-game / start-game and leave + rejoin while the
  edit session stayed up, and was lost when the session itself stopped (the project lead's statement, not confirmed by Epic; **(verify)**).
- A loss inside one live session was always a code bug there; read the save counters before blaming the platform.
  A restore gap caused by `if (not CommitFn[...])` rolling back the commit is in
  `get_skill('uefn-verse-transactions')`. Persistence rules: `get_skill('uefn-multiplayer-state')`.
- **Confidence:** repeated.

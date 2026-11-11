# Crashes, hangs and relay behaviour (C1-C16)

Observed on one very large World Partition island, UEFN 42.20-43.00, mostly through the uefn-mcp Python
relay (`run_editor_python`) and Epic's UEFN MCP. A modal that blocks the game thread is not a crash: handle it
with `get_skill('uefn-editor-dialogs')` first.

General rules these entries add up to (recommendations, not Epic rules):

- One heavy operation per relay call (delete, import, Blueprint compile, Blueprint save, whole-level scan),
  then `get_editor_dialogs`, then a readback.
- No relay call while a Verse compile is in flight, for ~30 s after `Script linking completed`, or while a
  map is reloading.
- Run risky experiments (sequencer, Niagara, map switches, reparenting) in a scratch map or a second project,
  not in the editor that holds everyone's unsaved work. Save before the call.
- After a crash, exactly one person or agent relaunches. Do not accept a crash package-restore prompt for
  packages you cannot attribute (see S5 in saves-dirty-and-devices.md).

---

### C1. Scripted map switch crashes with "World Memory Leaks"

- **Symptom:** `EditorLoadingAndSavingUtils.load_map` (or `LoadMap`) from relay Python on a long-running
  editor with the big level open crashes: `Fatal ... EditorServer.cpp ... 'World Memory Leaks'`, or
  `StaticShutdownAfterError`.
- **Cause (observed):** the relay's persistent Python namespace kept a strong reference to the old World
  (a helper script left a top-level `_w = unreal.EditorLevelLibrary.get_editor_world()`). The log showed
  `GCObjectReferencer -> FPyReferenceCollector` holding the level package, so the old World could not be
  garbage-collected.
- **Fix / avoid:** before any scripted map switch, inspect the relay namespace; anything beyond the relay's own
  baseline keys (in that client: `__builtins__`, `__warningregistry__`, `unreal`) means stop. A client update
  that stops leaking globals plus a freshly started editor made the switch work (verify on your client
  version). Long-running editors keep old references until restarted. Prefer a second editor or project for
  other maps. To free locked packages for a sync, close and reopen normally instead of switching maps.
- **Confidence:** repeated (2 crashes, then a passing canary after the fix).

### C2. Relay state leaks between calls

- **Symptom:** a mesh import silently used the wrong collision setting; later, every relay caller on that
  editor broke at once.
- **Cause (observed):** module-level variables persist between relay calls (a leftover `COLL=False` changed
  the next import). A script that defined a top-level `compile` shadowed the builtin for everyone sharing
  the relay.
- **Fix / avoid:** pass every parameter explicitly; wrap work in a uniquely prefixed function
  (`def _job_run(): ...; RESULT = _job_run()`) and `del` helpers at the end. Never assign to builtin names
  (`compile`, `open`, `len`, `type`, `id`, `list`, `dict`, `input`, `format`, `filter`, `map`, `sum`,
  `min`, `max`). Read back import settings after each import. When all relay calls start failing
  together, suspect a shadowed builtin first.
- **Confidence:** repeated (2).

### C3. Relay `check_validation` hangs the game thread

- **Symptom:** the editor stops responding; the log only repeats
  `LogSolGeneratedClass: Incorrectly named Verse sub-object`; an untitled window appears; no summary prints.
- **Cause (observed):** a tool defect on a very large level (filed with the tool), not the content. One
  earlier run recovered on its own.
- **Fix / avoid:** on very large levels, do not run validation through the relay. Use the validation and Map
  Check that run as part of opening the level, or the editor UI. On a hang, collect other users' unsaved
  edits, then close without saving.
- **Confidence:** repeated (2 hangs, each cost a close and reopen). **(verify)** on current client versions.

### C4. Console Map Check right after a large save crashes

- **Symptom:** access violation in the engine on a relay-sent `MAP CHECK` console command issued right after a
  ~50-package save. The saves were already on disk.
- **Fix / avoid:** take Map Check from the next level open, not as a relay console command in the same
  session right after a big save. Read back the saved packages after the relaunch.
- **Confidence:** observed once.

### C5. Reparenting a Blueprint through the relay crashes

- **Symptom:** crash on `BlueprintEditorLibrary.reparent_blueprint(<new unsaved WBP>, VerseUIUserWidget)`
  after the widget failed to compile under the wrong `UserWidget` parent.
- **Fix / avoid:** create a Verse-exposed widget from `VerseUIUserWidget` from the start. If a reparent is
  unavoidable, do it in a separate project or in the editor UI after saving everything.
- **Confidence:** observed once.

### C6. Sequencer scripting crashes the editor

- **Symptom A:** `LowLevelFatalError "Pure virtual not implemented (UMovieSceneTrack::CreateNewSection)"`, script
  stack in `MovieSceneTrackExtensions.AddSection`, on a Niagara/FX track.
- **Cause A:** some track types have no section factory, so a generic `track.add_section()` aborts the process.
- **Symptom B:** `EXCEPTION_ACCESS_VIOLATION reading 0x48` right after several
  `LogMovieScene: Mismatch in property evaluation. NiagaraComponent is not of type: BoolProperty`.
- **Cause B:** a Bool property track bound to a `NiagaraComponent`.
- **Fix / avoid:** never call `add_section()` generically; create sections the type-specific way, or keep the
  track's existing section and set its range. Never bind a property track to a Niagara component. Save
  before any sequencer script. After two sequencer crashes, stop scripted sequencer experiments in that
  editor and move them to a scratch map or project. Unsaved work in the editor was lost both times.
- **Confidence:** repeated (2 crashes, two different causes). Sequencer jobs through Epic's MCP:
  `get_skill('uefn-production-loops')`.

### C7. Relay call during a compile, link, GC or map reload crashes

- **Symptom:** `EXCEPTION_ACCESS_VIOLATION` (one `reading 0x0`, one in `python311`) 2-10 s after a Verse compile
  linked, while a garbage collection purged ~63k objects. In one case a Blueprint save in that window wrote
  the Blueprint with all its Verse tags stripped. In another, a read-only relay call landed while the level
  was reloading after "Rebuild Verse And Reload" on a Verse Validation dialog.
- **Cause (observed, near-confirmed by repetition):** relay work (Blueprint compile/save, asset save, property
  sets, schema/describe/metadata queries) running while Verse classes are being reinstanced and GC runs.
- **Fix / avoid:** before each relay call, read the editor log tail. Hold relay calls from
  `Verse compile starting` until 30 s after `Script linking completed`, and until a map reload finishes.
  Compiles themselves are fine during a live edit session. After a relaunch the editor may write to a
  numbered log (`..._2.log`); read the newest log by write time, or the old one falsely looks quiet.
- **Confidence:** repeated (3 crashes).

### C8. Reusing handles across a Blueprint compile crashes

- **Symptom:** access violation with `python311` in the stack, ~1.4 s after a relay Blueprint compile + save.
- **Cause (observed):** the script held Python wrappers for Blueprint subobject data across
  `compile_blueprint` (which replaces them) and used them again in the same frame.
- **Fix / avoid:** `compile_blueprint` in its own relay call; re-gather component/subobject handles after any
  compile; never reuse them.
- **Confidence:** observed once.

### C9. Delete plus same-name reimport in one call: "Loading is stuck"

- **Symptom:** editor crash, AsyncLoading `Loading is stuck`, after one relay call ran `delete_asset` three
  times and then imported an FBX to the same path.
- **Cause (observed):** the async loader waited on a package that was deleted and recreated in one call.
- **Fix / avoid:** deletes, renames and same-name reimports go one per relay call with a readback in between.
  Prefer importing under a new name over delete + reimport.
- **Confidence:** observed once.

### C10. Concurrent heavy operations from several callers

- **Symptom:** crash when, within one frame window, one caller force-deleted an asset (with GC), another
  compiled and saved a Blueprint, and a third ran an all-actor scan.
- **Fix / avoid:** serialize heavy operations on a shared editor (one owner at a time, announced, short TTL
  lock). Bound scans to a box or a list, never every actor. Coordination patterns for many agents on one
  editor are crew process, not engine behaviour (verify against your crew skill).
- **Confidence:** observed once.

### C11. GPU descriptor crash during a long import session

- **Symptom:** `Fatal error: D3D12BindlessDescriptors.cpp:249 - Hit D3D12 device limits on descriptors ... heap of size 1000000`
  during a bulk import, after ~45 material-instance saves.
- **Cause (observed):** in UEFN every asset save opens a save-progress window (a new swap chain) and renders a
  thumbnail. The editor had been up ~3 h with a play session, Timing Insights and the Spatial Profiler open.
  Unsaved imported meshes were lost; saved assets survived.
- **Fix / avoid:** bulk imports start from a fresh editor with no session or profilers open; import in chunks
  of ~35-45 saves; save and restart the editor between chunks.
- **Confidence:** observed once. Numbers are that machine's.

### C12. A "read-only" scan freezes the editor

- **Symptom:** game thread frozen 10+ minutes by a read-only relay scan; a second scan queued behind it.
- **Cause (observed):** the script called `get_dirty_map_packages()` once per actor (~14k full package walks).
- **Fix / avoid:** fetch expensive lists once, then match in Python. Estimate the cost of a scan before
  running it on an editor someone else is using.
- **Confidence:** observed once.

### C13. Relaunch that comes up without Python, or at UEFN Home

- **Symptom A:** after an automated relaunch, the relay port and Epic MCP are both dead (Epic MCP answered
  404). The log says `Python disabled via CVar Engine.Python.IsEnabledByDefault`, and the project's
  `init_unreal.py` did not run.
- **Cause A (observed):** a relaunch script force-killed the process tree (`taskkill /F /T`) and started the
  bare editor with no Python argument. That script also cleared live `.verse` files by default.
- **Fix / avoid A:** after any relaunch, check the log for `Python disabled` before debugging the relay.
  Prefer the client's current `launch_editor` path (`get_skill('uefn-tool-contracts')`) and confirm what a
  relaunch tool does before using it. (Separate known issue with the same look: UEFN MCP Toolsets blocking
  `init_unreal.py`, in `get_skill('epic-valkyrie-mcp')`.)
- **Symptom B:** starting `UnrealEditorFortnite-Win64-Shipping.exe "<Project>.uefnproject"` opens UEFN Home /
  Recent Projects; the project argument is ignored.
- **Fix / avoid B:** open the project from the Recent Projects tile (a double-click; one click only selects
  it). Prove the level loaded with a screenshot of the world name, not with memory growth. **(verify)**
  whether opening the `.uefnproject` file through its file association behaves differently.
- **Confidence:** A observed once; B repeated (2 machines).

### C14. Whole server crashes from a movement ability

- **Symptom:** the entire play server crashed when an item applied a jump boost.
- **Cause (observed, not fully isolated):** `fort_ability_attribute_modifier_span` on
  `fort_ability_attribute.Gravity` (Multiply 0.4, 60 s), refreshed on re-use (which cancels the live span).
  It was the only Gravity user; Speed and MaxHealth spans in the same code were fine. Unresolved whether
  applying or cancelling the span is the trigger.
- **Fix / avoid:** avoid Gravity attribute spans; a small Speed span replaced it. Reproduce server crashes
  only in a private test version, never on a session other people are using.
- **Confidence:** observed once. **(verify)** on your build.

---

## Tool results that look like success

### C15. Hosted `compile_check` reports 0 errors on broken Verse

- **Symptom:** hosted `compile_check` returned 0 errors with `cleanBecause="source-diagnostics-empty"` on Verse
  that had a syntax error and a missing `using`. Seen in 3 runs.
- **Fix / avoid:** treat a hosted 0 as clean only when `cleanBecause="source-silent-after-package-analysis"`
  (re-run until it says that). Neither hosted nor offline checks replace a native editor BuildAll before
  submit. The opposite case (LSP-only false `Await()` errors) is in `get_skill('uefn-verse-pitfalls')`.
- **Confidence:** repeated (3). **(verify)** field names on your client version.

### C16. After an update, Epic MCP calls succeed but do nothing

- **Symptom:** after moving to 43.00, a programmatic
  `execute_tool('ValkyrieToolset.VerseToolset','BuildAll','{}')` logged `Toolset not found`, compiled nothing,
  and still returned a normal-looking result string.
- **Cause (observed):** toolsets were renamed in that release (`VerseToolset.VerseToolset`;
  session and device tools under `ValkyrieFortniteToolset.*`; fields under `VerseFieldsToolset.*`;
  `ValkyrieToolset` kept only Entity, Prefab and ValkyriePython).
- **Fix / avoid:** after any Epic version change, re-list tools (`call_epic_mcp` `action=list`) and re-verify
  every name your gates use. Prove a compile ran by the log line `LogValkyrie: Verse compile starting` for that
  call, then the finish line. Live names come from the list, not this page (`get_skill('epic-valkyrie-mcp')`).
- **Confidence:** observed once (43.00). The names above are that build's **(verify)**.

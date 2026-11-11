---
name: uefn-editor-production-pitfalls
description: Symptom-first catalogue of UEFN editor and session failures seen in months of daily production on one very large World Partition island (tens of thousands of external actors, ~950 Verse files, many agents driving one editor through a Python relay), with the observed cause, the fix or avoidance, and how often it was seen. Covers editor crashes from relay/MCP operations (map switch, check_validation, Map Check, reparent, sequencer scripting, compile plus query, delete plus reimport, long import sessions), saves that strip or null Verse devices and references, dirty-package traps (Launch Session saves, auto-dirty, edits that never dirty), upload validation that is stricter than the editor build, data layers (loaders, editor toggles, ground and references across layers, devices that cannot be layered), launch stalls, first-Play hangs, short server cooks, memory-calculation comparisons, logs that cannot witness server Verse, playtest input limits and Fortnite update windows. Use it when the editor crashes or hangs during scripted work, when a placed device or reference is silently broken after a save, when a session will not start or a first join hangs, when a memory number jumps, or before planning bulk scripted edits on a large shared level. Hosted skills already cover dialogs, Verse compile traps, update installs and memory measurement; this skill adds only what they lack and points to them.
---

# uefn-editor-production-pitfalls

Generic catalogue, distilled from one studio's lessons log (UEFN 42.20 to 43.00, October to November 2026)
on a single very large island edited around the clock by several people and AI agents, most of them through
the uefn-mcp Python relay. Every entry says what was **observed**, how many times, and what fixed it.

- **observed once** = one incident with a clear cause; **repeated** = seen two or more times (count given).
- **(verify)** = may be version-specific or this project's setup; re-check on your build before relying on it.
- Numbers are one project's measurements, not Epic limits. Names like `SM_<Name>`, `/<Project>/...`,
  `L_<Scratch>` are placeholders.

## Scope

This skill is the triage index for editor and session behaviour. It does not repeat these:

| Need | Skill |
|---|---|
| A modal blocks the game thread, relay `game-thread timeout`, Save Content / Verse Build Errors / Verse Validation Errors / Make Assets Private dialogs | `get_skill('uefn-editor-dialogs')` |
| "Missing Verse classes" reload procedure, Verse compile traps, 43.00 `Last` (3588), crash after Epic-MCP BuildAll | `get_skill('uefn-verse-pitfalls')` |
| Failure-context rollback (`if (not Fn[...])` undoing a side effect) | `get_skill('uefn-verse-transactions')` |
| Fortnite/UEFN update will not install, publish/portal errors, pak and descriptor-file launch errors | `get_skill('uefn-epic-update-troubleshooting')` |
| The five memory measurements, stuck Launch Memory Calculation classifier | `get_skill('uefn-performance-audit')` |
| Lowering the memory bar, zone spawners, 43.00 data-layer overcount | `get_skill('uefn-memory-reduction')` |
| Staged `.verse` cook cap (`candidate_handler_too_many_staged_files`), custom-component memory | `get_skill('uefn-scene-building')` |
| Playtest runner, evidence kinds, what a screenshot can prove | `get_skill('uefn-playtesting')` |
| Which tool does what, `check_verse_file_budget`, `get_editor_dialogs` | `get_skill('uefn-tool-contracts')` |
| Epic MCP toolsets, live tool list, Python toolsets | `get_skill('epic-valkyrie-mcp')`, `get_skill('uefn-python-scripting')` |
| Character, NPC definition, skeleton and animation-preset failures | `get_skill('uefn-character-import')`, `get_skill('uefn-character-animation')` |

Detail lives in three references:

- [crashes-and-relay.md](references/crashes-and-relay.md) (C1-C16): editor crashes and hangs, relay and tool behaviour.
- [saves-dirty-and-devices.md](references/saves-dirty-and-devices.md) (S1-S26): saves, dirty state, placed Verse devices, asset and upload validation.
- [layers-sessions-and-playtests.md](references/layers-sessions-and-playtests.md) (L1-L10, P1-P17): data layers and streaming, launches, cooks, memory numbers, logs, input, updates.

## Method: triage in this order

1. **Is the editor blocked, not crashed?** Run `get_editor_dialogs`, then a per-window desktop screenshot.
   A frozen log frame counter with queued work that never starts is usually a hidden modal (P9). Follow
   `uefn-editor-dialogs`. Never re-run a timed-out mutating call.
2. **Did it crash?** Note the last relay call and the last log lines (compile, link, GC, map load, save).
   Match against C1-C14. One person or agent owns the relaunch; nobody else relaunches.
3. **Did a save damage something?** Before saving anything else, compare the package against its previous
   depot revision: byte size, class/Script path, reference list. See S1-S4.
4. **Is it only broken in a session?** Editor checks load every data layer and see only editor collision.
   Check layers, streaming refs, loaders and runtime-only devices (L1-L10).
5. **Is it the content or the environment?** Before bisecting changelists, run a control: a blank island
   launch, or a re-upload of the last good inputs, or the same build cooked on a second editor (P1, P2, P4).
6. **Is the measurement comparable?** Same method, same machine, same session, full sample count (P4-P6, P13).

## Symptom index

| Symptom | Go to |
|---|---|
| Crash `World Memory Leaks` / `StaticShutdownAfterError` on a scripted map switch | C1 |
| Every relay caller suddenly fails, or a script inherits a setting it never set | C2 |
| Relay `check_validation` hangs the game thread; log repeats `Incorrectly named Verse sub-object` | C3 |
| Access violation on a console Map Check right after a large save | C4 |
| Crash on `reparent_blueprint` of a new widget | C5 |
| `Pure virtual not implemented (UMovieSceneTrack::CreateNewSection)`, or AV after `NiagaraComponent is not of type: BoolProperty` | C6 |
| AV in `python311` seconds after `Script linking completed` or during "Rebuild Verse And Reload" | C7 |
| AV 1-2 s after a scripted Blueprint compile + save | C8 |
| `Loading is stuck` (AsyncLoading) after delete + same-name reimport | C9 |
| Crash when several callers ran heavy operations at the same moment | C10 |
| `D3D12BindlessDescriptors.cpp ... Hit D3D12 device limits on descriptors` during a bulk import | C11 |
| A read-only scan freezes the editor for many minutes | C12 |
| After a relaunch, relay and Epic MCP are dead; log `Python disabled via CVar Engine.Python.IsEnabledByDefault` | C13 |
| Relaunched editor opens UEFN Home instead of the project | C13 |
| Whole server crashes when a movement ability fires | C14 |
| Hosted `compile_check` says 0 errors but the editor build fails | C15 |
| Epic MCP BuildAll "succeeds" after an update but nothing compiled (`Toolset not found` in log) | C16 |
| Placed Verse device lost its class data and references after a save; package much smaller | S1 |
| Other machines see missing Verse classes on devices you did not touch | S2, S18 |
| Device `Script` is null after a class change, a hot compile, or a session launch | S3 |
| A material override or reference silently became NULL after someone saved | S4 |
| Upload refuses because packages are dirty, and you cannot check them out | S5 |
| A temporary test edit or runtime state (damage, health) ended up saved to disk | S6 |
| Compile tool saved other people's unsaved work | S7 |
| Scripted move/property edit "saved" but nothing changed on disk | S8 |
| A script timeout did not stop a save loop; thousands of packages opened | S9 |
| `Missing Verse class` modal after renaming a mesh | S10 |
| Build breaks after deleting an asset with zero referencers | S11 |
| A placed thing is just gone, with no error anywhere | S12 |
| An actor exists on one machine only | S13 |
| Binary grep says a component is missing, editor says it is there | S14 |
| Widget Verse fields work in-session but give 3506 errors on a fresh editor open | S15 |
| Cannot set an `ESlateVisibility` literal on a widget binding by script | S16 |
| `@editable` device ref stays None even when picked by hand | S17 |
| `hard references a missing package` on everyone's launch but the author's | S18 |
| Upload stops at Make Assets Private / Save Content on new assets | S19 |
| Editor build clean, upload fails `Illegal property override` or `Disallowed reference` | S20 |
| Level Sequence spawnables rejected by validation | S21 |
| Players spawn as a sky camera with no avatar | S22 |
| Scripted static build saved as Movable; merged meshes lost their tints | S23 |
| After LOD generation, weapon hits or traces miss a mesh that renders fine | S24 |
| Someone's half-edited Verse broke your build; `error 3005 invalid relative module` after removing a folder | S25 |
| `create_asset` landed outside the project; no Custom HLSL in Niagara | S26 |
| Content on a new data layer never appears in game | L1 |
| Loaded data layers in the editor and cannot put them back | L2 |
| Player falls through the world at a district or layer edge | L3 |
| Placed Verse device refuses a data layer | L4 |
| Prop Manipulator gets no events from props on a runtime layer | L5 |
| Map Check runtime-layer mismatch; device refs null in game | L6, L7 |
| Device `is_spatially_loaded` reads differently after a fresh editor | L8 |
| Nested creative prop found by tag but positioned at the origin | L9 |
| Opening cleared in the editor but still blocks in game | L10 |
| Session will not auto-start; beacon `Connection TIMED OUT` after the cook | P1 |
| Every machine fails to start a session at once | P1, P2 |
| New code hangs or freezes but the changelists do not explain it | P2 |
| First Play after an upload sits ~5 min in `server generating manifests` | P3 |
| Memory calculation `sampled=1`, ~15% fewer packages, suspiciously low peak | P4 |
| Memory went up or down by a lot between two runs | P5 |
| BuildAll returns but no compile starts after an upload | P6 |
| Joining client kicked to lobby during a compile | P7 |
| `Saved progress is unavailable for this island` + metadata sync stuck at 0% | P8 |
| Editor frozen after a repro session, no dialogs listed | P9 |
| Some interactions dead, native ones fine, for the rest of the session | P10 |
| "No Verse print lines" in a client log | P11 |
| Agent input does nothing in the Fortnite client | P12 |
| FPS or hitch regression between two playtests | P13 |
| After an update window the editor will not reopen, or reopened on a new version | P14 |
| Live push dropped the session, or push refused | P15 |
| Open editor does not pick up synced deletes or new external actors | P16 |
| Persistence lost between test runs before publish | P17 |

## Key facts (observed; verify on your build)

- The relay Python namespace persists between calls on one editor. Globals, shadowed builtins and held
  `World` references carry over (C1, C2).
- A save writes whatever the editor holds. If a class failed to load or a referenced asset is not synced,
  the saved package silently loses that data and still passes validation (S1, S2, S4).
- A hot compile can null a live device's `Script` while the saved package is fine. Judge staleness only after
  a fresh open; replace a device only if it is still null then (S3).
- Launch Session saves dirty packages and can check out and re-save assets (S6, S2).
- Upload validation is stricter than the editor build and the changed-package validator (S20, L7).
- Editor checks see every data layer loaded and only editor collision (L1, L3, L10).
- Server startup cost is dominated by large Verse literal/code files and begin-play world scans (P1).
- A memory calculation is only comparable to the same method on the same machine with a full sample count (P4, P5).

## Verification: what counts as proof

| Claim | Proof | Not proof |
|---|---|---|
| A scripted edit landed | Package in the dirty list before save, then a depot diff or byte/mtime change | The script returned OK; a submit that "reverted unchanged" |
| A device is healthy | Native Details panel or asset-registry dependencies after a fresh open; byte size close to its last good revision | A Python `assetForEditor` read after a fresh load (reads NULL for every wrapper, S1) |
| Wiring is safe in game | Map Check with 0 new errors plus a session step | Changed-package validator clean (L7) |
| Content shows in game | A session frame where it streams in by its loader | Visible in the editor viewport |
| Access/collision fixed | A runtime walk-through | An editor capsule sweep (L10) |
| A compile ran | The log's `Verse compile starting` for that call, then the finish line | A tool's success string (C16, P6) |
| Verse clean | Native editor BuildAll 0 errors | Hosted check with `cleanBecause="source-diagnostics-empty"` (C15) |
| Memory changed | Two full runs, same method and machine, `sampled` in the normal range | One run, or runs from different methods (P4, P5) |
| A changelist caused a regression | Fresh-launch A/B both ways, after a control run | A pass that joined an idle old server (P1) |
| Server Verse ran | Server or editor-session log, or a player-visible effect | Absence of prints in a client log (P11) |

## Pitfalls (the ten that cost the most)

| Symptom | Cause | Fix |
|---|---|---|
| Devices stripped for everyone after one push | Editor that had not rebuilt Verse saved device actors | Rebuild before saving devices; diff bulk pushes; restore last good bytes (S2) |
| Continue on a Verse modal, then save | Class failed to load at save time | Never Continue or save; fix the class; restore bytes, do not re-save (S1) |
| Map switch from a script crashed the editor | Leftover relay globals hold the old World | Check the relay namespace first, or use a second editor or project (C1) |
| Crash seconds after a compile | Relay call during compile/link/GC or map reload | No relay calls from compile start until 30 s after link (C7) |
| Sequencer script killed the editor | Generic `add_section`; property track on a Niagara component | Type-specific section creation; experiment in a scratch map (C6) |
| New layer content missing in game | No loader drives the layer | Name the loader in the same change (L1) |
| Fell through world at runtime only | Ground owned by a neighbour's layer | Same-layer or always-loaded ground plus a runtime step-out (L3) |
| Session never starts | Large data-as-code Verse files and begin-play scans | Split files, lazy build, blank-island control (P1) |
| A day lost bisecting | Server cook flake or local state, not content | Control run first; re-stamp and re-upload on `sampled=1` (P2, P4) |
| Unknown dirty packages discarded | Assumed they were leftovers | Ask who owns them; save or keep; never clear others' dirty flags (S5) |

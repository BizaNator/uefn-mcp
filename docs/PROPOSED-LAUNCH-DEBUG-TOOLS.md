# Proposed uefn-mcp tools — launch-debug + editor-lifecycle automation

Distilled from a multi-hour real launch-hang investigation (2026-07-20). These are the manual
primitives that made the debug loop work; promoting them to first-class MCP tools would let ANY
model (or a `/loop`) run the isolate-and-fix cycle without hand-rolled PowerShell/bash each time.

## A. Editor lifecycle (highest value — every iteration needs these)
1. ✅ **`launch_editor`** — start UnrealEditorFortnite AND ensure the project actually OPENS (not the
   project browser). Wraps `client/relaunch_editor.ps1`; waits until `:1962` / `:8765` listen.
   Skips if this island is already armed. Session 0 uses a one-shot interactive scheduled task.
   *(Shipped as MCP tool. Direct exe launch without the script still lands on the project browser.)*
2. **`close_editor`** — graceful `CloseMainWindow`, fall back to taskkill; wait for exit. Needed
   before every `lore sync` (syncing under an open editor corrupts state).
3. **`restart_editor`** — close + clear `VerseSnapshot/<project>` cache + relaunch. The cache-clear
   is REQUIRED after a revision sync (phantom `9002 Unable to import resolve` otherwise).
4. **`focus_editor`** — MinimizeAll + kill NVIDIA overlay + SetForegroundWindow(editor). The NVIDIA
   GeForce Overlay steals foreground and eats Alt+P; killing `"NVIDIA Overlay.exe"` fixes it.
5. **`kill_fortnite_client`** — taskkill FortniteClient (must clear before relaunching a session).

## B. Playtest control + verdict (turn the whole loop into one call)
6. **`launch_playtest`** — focus editor → cu_click viewport → cu_hotkey Alt+P (or click the toolbar
   "Launch Session"). Handle the modal cases (Verse-errors dialog, save prompt) — screenshot +
   dismiss.
7. **`watch_playtest_result`** — poll the editor+client logs and return a structured verdict:
   `{ verdict: "GOOD"|"BAD"|"VALIDATION_FAIL"|"COMPILE_FAIL"|"MODAL_BLOCKED", stopped_at: "<last
   Session-> activity>", timeouts: N, reached_map: bool }`. Key on the `LogValkyrieActivityTracker:
   Session ->` flow + `ConnectionTimeout` delta + `LevelInstance_1`. This is the single most
   reusable thing — it's the "is it fixed?" oracle. Guard against STALE client logs (delta the
   timeout count; don't trust an old `Complete ConnectToBeacon`).

## C. URC / lore revision control (the isolator)
8. **`urc_history`** / **`urc_diff`** / **`urc_sync`** — wrap `lore history --oneline`,
   `revision diff <a> --target <b>`, `sync <sig> --reset`. Parse sigs + changed-file lists.
9. **`urc_status`** — parse `lore status`: current/remote revision, **pending-merge**, branch
   divergence, staged/conflict files. (The editor RC panel shows a bogus "not found" in a
   pending-merge state — surfacing the real status is the LoreGui feature too.)
10. **`urc_bisect_launch`** — the money tool: given a known-GOOD sig + known-BAD sig, binary-search
    by (sync → restart_editor → compile → launch_playtest → watch_playtest_result), applying only a
    compile-shim (never a behavior stub), until it isolates the single breaking revision + diffs it.
    A `/loop`-able autonomous find-the-regression.

## D. Diagnosis helpers (some exist; extend)
11. Extend **`get_session_diagnostics`** with a `launchVerdict` field (reuse #7's logic) and a
    `validationErrors` extractor (grep `UEFNValidation: Error: Disallowed reference to K2Node_*`).
12. **`scan_disallowed_blueprints`** — grep project `.uasset` files for `K2Node_Event` /
    `K2Node_FunctionEntry` (Blueprint graph nodes forbidden in uploaded content → validation fail).

## E. Deleted-class / placed-instance hygiene (NEW — CCA NPC-brain refactor, 2026-07-24)

The refactor deleted 5 component classes and hit two distinct "won't play" failures that cost real
time. Each maps to a tool that would have caught it in one call.

13. **`find_stale_class_refs`** — given a list of just-deleted/renamed Verse class names, report every
    PLACED instance that still references them. MUST use the asset registry / loaded-object graph, NOT
    a string grep: placed instances hold deleted components by IMPORT INDEX, so
    `grep class_name *.uasset` returns nothing while the instance still carries it (this is exactly
    what produced the `DEL_` runtime crash). Return actor label + package path + prefab source.
14. **`find_duplicate_prefabs`** — list assets whose generated class name collides (e.g. two
    `CH_jojo_rhoads_prefab` at different paths). The "missing Verse classes" dialog names a package
    path; a stray unreferenced duplicate elsewhere in Content triggers it even after the placed copy
    is cleaned. Pair with `get_referencers` so the tool can flag "unreferenced → safe to delete".
15. **`replace_entity_from_prefab`** — capture a placed EntityProxyActor's transform + label, destroy
    it, re-spawn from its (now-clean) prefab, restore transform/label, save. This is the ONLY reliable
    fix for a `DEL_` stale instance and it's ~15 lines of editor python every time — worth wrapping.
16. **`detect_del_runtime_error`** — scan the editor log for `VerseRuntimeErrors: ... ErrRuntime_Internal
    ... Attempted to access DEL_<class>` and surface the class name + that a full **Alt+P re-cook** (not
    F5) is required. Distinct from `get_runtime_errors` — this is the specific unrecoverable-crash class.
17. **`editor_is_blocked` / `dismiss_modal`** (restated from the modal-wedge finding, now higher
    priority): a "Select Content to Save" or "missing Verse classes" modal silently wedges
    `compile_project` while `run_editor_python` still works. A detector + a safe dismisser (answer
    known-benign dialogs by title) would end the "compile times out for no visible reason" loop.

## Shipped since this doc was written (2026-07-22 → 24)
- ✅ **Scene-graph entity enumeration** — `_all_actors()` now unions `GameplayStatics` and drops
  `TRASH_`, so `list_level_actors` / `get_scene_graph` / etc. finally see `EntityProxyActor`s
  (commit 4f6cc4d). Was the #1 cause of "the placed entity is gone" false diagnoses.
- ✅ **Build freshness** — `get_build_status` / `get_verse_errors` now return `buildFinishedAt` +
  `buildAgeSeconds`; a stale success no longer reads as current (4f6cc4d).
- ✅ **Build-block boundary fix** — the log parser no longer collapses consecutive builds into one, so
  a green build stops reporting a previous failed attempt's `errorCount` (commit ea4d50f).
- ✅ **Modal-wedge diagnosis** — `compile_project` timeout message now names the likely "Select
  Content to Save" cause and the cu_screenshot recovery (4f6cc4d).

## Notes / ownership
- Live-editor manipulation (A/B) = fable-verse's lane per the versecrew split; compile-job half is
  verse-cortex's (they have an incoming index.js edit — coordinate on that file / claim-first).
- `index.js` at `A:\BrainDeadPipeline\uefn-mcp` is the armed copy on this box; the C:\GameDev copy is
  the repo. Coordinate the shared-file seam.
- Proven bash/pwsh scripts to port: `focus_editor.sh`, `prep_fwd.sh` (bundled in the studio skill
  `B:\Brains\Skills\Unreal\uefn-launch-debug\scripts\`).

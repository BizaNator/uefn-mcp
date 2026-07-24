# uefn-mcp fixes — 2026-07-22

Three defects found while debugging the CCA testbed (`Template_CharacterCamerasAndNPCs`).
All three shared a failure mode worse than an error: **they returned confident, wrong answers**
that a caller had no reason to distrust. Each is fixed in code; each is also documented in the
`uefn-launch-debug` studio skill (`B:\Brains\Skills\Unreal\uefn-launch-debug\`).

---

## 1. `_all_actors()` was blind to Scene Graph entities — HIGH severity

**Files:** `src/editor-tools.js`, `src/asset-tools.js` (shared Python prelude)

`_all_actors()` returned only `EditorActorSubsystem.get_all_level_actors()`. That API does **not**
return `EntityProxyActor` — the actor class UEFN spawns for Scene Graph prefabs/entities. Since the
prelude is shared, the blind spot propagated to **every** actor-based tool: `list_level_actors`,
`get_actor_details`, `get_actor_properties`, `set_actor_property`, `set_actor_transform`,
`delete_actor`, `duplicate_actor`, `get_scene_graph`, `check_validation`.

**Observed impact:** `get_scene_graph` reported `entity_actor_count: 0` on a level with a placed
prefab, and `list_level_actors` filtered on "jojo" returned nothing. This produced a false
"the placed entity was deleted" conclusion, a wasted debugging cycle, and a duplicate spawn whose
destroyed remnants then triggered a `TRASH_*` "missing Verse classes" save-warning.

**Fix:** union `get_all_level_actors()` with `GameplayStatics.get_all_actors_of_class(world, Actor)`,
de-dupe by path name, and drop `TRASH_`-prefixed (destroyed, stale-class-pointer) objects.

**Verified live on CCA:**

| | actors | `EntityProxyActor`s |
|---|---|---|
| before | 200 | **0** |
| after | **242** | **1** (`CH_jojo_rhoads_prefab_…`) |

Note the fix surfaced **42 previously invisible actors**, so this was hiding more than prefabs.

---

## 2. `get_build_status` / `get_verse_errors` reported stale builds — HIGH severity

**File:** `src/log-parser.js`

Both parse the **last build block in the log** and returned `status: success, errorCount: 0` with
no indication of *when* that build ran. A caller that edits a file and then asks for build status
gets the previous build's verdict — reading as green when the real compile never ran. On CCA the
last success was 10 minutes older than the edit under test.

**Fix:** added `parseLogTimestamp()` (UE stamps are UTC, `[2026.07.23-04.13.51:060]`) and both
functions now return `buildFinishedAt` (ISO) and `buildAgeSeconds`.

**Caller contract:** treat `status: success` as meaningless until `buildFinishedAt` is confirmed to
be **after** your last file write.

---

## 3. `compile_project` timeout gave no cause — MEDIUM severity

**File:** `src/verse-workflow-client.js`

A modal dialog in UEFN — most often **"Select Content to Save"**, raised after placements or
deletions — blocks the Verse build channel. The workflow socket connects and the request never
returns. The trap: **`run_editor_python` continues to execute through the modal**, so a responsive
relay is not evidence the editor is unblocked.

Log signature: repeated `LogVerseMessageServer: client N connected` / `disconnected` with no
`VerseBuild` lines between them.

**Fix:** the timeout error now names the likely cause and prescribes the recovery — `cu_screenshot`
(full desktop; the viewport-only `take_screenshot` cannot see Slate chrome), dismiss the dialog,
retry — and explicitly warns that a working `run_editor_python` does not rule this out.

---

## Possible follow-ups (not implemented)

- **`editor_is_blocked` tool** — detect a foreground modal and return its title/buttons, so agents
  can diagnose the wedge without a screenshot round-trip.
- **`dismiss_modal` tool** — safely answer known-benign dialogs (Select Content to Save) by name.
- **`compile_project` pre-flight** — check for a blocking modal before sending, and fail fast with
  the cause rather than after a 180 s timeout.
- Audit remaining direct `get_all_level_actors()` callers outside the two preludes.

---

## 4. Build-block detection collapsed consecutive builds — HIGH severity (fix ea4d50f, 2026-07-24)

**File:** `src/log-parser.js`

After defect #2's freshness fix, `get_build_status` still returned `status: success` alongside a
non-zero `errorCount` (observed: `success` + `errorCount: 3`) whenever a failed compile was followed
by a fixed one. The backward scan set `i = startIdx - 1` after recording a build block, which leapt
PAST the end-markers of earlier builds that share a single `GatherAllVersePackages() took` marker
(incremental compiles don't emit their own). All builds in the group collapsed into one block, so the
newest build inherited the previous failed attempts' errors.

**Fix:** step back one line (`i = endIdx - 1`) instead of to `startIdx - 1`, and clamp each block's
start to the previous block's end. Verified against a live log: a green build now reports 0 errors.

**Caller impact:** with this + defect #2, `get_build_status` is trustworthy again. Until the running
MCP server is restarted onto this build, `compile_project`'s own `numErrors` remains the authoritative
number (the two disagree only on the stale server).

# Island memory and performance audit system

## Purpose and evidence boundaries

This is a repeatable measurement procedure for an island, a startup failure, or one optimization experiment. It also
preserves enough evidence for a different agent to review the result without the original editor or conversation.
The collection/report scripts are read-only with respect to the source project and live editor. Capture actions are
performed through the supported editor/client controls or an available verified API under the task's authorization.
The pack does not claim to expose unavailable native automation APIs.

| Measurement | What it answers | What it does not establish |
|---|---|---|
| Terminal publish memory calculation | Cook-derived publish budget for the identified version/cells | Per-process RAM or a complete gameplay peak |
| Project Size panel and export | Cook/download/upload footprint and item attribution | Runtime resident bytes |
| Detailed Memory Snapshot | Loaded-client asset estimates, categories and reference chains at a sampled state | Publish units or a disjoint sum of inclusive rows |
| Spatial Profiler | Measured spatial/time samples of selected metrics | Whole-island coverage if the route was incomplete |
| Timing Insights | Recorded CPU/GPU/Verse timing scopes, frames and waits | Memory allocations or omitted startup/server scopes |
| Primitive Stats | Editor primitive resources, instances, sections and triangle census | Cook savings or current publish memory |
| Editor/client logs | State transitions, errors and timestamps | A completed calculation merely because a session became playable |

## 1. Preflight and one run identity

1. Create an immutable run ID, for example `20261011T011322Z_city_fullrecook_A`. Pin project/module/private version,
   editor and Fortnite build, P4 submitted CL plus owned pending changes, Git commit/profile, platform and test client.
   Unknown fields stay `UNKNOWN`; a timestamp alone does not associate a file with a version.
2. Record editor PID/world, owner activity, dirty maps/assets, queued jobs, upload/session/cook/calculation state and
   the controller. Read any outstanding asynchronous receipt before issuing another command. Never replay an uncertain
   additive job or interrupt a progressing calculation. Preserve other contributors' edits.
3. Define the scenario: edit/game state, spawn location and camera, traversed zones, loaded regions/Data Layers,
   players/bots/NPC population, warmup, actions, duration and sampling cadence. Record hardware/graphics settings.
4. For A/B, fix the cohort and rollback: exact asset paths/hashes and source revisions, one independent change, same
   scenario/platform/cook method. A Full Recook versus an incremental cook is itself a changed variable.
5. Initialize or automatically collect a new bundle. No existing bundle is overwritten. The default collector expands
   `%LOCALAPPDATA%` at runtime, inventories the whole configured UEFN `Saved/Logs` tree, and copies stable files. Keep
   the collection destination outside all source roots. Add exact project export locations through configuration.

## 2. Acquire the publish and download witnesses

1. Observe the existing test first. Preserve terminal errors, dialog text, version/module/candidate identifiers and
   timestamped editor/client logs. A beacon timeout alone does not establish the root cause of a load failure.
2. For an authorized new run, launch the intended PC session/cook, verify client connection and state, then use the
   installed build's supported memory-calculation workflow. Record the UI's eligibility/state reason if disabled.
   Do not infer automatic-on-cook behavior just from an *upcoming* release-note section.
3. Wait for a real terminal memory result; retain the result/export, peak value, limit, locations/cells and resource
   rows. Record whether the export is only top resources or complete data. No result means `unknown`, even if playing
   manually succeeded. Any retry must change a documented condition and fit the task's retry authorization.
4. Capture Project Size panel and CSV from the same cook/version. Preserve upload/download/project values separately.
   CSV item sums can differ from panel totals; report the difference without forcing a reconciliation. Short resource
   names can be ambiguous: resolve to package paths before making package-specific deletion or saving claims.

## 3. Acquire loaded-client and spatial evidence

### Memory Snapshot

1. Use a connected local PC client at the pinned scenario/location. Record capture mode and state. For attribution,
   use Detailed Insight; record capture start/end and errors because a capture can interrupt or affect performance.
2. Export the **complete hierarchy** with relevant filters cleared. Retain the export and any supporting screenshots,
   mode, visible columns, category filters and reference-chain examples needed to explain the top rows.
3. Preserve base and inclusive fields separately; shared parents and children overlap. Do not sum inclusive rows to
   invent a physical-memory total. Trace an expensive item's references before proposing a replacement.
4. Epic documents hierarchy export but does not establish a native Memory Snapshot import/reopen format. Retain the
   actual exported format and mark native reimport unsupported/unverified unless that installed build proves it.

### Spatial Profiler

1. Choose the metrics relevant to the question; record thresholds, units and client/source. Start sampling before the
   route/actions, execute the pinned route, then stop sampling. Record zones not covered and any connection loss.
2. Use **Save** to retain the native sampling session. Do not invent a filename extension; preserve the file the tool
   actually writes. Saving retains the session's collected metrics according to Epic's documentation.
3. Use **Saved Captures -> Open** to reopen the saved session. Verify metric names, time extent, samples and location
   coverage; preserve a separate reopen receipt/screenshot. A CSV table or screenshot is not this native capture.
4. Compare identical spatial/scenario coverage; do not declare an island peak from one short or empty route.

## 4. Acquire startup timing

Read [Timing Insights](references/TIMING_INSIGHTS_SYSTEM.md). Start before the suspected phase where supported, or
explicitly mark pre-connection/server startup as unobserved. Retain the native capture when available, all recorded
events, thread/timer dictionaries, statistics with aggregation mode and aligned logs. An export of a selected timer is
partial. A timer list is not event detail. `EventWait` describes a wait; inspect the delaying work and lifecycle around
it instead of calling that row the culprit. CPU/GPU threads overlap; inclusive children overlap their parents.

The headless wrapper supports an existing stable `2CRT` `.utrace` and an explicitly selected UnrealInsights executable.
It plans by default; execution is offline and bounded. Other trace magic is refused rather than guessed. A successful
export with warnings still carries those warnings; `+inf` native event endings are unclosed scopes, not durations.

## 5. Automatic collection and Primitive Stats

The collector is part of the normal workflow, not a manual attachment checklist. Use its default configuration for
the complete local UEFN `Saved/Logs` tree and optional client logs/memory results; add exact project/export roots as
needed. Archive raw files, source path, observed modification time, byte count and SHA256. Inventory all discovered
files. Record every skipped locked/changing file, traversal/size cap, rejected link and access failure. Do not claim
complete collection when any intended file could not be retained. Logs can contain sensitive identifiers: local
preservation does not authorize uploading them. The report links raw copies without embedding whole log contents.

Primitive Stats normally appears under `Saved/Logs/PrimitiveStats/<project>/<world>/`. Each CSV gets separate rankings
for resources, instance count and triangles, with its own capture timestamp. The UE StatsViewer `UPrimitiveStats` API
labels `Size`/`VC`/`Inst VC`/`LM` as KB. The report must identify this as editor metadata and retain a build-confirmation
limitation; it is not publish units. Avoid double-counting a resource shared by many actors. These rankings nominate
meshes/actors to inspect, not permission to remove gameplay or promise a numerical memory saving.

Automatic file discovery does not manufacture a native capture or confirm run association. A raw log may contain
many sessions; an old CSV in the same directory remains historical. Only explicitly associated, verified evidence
supports a current readiness check. After the editor/client finishes writing, run a new collection to capture files
that were changing during the previous one; preserve both receipts.

## 6. Controlled experiments

- **Device family costs:** baseline N=0, then N=1/4/16 of one family with identical options/assets. Measure terminal
  publish units and client snapshot separately. First-instance cost can be nonlinear; do not multiply a single device
  by the City's count and call it measured. Also test the complete behavior bundle, including controllers and audio.
- **Unused Verse:** identical adapters/assets/placements, source cohort included versus excluded, clean matching cook,
  terminal `_Verse` row and peak-cell evidence. Compile reachability analysis is a candidate screen, not a memory proof.
- **Reflection/assets:** hold runtime behavior/source constant while changing one approved reflected asset cohort.
  Record generated declaration counts as metadata only. Deletion requires native/soft/Verse/dynamic dependency closure.
- **Atlas/vcol/consolidation:** same visible scene and interaction, record material slots/sections, triangles, textures,
  download, loaded-client estimate and publish result. Preserve source colors, collision, LOD and controller parity.
- **Scene Graph/pooling:** compare the full lifecycle, including creation, retention, disposal, references and repeated
  zone cycles. Disabling, hiding or removing an entity from hierarchy does not by itself prove resource reclamation.

Use A/B/A or repeats when a result is within noise or changes unexpectedly. Report peak movement and comparable cells,
not just the most favorable row. Record rollback as a tested operation; do not delete the only source or evidence.

## 7. Review, readiness and handoff

Run the integrity/report tool. Its gate is a review of **recorded assertions backed by retained artifacts**, not an
independent gameplay validator. A current report needs terminal memory within the actual displayed budget, download
within its budget, validation success, required gameplay/controller checks, capture coverage and preserved evidence.
Missing provenance/captures stays `INCOMPLETE`; failed checks or mismatched hashes stay `FAIL`. A diagnostic-only bundle
can be useful while incomplete; do not relabel it ready just to complete a task.

Publish source/tool changes and exact evidence scope to the project repository as authorized; verify submitted CL or
Git commit. Preserve large/sensitive raw captures in the approved artifact store instead of silently omitting them.
Post a concise handoff with run ID, revisions, actual measurements, limitations, artifact paths/hashes and remaining
work. Future uploads/history use [RESULTS_CONTRACT.md](references/RESULTS_CONTRACT.md); no endpoint is assumed today.

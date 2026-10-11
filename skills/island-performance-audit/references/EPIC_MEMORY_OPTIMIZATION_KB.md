# Epic memory and performance knowledge base

Reviewed for the island-performance-audit pack on October 10, 2026 (America/Chicago); coverage finalized at 2026-10-11T01:20:53Z. [DOC_COVERAGE.json](DOC_COVERAGE.json) lists exact URLs, timestamps, scope and reading status: all 15 Memory and Optimization section pages plus 13 supplemental pages are covered.

This is a concise, paraphrased operating reference. Follow each primary source for its complete procedure. Full rendered prose was read; image-only tables, embedded videos and collapsed code examples were not independently decoded. No editor, client, live asset, source-control operation or runtime measurement was performed for this documentation refresh. A source describing an operation is not evidence that it succeeded in a particular project.

## Audit interpretation rules

These are measurement rules for agents, not new claims about Epic's implementation:

- Pin editor/client versions, island/module version, content revision, cook mode, client platform/settings, session/game state, location, loaded-region coverage and capture time.
- Keep publish units, downloaded bytes, editor resource estimates, executable memory, estimated asset RAM/VRAM and CPU time in separate columns. Preserve source units and headers before conversion.
- Do not add hierarchical parent totals to their children, treat reference counts as independent copies, or infer unused-code reachability from a single aggregate row.
- An asset-reflection declaration count, source file's byte size, or compiler success does not establish runtime residency. Test code/asset presence and placement as separate controlled factors.
- A clean A/B changes one bounded factor, holds all other state constant and includes a reversal where feasible. Stale cook/session data invalidates an apparently unchanged result.
- Retain native artifacts as well as derived CSVs. Never rename one capture format to imitate another. Record an unavailable artifact explicitly.

The page entries below own the format and metric details; avoid substituting one tool for another. For the separate standalone Unreal Insights export workflow, see [TIMING_INSIGHTS_SYSTEM.md](TIMING_INSIGHTS_SYSTEM.md).

<a id="index"></a>
## Memory and Optimization

**Action:** Choose a separate investigation for publish memory, runtime performance, or project/download size; this section supplies complementary tools. Import preparation is linked as another documentation hub.

**Scope:** The index currently enumerates fourteen child pages. Its import-content link leads to a different section; that entire section is not implicitly part of this inventory. The index itself supplies no capture format or numeric acceptance test.

Primary source: [Memory and Optimization](https://dev.epicgames.com/documentation/fortnite/memory-and-optimization-in-unreal-editor-for-fortnite).

<a id="management"></a>
## Memory Management

**Action:** Push content changes so cooked data is current, then run Launch Memory Calculation and retain its private-version identity and terminal result. Inspect Message Log → Memory Test Results, which lists the top 100 costly resources. Enable Monitor Performance before play profiling.

**Limits:** This calculation is a cook-derived edit-time baseline, not a measurement of dynamic gameplay allocations. Results depend on island version, Fortnite build and device. Resource Size contributes at the sampled location; actor references may be indirect, and package references can multiply across cells. Referenced resources count, but this is not an unused-Verse or asset-reflection pruning specification.

**Artifacts/gates:** The documented publish threshold is 100,000 units in any area. The page describes a results sheet but not its CSV schema or import format. Live Edit alone can leave its data stale. Measure runtime separately. Recommendations include device reduction/reuse, texture streaming, spatial loading, LODs and simpler meshes; validator expectations include streaming and mipmaps, subject to texture-specific rules.

Primary source: [Memory Management](https://dev.epicgames.com/documentation/fortnite/memory-management-in-unreal-editor-for-fortnite).

<a id="size"></a>
## Project Size Tool

**Action:** Cook the island, open Project Size, compare By Package and By Type, and include dependencies where relevant. After content changes, push and refresh before comparing.

**Limits:** Last Uploaded, current Upload Size and Download Size are distinct. Download Size is a platform-padded projection. The tool attributes cooked/project size; it does not prove client residency, Verse reachability or the cost of a device instance. Asset complexity can affect both domains, but the relationship must be measured.

**Artifacts/gates:** The page describes graph/settings/refresh, not CSV export/import syntax. Preserve any actual export with its version, headers and units rather than inventing a schema. Use publish validation for the enforced project limit and separate Memory Calculation/Snapshot for memory.

Primary source: [Project Size Tool](https://dev.epicgames.com/documentation/fortnite/project-size-tool-in-unreal-editor-for-fortnite).

<a id="snapshot"></a>
## Memory Snapshot

**Action:** From Spatial Profiler, capture Detailed Insight for recursive resource information; use Quick Insight only when the faster, less complete view is intentional. Pin client, time, location and filters. Inspect estimated size, impact, references, and Reference By; navigate to the referencing actor.

**Limits:** Supports locally launched PC clients only. It describes currently loaded assets, not every project asset. Estimates include system and video memory. Defaults hide external objects, objects without referencing actors, and objects without estimated memory; changing filters changes the displayed breakdown. Push changes or restart the session as needed, especially for Verse/device lifecycle comparisons, to avoid retained unused objects.

**Artifacts/gates:** Hierarchy context menus can copy/export visible or complete hierarchy data to a file. This page names **no file extension and no native snapshot import/reopen operation**. A hierarchy export is not automatically a reloadable snapshot. Snapshot estimates do not replace publish-memory validation.

Primary source: [Memory Snapshot](https://dev.epicgames.com/documentation/fortnite/memory-snapshot-in-unreal-editor-for-fortnite).

<a id="spatial"></a>
## Spatial Profiler

**Action:** Select a connected client and metrics, sample a repeatable play route, stop, then save. Reopen using Saved Captures → Open; one saved sample contains all metrics collected in that session. Record grid precision, aggregation and thresholds. Default cell reduction is median.

**Limits:** Memory Usage is executable memory in KB; Available Memory is physical availability in KB; texture streaming uses MiB; frame/thread/GPU timings use microseconds. Actor/entity/UObject and collision/shader counts measure different populations. Profile thresholds do not change Game Performance Monitor memory values. Loading-range overlays are not synchronized to World Settings. Heatmap double-click can teleport the player and change test state.

**Artifacts/gates:** Native sample save/reopen is documented, but the page specifies **no extension or serialization format**. Preserve the file produced by the native dialog and verify reopening. Spatial samples, Memory Snapshots and Timing Insights are distinct artifacts. From a memory metric use Take Snapshot; from Frame Time use Start Capture. A sampled route is not proof of whole-island or publish coverage.

Primary source: [Spatial Profiler](https://dev.epicgames.com/documentation/fortnite/spatial-profiler-in-unreal-editor-for-fortnite).

<a id="timing"></a>
## Timing Insights in UEFN

**Action:** Open Tools → Profile → Timing Insights, choose the target, start before the reproduced action, then stop. Opening through a Spatial Frame Time metric starts recording automatically; closing the window stops it. Inspect a slow frame, select its widest event, and use timer totals plus callers/callees to localize cost. Aggregate a pinned multi-frame interval for recurring work.

**Limits:** Inclusive time includes children; exclusive time excludes them. Game Frame mode reports per-frame aggregation. Large inclusive/small exclusive cost points toward child work. Timing measures captured execution, not memory or unrecorded startup activity.

**Artifacts/gates:** This UEFN page defines no native save/reopen extension, CSV export schema or command-line export workflow. Do not assume a UEFN CSV-derived capture is a standalone .utrace. The separate TIMING_INSIGHTS_SYSTEM.md documents the independently verified standalone trace route. A timing improvement is not a publish-memory pass.

Primary source: [Timing Insights in UEFN](https://dev.epicgames.com/documentation/fortnite/timing-insights-in-fortnite).

<a id="session"></a>
## UEFN Session Inspector

**Action:** Open Tools → Live Edit Tools → Session Inspector. Record session phase plus each module/platform artifact, version, cache state, wall time and completion date. Investigate the failing child artifact; preserve tooltip and Output Log error detail.

**Limits:** A successful platform cook is not proof that server, client and final content initialization all completed. A module displays its worst child status. Cached artifact times may reflect an older cook; parent wall time is not the sum of child times. Old completion dates can be normal for reused artifacts.

**Artifacts/gates:** The documented ready state says server and client are running after content service work finishes. No dedicated export/reopen format is specified; retain logs/screenshots or supported structured tool output. Do not call a session ready from client gameplay alone.

Primary source: [UEFN Session Inspector](https://dev.epicgames.com/documentation/fortnite/uefn-session-inspector).

<a id="primitive_stats"></a>
## UPrimitiveStats

**Action:** Use editor Primitive Stats to rank resources and occurrence counts, then verify the exact CSV headers and installed-build schema before interpreting exported values.

**Documented UE 5.8 schema:** ResourceSize displays as Size with unit KB; VertexColorMem, InstVertexColorMem and LightMapData display as VC, Inst VC and LM, also KB. Count is occurrences in the map; Sum Tris is count multiplied by mesh triangles. HWInstances and section counts are different measures.

**Limits/artifacts:** This is an Unreal Editor StatsViewer API, not UEFN publish-memory accounting. A CSV headed Size alone does not establish its provenance or units. The API page specifies no CSV import/export mechanism. It cannot validate a claimed runtime total or the 100,000-unit limit.

Primary source: [UPrimitiveStats](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Editor/StatsViewer/UPrimitiveStats).

<a id="rendering_guide"></a>
## Guidelines for Optimizing Rendering for Real-Time

**Action:** Separate editor Statistics/Size Map inventory from target-device evidence. Benchmark representative hardware, inspect shader/material cost, reduce unnecessary sections and consider vertex-color masks where geometry supports the required boundaries.

**Limits:** This is standalone Unreal guidance. Its packaging settings, console commands, numerical device examples and Development-build permissions must not be assumed available or appropriate in UEFN. Editor asset footprints can differ after cooking/compression. Do not apply its configuration suggestions blindly to a shipping island.

**Artifacts:** The guide documents text .memreport files from a Development-build target's Memreport -full workflow; that is not the UEFN Memory Snapshot format. Statistics/Size Map do not substitute for a client capture or publish calculation. Unreal Insights is recommended for startup timing, separately from memory inventory.

Primary source: [Guidelines for Optimizing Rendering for Real-Time](https://dev.epicgames.com/documentation/en-us/unreal-engine/guidelines-for-optimizing-rendering-for-real-time-in-unreal-engine).

<a id="streaming"></a>
## Streaming and HLODs

**Action:** Enable World Partition streaming where appropriate; tune cell/loading range with gameplay coverage. Build HLODs from suitable source LODs and omit interiors, underground objects and insignificant distant props where justified. Use Data Layer sequences to stage mutually exclusive world configurations, including preloading before activation.

**Limits:** HLODs add generated assets and memory; they are not free. The statement that devices and landscapes ignore loading/unloading appears in the **editor loading-regions** section. It does not prove runtime Data Layer device compatibility or memory release. Disabling Is Spatially Loaded keeps an actor resident. Hierarchy members placed far apart can defeat expected culling.

**Artifacts/gates:** Saved assets/HLODs are content, not profiler captures. Keep editor-region coverage separate from client streaming coverage. Changes to editor region-loading preferences require reopening. Validate actual runtime behavior and compare saved Spatial samples/Snapshots before claiming memory savings.

Primary source: [Streaming and HLODs](https://dev.epicgames.com/documentation/fortnite/streaming-and-hlods-in-unreal-editor-for-fortnite).

<a id="assets"></a>
## Fortnite-Ready Assets Best Practices

**Action:** Author modular assets at correct scale, minimize mesh/material complexity, create progressively simpler LODs, and prefer simple convex collision. Use source art to preserve silhouettes and UV quality while reducing detail. Review the page's asset-category budgets before import.

**Limits:** Polygon, texture and collision examples are authoring guidance, not a measured saving for an arbitrary asset. Cross-platform appearance and measured client cost still require testing.

**Artifacts/gates:** This is an asset-authoring guide, not a profiler export specification. PNG/TGA are texture source formats. Its guidance favors power-of-two textures, modest resolutions, few material slots and suitable LODs; use current validators to establish actual acceptance.

Primary source: [Fortnite-Ready Assets Best Practices](https://dev.epicgames.com/documentation/fortnite/fortniteready-assets-best-practices-in-fortnite).

<a id="textures"></a>
## Textures Best Practices

**Action:** Audit dimensions, texture group, Never Stream, mip generation and platform/cooked size. Prefer resizing original images and reimporting over padding wasted texture area. Conform Texture can change sizing, streaming and mip settings; inspect the result.

**Limits:** The page has separate source-size and cooked-size rules: its validation section lists source dimensions up to 4096, cooked 2D up to 2048, and cooked cube faces up to 1024. Another sizing section gives UI and non-UI guidance. Do not collapse these into a single source-resolution limit or assume a mathematical resize predicts measured runtime savings.

**Artifacts/gates:** No profiling export/import format is defined. UI has streaming exceptions. Large textures must meet streaming requirements; project non-streaming totals are also validated, without a numeric total given here. Project validation uses actual asset data; browser conformance may fall back to registry tags when data is absent.

Primary source: [Textures Best Practices](https://dev.epicgames.com/documentation/fortnite/textures-best-practices-in-fortnite).

<a id="lod"></a>
## Level of Detail (LOD) Best Practices

**Action:** Set an appropriate LOD group, inspect reduction and screen transitions, and use lower geometry on low/medium quality. The page gives example screen sizes and triangle reductions; customize them to viewing distance and silhouette.

**Limits:** Example quality mappings are starting points, not universal performance guarantees. Test both Nanite and conventional platform paths where applicable.

**Artifacts/gates:** No profiler artifact format is defined. The documented validator flags meshes with at least 500 vertices that have only one LOD or inappropriate minimum LOD quality settings. Low and Medium minimum LOD 2 is the documented target. Conform Static Mesh can fix settings, but the saved mesh still needs visual and validation readback.

Primary source: [Level of Detail (LOD) Best Practices](https://dev.epicgames.com/documentation/fortnite/level-of-detail-lod-best-practices-in-fortnite).

<a id="simplify"></a>
## Simplify Static Meshes

**Action:** When mesh validation fails, examine vertices, vertex instances, triangles, UV channels, LODs and collision complexity. Simplify source geometry or use supported editor tools, then validate and inspect the result. Conform Static Mesh logs adjustments and requires saving.

**Limits:** Vertex instances can exceed unique vertices because of seams and boundaries. Cook-worker memory, installed/download size and runtime memory are different quantities.

**Artifacts/gates:** The documented single-static-mesh cook-memory limit is 2 GB, estimated using GetBuildRequiredMemoryEstimate. Exceeding it fails validation/cook. More than 30,000 LOD0 vertices is described as a warning. LOD checks also cover meshes with at least 500 vertices. No profiler interchange format is specified; use Memory Snapshot to inspect the updated asset's estimated runtime contribution.

Primary source: [Simplify Static Meshes](https://dev.epicgames.com/documentation/fortnite/simplify-static-meshes-in-fortnite).

<a id="drawcalls"></a>
## Reducing Draw Calls

**Action:** Record Draw Call Count during actual play, compare target platforms/settings, and inspect excessive material sections, unique meshes and visibility. Reuse identical mesh/material combinations; consider ISMs, foliage/scatter, LOD/HLOD or justified mesh merging. Keep independently interactive parts separate.

**Limits:** Merging can increase unique asset variants and memory. Auto-generated LODs retain material counts; custom LODs can reduce them. Nanite behavior and availability differ by platform, so one high-end result is not a portable performance proof.

**Artifacts/gates:** Spatial Profiler sessions can be saved/loaded. Runtime Performance Stats displays live counts but is not described as a saved audit artifact. A draw-call reduction is a rendering result, not publish-memory or cooked-download acceptance.

Primary source: [Reducing Draw Calls](https://dev.epicgames.com/documentation/fortnite/reducing-draw-calls-in-fortnite).

<a id="materials"></a>
## Material Functions

**Action:** Reuse material-function graphs and apply supported quality/shading-path switches so constrained platforms evaluate simpler material behavior. Review available functions rather than creating redundant masters for cosmetic differences.

**Limits:** Reusing a function does not by itself establish a specific memory saving. Complex texture use may exceed low-end shader constraints. Compare actual platform compilation and rendering.

**Artifacts/gates:** This page describes graph authoring, not capture/save/import formats for profiling. It recommends Fortnite's quality-switch material attributes function for cross-platform behavior. A successful desktop material preview does not establish low-end compilation or island validation.

Primary source: [Material Functions](https://dev.epicgames.com/documentation/fortnite/material-functions-in-unreal-editor-for-fortnite).

<a id="components"></a>
## Editing Components

**Action:** Use Edit Components in Property Matrix for a bounded set of actors sharing the target component properties. Select individual rows when a change should not apply to the whole group. Review rendering, shadows, collision, navigation, mobility and LOD/HLOD behavior.

**Limits:** Only common properties appear for a bulk selection. Blueprint authoring in UEFN is data-only here, not arbitrary Blueprint gameplay scripting. Viewport updates show edited state but do not prove cooked/runtime improvement.

**Artifacts/gates:** Asterisks mark modified components. Save affected content and publish through the project's actual revision-control workflow; do not translate the page's URC example into a blanket save/submit. No profiling export/import format is specified. Revalidate modified properties and gameplay after optimization.

Primary source: [Editing Components](https://dev.epicgames.com/documentation/fortnite/editing-components-in-unreal-editor-for-fortnite).

<a id="validation"></a>
## Validation and Fix-Up Tool

**Action:** Read the failed asset/actor/property set, preserve original values, and apply the narrowest appropriate fix. Content Browser and Outliner both expose Fix Validation Issues; individual properties can also be reset.

**Limits:** Fix-up resets illegal overrides/values to defaults; it is not a general memory optimizer. Texture and mesh failures can require separate conformance workflows. Supported types, references and property rules change over time.

**Artifacts/gates:** Validation runs before upload and again on Epic's servers. Unsupported data can block session launch and publishing. Fix-up changes are undoable and initially in memory until saved. Its report records reverted properties, reasons and original values; retain it with the exact saved scope. The page supplies no report file-extension/import contract.

Primary source: [Validation and Fix-Up Tool](https://dev.epicgames.com/documentation/fortnite/validation-and-fixup-tool-in-unreal-editor-for-fortnite).

<a id="mobile"></a>
## Mobile Optimization

**Action:** Preview multiple scalability tiers and test real target devices. Use appropriate LODs, streaming/mips, lower-resolution textures, fewer material sections and instances. Reduce transparency overdraw, light overlap, shadow cost and excessive unique assets; use quality switches and Lighting Scalability Manager where appropriate.

**Limits:** Quality preview is not a hardware measurement. Non-streamed textures remain resident at their required size; looking away does not guarantee immediate release. The page's 512-pixel recommendation is guidance, not a universal hard cap or a measured saving.

**Artifacts/gates:** Capture comparable per-platform profiles; this page adds no profiler interchange format. Memory Calculation helps identify expensive assets, while mobile visual/input/runtime testing remains necessary.

Primary source: [Mobile Optimization](https://dev.epicgames.com/documentation/fortnite/mobile-optimization-in-fortnite).

<a id="mobile_design"></a>
## Designing for Mobile

**Action:** Build small playable loops, responsive input and clear HUDs; test readability, control overlap, loading time and recovery after interruptions on representative mobile devices. Reduce clutter and design for stable frame pacing.

**Limits:** This is design guidance, not a memory accounting specification. Suggested interaction sizes, session lengths and frame targets do not establish an island's device budget. Mobile input design must coexist with the project's controller and accessibility requirements.

**Artifacts/gates:** No native performance export format or numeric publishing acceptance is defined. Preserve actual playtest and profile evidence rather than equating a successful preview with shipping quality.

Primary source: [Designing for Mobile](https://dev.epicgames.com/documentation/fortnite/designing-for-mobile-in-fortnite).

<a id="verse_debug"></a>
## Debugging and Troubleshooting

**Action:** Inspect Content Service Verse runtime reports/call stacks and instrument bounded hot code using profile expressions and named log channels. Use events for ordering and structured concurrency for task lifetimes. Audit loops that continually spawn tasks.

**Limits:** Compile/LSP success cannot exclude runtime errors. The page says runtime-error reports persist up to 30 days. CPU profile timings are not memory allocations; concurrency does not inherently remove work. Its debug/verbose log-destination table and later caption conflict, so verify actual build behavior rather than relying on either text alone.

**Artifacts/gates:** Retain source version, log channel, profile labels and runtime stack. No profiling archive/import format or unused-code memory report is defined. Runtime behavior must be retested even after a clean build.

Primary source: [Debugging and Troubleshooting](https://dev.epicgames.com/documentation/en-us/fortnite/debugging-and-troubleshooting-in-verse).

<a id="imports"></a>
## Import Content and Islands

**Action:** Apply UEFN specifications and content rules before importing third-party assets; configure collision and verify imported behavior in a playtest.

**Scope/limits:** This is a related import hub, not an additional child tree of Memory and Optimization. Its import, migration, Fab, security and collision tutorials are outside this inventory unless a specific task needs them. No profiler capture/export format is defined here.

Primary source: [Import Content and Islands](https://dev.epicgames.com/documentation/fortnite/import-content-and-islands-in-unreal-editor-for-fortnite).

<a id="talisman"></a>
## Talisman Environment Template

**Action:** Use the template as an example of modular reuse, shared materials, vertex-color data, custom primitive parameters, limited shadow-casting lights and suitable LODs. Evaluate one-off assets and expensive light overlap.

**Limits:** This is an authored case study, not proof that any arbitrary consolidation saves a fixed amount. Its room-by-room Data Layer/Sequencer streaming setup was explicitly unsuitable for multiplayer; the shipped template removed triggering zones. Do not copy that behavior into multiplayer unchanged. Vertex masks require appropriate supporting geometry.

**Artifacts/gates:** The page discusses the 400 MB project-size and 100,000-unit streaming budgets as separate constraints. Preserve source models/materials and measure actual cook/runtime deltas. It defines no profiler interchange format.

Primary source: [Talisman Environment Template](https://dev.epicgames.com/documentation/en-us/fortnite/talisman-environment-template-in-unreal-editor-for-fortnite).

<a id="release4100"></a>
## 41.00 Fortnite Ecosystem Updates and Release Notes

**Released changes relevant to agents:** Monitor Performance and Memory Snapshot introduced memory-health visibility and asset attribution; Session Inspector and Publishing Report added session/publish diagnostics. Push Changes became incremental cooking. Illegal hidden-property override warnings became publishing-blocking errors. Static-mesh LOD0 warnings identify assets above 30,000 vertices.

**Limits/gates:** Experimental Scene Graph skeletal animation was not publishable in these notes. Later releases can supersede API names and feature status; check installed versions. The page is release history, not a guarantee that every observed stall was fixed.

**Artifacts:** No new profiler file-format contract is specified. Record whether a test used incremental or full cook; don't compare differently refreshed states as a controlled content-only A/B.

Primary source: [41.00 Fortnite Ecosystem Updates and Release Notes](https://dev.epicgames.com/documentation/fortnite/41-00-fortnite-ecosystem-updates-and-release-notes).

<a id="release4200"></a>
## 42.00 Fortnite Ecosystem Updates and Release Notes

**Released changes relevant to agents:** Timing Insights arrived for live frame-time investigations. Static-mesh asset checks expanded to missing LODs and low/medium minimum LOD quality; imports acquired mobile-oriented defaults. Unreal MCP became available in UEFN. Startup warning spam for an invalid early player identifier was reduced to Verbose.

**Limits/gates:** Timing Insights measures time, not memory. General Unreal tooling does not imply unrestricted UEFN console support: these notes also prohibit remote console-command execution on a UEFN instance. Experimental features retain their own publication restrictions.

**Artifacts:** The release announcement does not define a Timing Insights export/import file format. Verify supported APIs in the current editor/tool build.

Primary source: [42.00 Fortnite Ecosystem Updates and Release Notes](https://dev.epicgames.com/documentation/fortnite/42-00-fortnite-ecosystem-updates-and-release-notes).

<a id="release4210"></a>
## 42.10 Fortnite Ecosystem Updates and Release Notes

**Released changes relevant to agents:** Fixed a load-time regression affecting maps with many Scene Graph entities and a retained-player-reference issue causing garbage-collection hitches. Assets used by compiled Verse, and non-private moved/renamed assets, now create redirectors under the documented conditions. Programmatic MCP batching was added.

**Limits/gates:** These are specific fixes, not proof that a present startup fault or high memory is caused by the same mechanism. The concrete_subtype editable validator was corrected; invalid non-concrete assignments can block republishing even while an earlier island stays live. Verify redirected references and current validation.

**Artifacts:** No profiler archive/export format is introduced.

Primary source: [42.10 Fortnite Ecosystem Updates and Release Notes](https://dev.epicgames.com/documentation/fortnite/42-10-fortnite-ecosystem-updates-and-release-notes).

<a id="release4220"></a>
## 42.20 Fortnite Ecosystem Updates and Release Notes

**Released changes relevant to agents:** Session Inspector gained progress/log presentation; resave reasons are logged. Dynamically spawned prefab children join a client's simulation when relevant, rather than always immediately. Component-query and presentation fixes are also listed.

**Upcoming, not established as shipped by this page:** Publish-memory reporting on every cook, a per-asset digest, and changing the 100,000-unit display to 300 MB. Live-session thermometer removal is future work.

**Limits/gates:** Client simulation relevance is not proof that all associated asset memory has been released. Never convert unrelated Snapshot/executable bytes into publish units solely from the announced display change. No new capture/import format is specified.

Primary source: [42.20 Fortnite Ecosystem Updates and Release Notes](https://dev.epicgames.com/documentation/fortnite/42-20-fortnite-ecosystem-updates-and-release-notes).

<a id="release4230"></a>
## 42.30 Fortnite Ecosystem Updates and Release Notes

**Released changes relevant to agents:** Server loading of modules with many localizes attributes was optimized; earlier modules above roughly 2,000 could hang during loading. Notes also describe resave-reason logs, faster session restart, publishing-cancel fixes and material shader-count corrections.

**Upcoming:** Automatic cook-triggered publish-memory reports, a per-asset memory digest, a 300 MB display for the existing 100,000-unit budget, and later removal of the live thermometer remain announced future changes.

**Limits/gates:** This does not prove a particular project hitch is localization-related. Experimental skeletal animation remains experimental with a replacement API planned. Scene Graph OnReceive fix and upgrade wording require care; verify supported client/server behavior rather than infer it from the short fix bullet. No profiler file-format contract is supplied.

Primary source: [42.30 Fortnite Ecosystem Updates and Release Notes](https://dev.epicgames.com/documentation/fortnite/42-30-fortnite-ecosystem-updates-and-release-notes).

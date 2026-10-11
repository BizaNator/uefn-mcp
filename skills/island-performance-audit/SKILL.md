---
name: island-performance-audit
description: "Capture, collect, compare and audit UEFN island memory, download size and startup performance. Use for publish-memory blockers, Memory Snapshot, Spatial Profiler save/reopen, Timing Insights full/headless exports, Primitive Stats, and reproducible optimization A/B reports. Includes portable offline collection, integrity checks and interactive HTML; does not modify islands or automatically upload results."
---

# Island performance audit

Version 1.0.0. Python 3.10+ standard library. This entire folder is the distribution unit for uefn-mcp clients.
Run scripts from this folder or use their absolute paths. Windows defaults resolve `%LOCALAPPDATA%`; project and
export paths are configuration, never a fixed username. No personal cache, mapped drive or separate skill is required.

## Workflow

1. **Pin the question and run.** Read [the operating procedure](ISLAND_PERFORMANCE_AUDIT_SYSTEM.md). Record build,
   project/module version, source revision, platform, scenario, cook method and UTC timestamps. Inspect an in-flight
   calculation before any editor action. Coordinate a specific shared editor's input; separate editors can run sessions.
2. **Collect evidence automatically.** Use `scripts/collect_evidence.py --help` and
   [the collection configuration](templates/collection_config.template.json). Collect the complete UEFN `Saved/Logs`
   tree, including Primitive Stats, plus configured memory-result/client-log/export folders. Use a new output bundle.
   File inventory, stable copies, hashes and explicit skips are required. Discovery is not a new native capture.
3. **Fill capture gaps.** Follow the operating procedure for completed publish memory, Project Size, Detailed Memory
   Snapshot, saved-and-reopened Spatial Profiler and full Timing Insights events. Use the relevant procedures in
   `references/`. Never substitute a sessionless estimate, timer summary or old version for a missing measurement.
4. **Export saved traces.** Read [Timing Insights](references/TIMING_INSIGHTS_SYSTEM.md). Run
   `scripts/export_timing_insights.py TRACE --insights EXE --output NEW_DIR` to plan; add `--execute` for a hidden offline
   export. The correct command is `TimingInsights.ExportTimers`. Preserve analyzer warnings and open-ended events.
5. **Review and compare.** Run `scripts/audit_capture_bundle.py review MANIFEST --output NEW_REPORT_DIR`.
   Inspect `audit.json` and offline `report.html`, including evidence links, provenance, missing checks and Primitive
   Stats details. Use [the result contract](references/RESULTS_CONTRACT.md) to associate evidence and compare matched
   runs. A passed hash check verifies bytes, not the truth of a gameplay or memory assertion.
6. **Publish the scoped result.** Store source, receipts, raw/native captures and reports beside the project tooling.
   In a shared depot use an exact numbered changelist and inspect its full scope. Never blanket-save or submit foreign
   work. Preserve captures too large for the depot in the approved artifact store with hashes and retrieval receipts.

## Interpretation rules

- Publish units, download bytes, loaded-client estimates, editor resource KB and timing durations are different metrics.
  Do not add them or derive a fixed conversion from a release announcement. Verify what the installed build reports.
- `_Verse`, `Assets`, `Verse` and anonymous `Fortnite Asset` summary rows do not provide per-source-file attribution.
  Digest text length, reference counts and a Content Browser unused filter are not proof of a leak or safe deletion.
- A CPU wait is not proof of the work causing it. Inclusive timing and hierarchy totals overlap. A later gameplay
  capture cannot explain an uncaptured startup/server phase.
- Required gameplay stays in scope for parity. Source/asset exclusion tests change one cohort at a time with exact
  rollback. Compile, validation, upload, gameplay and terminal memory are separate results.
- Missing/stalled/partial evidence stays **INCOMPLETE**. No automatic unchanged native retry, content deletion,
  settings change, network upload, public publish or editor shutdown is implied by invoking this skill.

## Reference map

- [ISLAND_PERFORMANCE_AUDIT_SYSTEM.md](ISLAND_PERFORMANCE_AUDIT_SYSTEM.md): ordered acquisition, failure triage,
  A/B design, acceptance and preservation.
- `references/DOC_COVERAGE.json`: exact Epic URLs, retrieval evidence and full-page coverage.
- [EPIC_MEMORY_OPTIMIZATION_KB.md](references/EPIC_MEMORY_OPTIMIZATION_KB.md): all 15 section pages and 13 supplements,
  paraphrased with citations, tool procedures and limits.
- [RESULTS_CONTRACT.md](references/RESULTS_CONTRACT.md): portable evidence/history schema and future uefn-mcp integration.
- [templates/run_manifest.template.json](templates/run_manifest.template.json): manual run manifest; `init` can create it.
- [PACKAGING.md](PACKAGING.md): verify and package the self-contained skill; automatic upload is not implemented.

The knowledge base records documentation as read on its retrieval date. Recheck current Epic docs and installed
capabilities when an engine update changes behavior. Forum reports are hypotheses until reproduced by a controlled test.

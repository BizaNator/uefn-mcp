---
name: uefn-performance-audit
description: "Audit and visualize UEFN memory, download size, and startup performance, including FORT-1179685 (Unconfirmed) where download size doubles and the Creator Portal blocked publish over 400 MiB. Use before inventing a memory or Timing Insights workflow. Hosted playbook; local scripts collect, normalize, compare, and render evidence."
---

# UEFN performance audit

**When to use:** publish memory, Project Size, Memory Snapshot, Spatial Profiler, Primitive Stats, or Timing Insights, or when download size doubles (FORT-1179685, Unconfirmed). Example project: `/ExampleProject`.

Call hosted MCP `list_skills`, then `get_skill('uefn-performance-audit')` through `call_hosted_mcp` for the full playbook. Do not invent parallel flows.

Local Python 3.10+ stdlib scripts do not upload, control the editor, or delete content:

- `diagnose_memory_calculation.py --json`: read-only current-attempt classification; follow the hosted stuck-calculation procedure before any click.
- `collect_evidence.py --config CONFIG --output NEW_DIR`: hash/copy configured logs, MemoryTestResults, Primitive Stats, and exports.
- `export_timing_insights.py TRACE --insights EXE --output NEW_DIR [--execute]`: plan or run a hidden saved-trace export.
- `audit_capture_bundle.py init|review`: evidence integrity/readiness report.
- `build_performance_history.py build --source BUNDLE --output NEW_DIR [--history PRIOR_RUN_JSON]`: versioned normalized run/history, interactive HTML, and no-network upload plan. Use `--dry-run` first.
- `package_skill.py --output NEW.zip`: package this evidence folder outside itself. The `uefn-memory-zone-spawners` child is left out.

MCP: `enable_toolset('performance')`, then `build_performance_audit`; `dryRun` defaults true. It returns local paths/hashes and never contacts a server.

Child: `get_skill('uefn-memory-zone-spawners')` when placed Scene Graph charges `Assets` / `_Verse`. Those editor scripts are separate from the read-only scripts above, dry-run until `confirm=True`, and unverified until a live relay run.

Schema and hosted-adapter boundary: [PERFORMANCE_AUDIT_EXPORT_SCHEMA.md](references/PERFORMANCE_AUDIT_EXPORT_SCHEMA.md). Keep publish units, cooked bytes, profiler/snapshot bytes, Primitive Stats values, and timing durations separate. Missing families stay explicit `missing`; do not infer capture time from mtime without its label.

**Known issue (no ticket yet):** UEFN's download size can read far below the Creator Portal's for the same private version; the Portal number is the publish gate. Details: `get_skill('uefn-performance-audit')`.

**Known issue (FORT-1179685, Unconfirmed):** download size doubles. No tool reads the doubled size. Record both versions' Upload Size and Download Size. The Creator Portal blocked publish over 400 MiB in these reports. Details: `get_skill('uefn-performance-audit')`.

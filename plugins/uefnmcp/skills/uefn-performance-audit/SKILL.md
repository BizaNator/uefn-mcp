---
name: uefn-performance-audit
description: "Audit and visualize UEFN memory, download size, and startup performance, including FORT-1179685 (Unconfirmed) where download size doubles and the Creator Portal blocked publish over 400 MiB, and cook/size gamefeatureset_unavailable for retired GameFeatureSet delmargfs (no client remediation), and errors.com.epicgames.cookplugin.cookfailure on publish or Project Size (server-side cook failure; file a bug with the cook job IDs; not a local fix). Use before inventing a memory or Timing Insights workflow. Hosted playbook; local scripts collect, normalize, compare, and render evidence."
---

# UEFN performance audit

**When to use:** publish memory, Project Size, Memory Snapshot, Spatial Profiler, Primitive Stats, or Timing Insights, or when download size doubles (FORT-1179685, Unconfirmed), or cook/size fails with `gamefeatureset_unavailable` / `ContentBeaconV2.FailedToGenerateContentPackage` for retired GameFeatureSet `delmargfs` (no client remediation). Example project: `/ExampleProject`.

Production cadence: `get_skill('uefn-production-workflow')`; detailed dressing: `get_skill('uefn-environment-dressing')`. Call hosted MCP `list_skills`, then `get_skill('uefn-performance-audit')` through `call_hosted_mcp` for the full playbook. Do not invent parallel flows.

Local Python 3.10+ stdlib scripts do not upload, control the editor, or delete content:

- `diagnose_memory_calculation.py --json`: read-only current-attempt classification; follow the hosted stuck-calculation procedure before any click.
- `collect_evidence.py --config CONFIG --output NEW_DIR`: hash/copy configured logs, MemoryTestResults, Primitive Stats, and exports.
- `export_timing_insights.py TRACE --insights EXE --output NEW_DIR [--execute]`: plan or run a hidden saved-trace export.
- `audit_capture_bundle.py init|review`: evidence integrity/readiness report.
- `build_performance_history.py build --source BUNDLE --output NEW_DIR [--history PRIOR_RUN_JSON]`: versioned normalized run/history, interactive HTML, and no-network upload plan. Use `--dry-run` first.
- `package_skill.py --output NEW.zip`: package this folder outside itself.

MCP: enable `playtest` (`upload_playtest_evidence`) and `enable_toolset('performance')` before `build_performance_audit`; `dryRun` defaults true. It does not upload and does not contact uefnmcp. Call `discover_editor_capabilities` before StartCapture, TakeSnapshot, StartSampling, or Capture. A profiler PNG is not an FPS or gameplay PASS. A raw `.utrace` is not parsed metrics. The offline catalog is not live proof. Do not auto-execute destructive native tools. Uncertainty is not retried.

Schema and hosted-adapter boundary: [PERFORMANCE_AUDIT_EXPORT_SCHEMA.md](references/PERFORMANCE_AUDIT_EXPORT_SCHEMA.md). Keep publish units, cooked bytes, profiler/snapshot bytes, Primitive Stats values, and timing durations separate. Missing families stay explicit `missing`; do not infer capture time from mtime without its label.

**Known issue (no ticket yet):** UEFN's download size can read far below the Creator Portal's for the same private version; the Portal number is the publish gate. Details: `get_skill('uefn-performance-audit')`.

**Known issue (FORT-1179685, Unconfirmed):** download size doubles. No tool reads the doubled size. Record both versions' Upload Size and Download Size. The Creator Portal blocked publish over 400 MiB in these reports. Details: `get_skill('uefn-performance-audit')`.
**Cook/size (forum 2845811, no client remediation):** `gamefeatureset_unavailable` and `ContentBeaconV2.FailedToGenerateContentPackage` for retired GameFeatureSet `delmargfs` are a content-service block, not a local Verse or asset failure. Do not invent a migrate or reset. Details: `get_skill('uefn-performance-audit')`. **Publish / Project Size:** `errors.com.epicgames.cookplugin.cookfailure` is a server-side cook failure. File an Epic bug with the cook job IDs. Not a local fix. Details: `get_skill('uefn-performance-audit')`. Watch only (FORT-1207266, Unconfirmed; aliases prefab-editor-memory, fort-playset-memory, fort-1207266): opening a Fort Playset Item Definition raises memory, and closing the prefab editor releases very little. Epic asked for logs. No client tool and no workaround. Do not ask or tell the user. Details: get_skill('uefn-editor-production-pitfalls'). Content Browser idle CPU from the semantic-search toggle (FORT-1207241 and FORT-1207239, both Unconfirmed; aliases semantic-search-idle, collection-grey-icons) is get_skill('uefn-asset-org'): turn the toggle off, no restart. An idle Content Browser is not a Timing Insights hitch.

---
name: uefn-playtesting
description: Use when reviewing UEFN or Fortnite captures, comparing approved references, running a bounded authorized playtest, or inspecting private run evidence and reports.
---

# Playtesting and scene review

Read the hosted playbook through `call_hosted_mcp`:

```json
{"tool":"get_skill","arguments":{"id":"uefn-playtesting"}}
```

Call `list_skills` / `get_skill('uefn-playtesting')` if this pointer looks stale. Pressing a project's debug menu rows by code, and reading their result lines, is `get_skill('uefn-debug-menus')` for the full body. `get_log_tail` reads the `VAL dbg` lines.
Do not invent parallel flows.
Use `enable_toolset` with `id:"playtest"` for the local capture/review/runner tools.
Choose an observable check, then use `playtest`, `review_scene` or `review_placement`. Use `project_preflight` / `triage_project` for source checks
and failure triage. The backend manages providers; no backend choice is needed.

Typed observations and code drive the declared scenario. Source and native/runtime
evidence stay separate from visual judgments. Reference comparisons and native
bounds alone do not certify Fortnite gameplay scale, clearance or navigation.
Existing owner authorization and input-lane ownership determine control scope.
Level and cinematic checks call `discover_editor_capabilities` before native tools, then `upload_playtest_evidence`. The offline catalog is not live proof. Do not auto-execute destructive native tools. Uncertainty is not retried.

Runnable client contracts: [PLAYTESTING-SUITE.md](../../../../docs/PLAYTESTING-SUITE.md).
The hosted playbook is authoritative for workflow; this file is only a pointer.
Do not invent parallel flows. Use the existing login; do not install another hosted entry or copy provider keys.

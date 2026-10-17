---
name: uefn-memory-zone-spawners
description: "Reduce a UEFN memory calculation led by the project Assets and _Verse packages: audit which placed actors charge them, then bake static Scene Graph to HISM or replace Verse Scene Graph with zone spawners. Child of uefn-performance-audit. Hosted playbook; editor scripts on this machine default to a dry run."
---

# Zone spawners and HISM bake

**When to use:** publish memory is over the limit, or close to it, and Top Resources is led by the project `Assets` and `_Verse` packages, or before placing many Scene Graph prefabs. Example mount: `/ExampleProject`.

**Not for:** download size, Timing Insights, Spatial Profiler, or evidence collection. Those stay on `get_skill('uefn-performance-audit')`. This child does not upload.

Child of `get_skill('uefn-performance-audit')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-memory-zone-spawners')` through `call_hosted_mcp` for the full playbook. Do not invent parallel flows.

**On this machine:** `run_editor_python` runs `scripts/memcalc_charge_audit.py` first (read-only) and `scripts/sg_bake.py`. `convert_*` and `remove_placed` delete placed Scene Graph only when `confirm=True`; the default is a dry run. `scripts/parse_memcalc_summary.py` parses the editor log with no editor. Both editor scripts are unverified until a first live relay run. Verse templates under `templates/` are unchecked adaptations. Steps and API names: [SCRIPT_USAGE.md](references/SCRIPT_USAGE.md).

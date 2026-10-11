---
name: uefn-performance-audit
description: "Audit UEFN memory, download size, and startup performance. Use before inventing a memory or Timing Insights workflow. Playbook is hosted get_skill('uefn-performance-audit'). Local scripts collect evidence, export traces, and review a bundle."
---

# UEFN performance audit

**When to use:** publish memory, download size, Memory Snapshot, Spatial Profiler, or Timing Insights. Example project: `/ExampleProject`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-performance-audit')` first for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Local scripts (Python 3.10+, standard library). Run them from the shell. They do not upload, control the editor, or delete content.

- `python skills/uefn-performance-audit/scripts/diagnose_memory_calculation.py --json` — classify the latest `UnrealEditorFortnite.log` attempt without touching the editor. On 42.30 City module versions 2123, 2124, and 2126, a stuck activity recovered only after cook was terminal and the latest states were minigame `PreGame`, spatial `Ready`, and sampler `Ready`: inspect the live UI, choose **Skip Fix-up** if prompted, then click the visible **Launching Memory Calculation...** activity's **Cancel** once. Watch for sampler `Initializing -> InProgress`. Never use this while cook or sampling is active, never infer it from a beacon timeout alone, and do not press **Start Game**; v2126 changed the sampler to `Idle` and launched the normal minigame.
- `python skills/uefn-performance-audit/scripts/collect_evidence.py --config skills/uefn-performance-audit/templates/collection_config.template.json --output NEW_DIR` — copy Logs and configured exports into a new hashed bundle.
- `python skills/uefn-performance-audit/scripts/export_timing_insights.py TRACE.utrace --insights UNREAL_INSIGHTS_EXE --output NEW_DIR` — plan a saved-trace export; add `--execute` to run it.
- `python skills/uefn-performance-audit/scripts/audit_capture_bundle.py init --output NEW_DIR` — write a starter manifest; `review MANIFEST.json --output NEW_REPORT_DIR` writes `audit.json` and `report.html`.
- `python skills/uefn-performance-audit/scripts/package_skill.py --output NEW.zip` — zip this folder with a hash manifest. The zip must be new and outside the skill directory.

---
name: uefn-production-loops
description: Use when iterating on UEFN levels, PCG, animation, cinematics or imported assets with installed tool discovery, source preflight, native placement probes and visual evidence.
---

# Production loops with source and native evidence

Read the hosted playbook through `call_hosted_mcp`:

```json
{"tool":"get_skill","arguments":{"id":"uefn-production-loops"}}
```

Call `list_skills` / `get_skill('uefn-production-loops')` if this pointer looks stale. Do not invent parallel flows.

`discover_editor_capabilities` and `project_preflight` are core tools. Use
`enable_toolset` with `id:"playtest"` for `triage_project`, `placement_probe` and
`review_placement`. `author_verse` gathers hosted grounding and cloud compilation;
`build_scene_graph` is the explicit bounded local mutation path.
Use the returned installed schemas for Epic operations; do not infer tool names
from release-note headings. A clean source preflight, visual match or editor
trace establishes only its own evidence, not runtime acceptance. PCG Data View is one actor at a time (`GetNodeDataView` / `ExecuteGraphInstance`); an overlap freezes the editor. Read bundled skills such as `Skill_PCGGraphGeneration` with `read_epic_skill`. Batch Python is `get_skill('uefn-python-scripting')`. `RunPCGInstantGraph` stays a direct call. PCG Toolset dotted call_tool names (aliases `pcg-dotted-tool`, `dotted-tool-name`; forum https://forums.unrealengine.com/t/2876693): Epic staff moved the vague not-found fix to v44.10 (December 17). As of 4 December 2026 that date had not arrived and the post does not say v44.10 has shipped. Pass separate `toolset_name` and `tool_name` from `action=list`. Do not send one dotted string. The relay split is not the editor fix and was not re-tested. Not tested in a live UEFN editor. Details: `get_skill('epic-valkyrie-mcp')`.
Cinematic, level, and profiling checks call `discover_editor_capabilities` before native tools, then use private `upload_playtest_evidence`. The offline catalog is a snapshot, not live availability. Do not auto-execute destructive native tools. Uncertainty is not retried.

Read [EPIC-CAPABILITIES.md](../../../../docs/EPIC-CAPABILITIES.md) for discovery/cache and
preflight semantics, and [JEV-PLAYTEST-SUITE.md](../../../../docs/JEV-PLAYTEST-SUITE.md)
for runnable examples. Full workflow bodies stay hosted.

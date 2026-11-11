---
name: uefn-geometry-bake-and-prune
description: Use before choosing HISM, ISM, a static mesh, a creative prop, or Scene Graph for repeated content, before baking a Scene Graph building into an HISM shell, or before deleting unused content. Call hosted get_skill('uefn-geometry-bake-and-prune') via the uefn-mcp client (call_hosted_mcp). Hosted aliases geometry-bake, geometry-prune, bake-and-prune. Playbook only.
---

# Geometry bake and prune

**When to use:** representation choice, baking a placed Scene Graph building into an HISM shell, a safe unused-content delete gate, hidden device collision, and measuring which lever moves which number. Hosted aliases `geometry-bake`, `geometry-prune`, and `bake-and-prune`.

**What it does not do:** the five measurements and cook/size failures stay `get_skill('uefn-performance-audit')`. The building grid stays `get_skill('uefn-building')`. Runtime kit assembly stays `get_skill('uefn-scene-graph-kits')`. The staged Verse file budget stays `get_skill('uefn-scene-building')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-geometry-bake-and-prune')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT tool. `build_performance_audit` does not upload, control the editor, or delete content. Editor checks stay `check_validation` and `run_editor_python`.

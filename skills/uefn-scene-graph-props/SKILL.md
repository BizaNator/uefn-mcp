---
name: uefn-scene-graph-props
description: Use before turning props, signs, posters, shelf variety, or set dressing into Scene Graph entities and prefabs, or before batch-placing dressing in the editor. Call hosted get_skill('uefn-scene-graph-props') via the uefn-mcp client (call_hosted_mcp). Hosted aliases scene-graph-props, sg-props. Playbook only.
---

# Scene Graph props

**When to use:** item and weapon prefabs, signs, runtime posters, vertex-colour product variety, screen flipbooks, dressing placement, stores, kit buildings, and lifts. Hosted aliases `scene-graph-props` and `sg-props`.

**What it does not do:** prefab, scene-event, and LUF basics stay `get_skill('uefn-scene-building')`. Runtime kit assembly stays `get_skill('uefn-scene-graph-kits')`. The building grid stays `get_skill('uefn-building')`. Item definitions stay `get_skill('uefn-itemization')`. Weapon templates stay `get_skill('uefn-custom-weapons')`. Materials and MASK convert stay `get_skill('uefn-materials')` and `get_skill('uefn-vcol-items')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-scene-graph-props')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT tool. Author entities from a spec with `author_scene_graph_entities` (plain JSON only; no material-asset serializer).

---
name: uefn-scene-graph-kits
description: Build kits, buildings, towers, rides, doors and lit props as Scene Graph entity trees for any W x D x floors - per-entity material variation without CPD or a saved MI per variant (generated mesh-component slot fields + MI_X{}), keyframed_movement_component motion, scene events inside a prefab, runtime vs editor-time assembly and entity budgets vs the SpawnProp cap. Not for the building grid, piece sizes or galleries, or a single prefab override.
---

# UEFN Scene Graph kits (entity trees, per-entity materials, motion, runtime assembly)

**When to use:** a kit or building assembled from many entities (runtime or editor-time), per-entity material parameters through generated slot fields and `MI_X{}`, keyframed doors / rides / movers, scene events inside a prefab, entity budgets and deferred chunked builds.

**Not for:** the building grid, piece sizes and galleries (`get_skill('uefn-building')`); one prefab's Details-panel override, LUF transforms and prefab basics (`get_skill('uefn-scene-building')`); material graphs (`get_skill('uefn-materials')`); per-player state (`get_skill('uefn-multiplayer-state')`).

Child of `get_skill('uefn-scene-building')`. Sibling of `get_skill('uefn-building')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-scene-graph-kits')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Client tools: confirm generated slot and parameter names with `search_digest` / `get_symbol` (project Assets digest) before writing Verse; author entities and prefabs from a spec with `author_scene_graph_entities` (local skill `skills/scene-graph-author`; it has no material serializer); compile with `compile_project`.

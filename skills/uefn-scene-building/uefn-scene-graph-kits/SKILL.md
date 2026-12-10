---
name: uefn-scene-graph-kits
description: Build kits, buildings, towers, rides, doors and lit props as Scene Graph entity trees for any W x D x floors. Per-entity materials use generated mesh-component slot fields and MI_X{} (no CPD, no saved MI per variant). Also keyframed_movement_component, scene events inside a prefab, and runtime prefab assembly. Not the building grid, piece sizes, galleries, or a single prefab override. Scene Graph entity cost is not the creative_prop SpawnProp quota.
---

# UEFN Scene Graph kits (entity trees, per-entity materials, motion, runtime assembly)

**When to use:** a kit or building assembled from many entities (runtime or editor-time), per-entity material parameters through generated slot fields and `MI_X{}`, keyframed doors / rides / movers, scene events inside a prefab, and deferred chunked runtime builds.

**Not for:** the building grid, piece sizes and galleries (`get_skill('uefn-building')`); one prefab's Details-panel override, LUF transforms and prefab basics (`get_skill('uefn-scene-building')`); material graphs (`get_skill('uefn-materials')`); per-player state (`get_skill('uefn-multiplayer-state')`). Native vehicle spawners stay `get_skill('uefn-level-scripting')`.

Child of `get_skill('uefn-scene-building')`. Sibling of `get_skill('uefn-building')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-scene-graph-kits')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Client tools: confirm generated slot and parameter names with `search_digest` / `get_symbol` (project Assets digest) before writing Verse; author entities and prefabs from a spec with `author_scene_graph_entities` (local skill `skills/scene-graph-author`; it has no material serializer); check snippets with `compile_check` before `compile_project`.

**Known issue (no ticket yet):** a far `mesh_component` reached by vehicle can stay disabled (no mesh, no collision) and `Enable()` does not restore it. Details: `get_skill('uefn-scene-graph-kits')`.

**Known issue (FORT-1204957, Needs Triage):** a `keyframed_movement_component` on a `fort_character` jitters during playback. Details: `get_skill('uefn-scene-graph-kits')`.
**FORT-1204097 (Unconfirmed):** child entities parented under `fort_character.GetEntity[]` stop rendering on other clients after a short relevancy exit. `project_preflight` warns and does not change ok. Details: `get_skill('uefn-scene-graph-kits')`, child of `get_skill('uefn-scene-building')`.

**Large runtime spawns:** never add a whole tree with one `AddEntities` call. Build it detached, then attach it through one session-wide budget: static pieces first in batches, logic entities whole and last. A one-frame spawn of ~115-entity interiors crashed an Xbox One S. Pattern and module: `get_skill('uefn-scene-graph-kits')`, "Large runtime spawns".

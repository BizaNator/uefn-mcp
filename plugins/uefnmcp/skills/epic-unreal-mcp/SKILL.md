---
name: epic-unreal-mcp
description: Pointer to Epic's Unreal Editor MCP (call_unreal_mcp). Unconfirmed UE 5.8.4 report that read_graph_dsl and get_node_type_pins dirtied Blueprints (aliases blueprint-inspection, read-graph-dsl, get-node-type-pins). This is not a UEFN claim. Playbook is hosted get_skill('epic-unreal-mcp').
---

# Epic Unreal Editor MCP

**When to use:** Unreal Editor 5.8+ MCP on this PC (`call_unreal_mcp`), or `read_graph_dsl` / `get_node_type_pins` (aliases `blueprint-inspection`, `read-graph-dsl`, `get-node-type-pins`).

Call hosted MCP tools `list_skills` / `get_skill('epic-unreal-mcp')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Unconfirmed (UE 5.8.4, no FORT number, forum https://forums.unrealengine.com/t/2876706):** one report says `read_graph_dsl` and `get_node_type_pins` returned success and still dirtied Blueprints. This is not a UEFN claim. This client relay forwards `call_unreal_mcp` and this repo does not show that mutation. If a package is dirty after an inspection call, do not save. Confirm names with `call_unreal_mcp` `action=list`. No client repair. Not tested in a live UEFN editor. Details: `get_skill('epic-unreal-mcp')`.

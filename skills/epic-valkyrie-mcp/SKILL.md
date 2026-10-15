---
name: epic-valkyrie-mcp
description: Use Epic's built-in UEFN MCP server (the Valkyrie toolsets, shipped in Fortnite Ecosystem v42.00) alongside uefn-mcp — connecting it past the port trap, wiring Verse @editable references, editing UMG widget trees, binding Verse event fields to UMG, and driving pushes/playtests. Use when an agent needs editor capabilities uefn-mcp does not provide, when Epic's MCP returns 500s, or when a dialog used to stall MCP.
---

# Epic's built-in UEFN MCP (Valkyrie toolsets)

**When to use:** Epic's in-editor MCP (Valkyrie) — connect past the port trap, wire Verse `@editable`s, edit UMG widget trees, bind a Verse event field to UMG, or drive pushes/playtests. Complementary to uefn-mcp, not a replacement.

Call hosted MCP tools `list_skills` / `get_skill('epic-valkyrie-mcp')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Object-typed `@editable` writes stay on this client: `bind_verse_editable_reference` / `inspect_verse_editable_reference`.

**42.30:** Epic MCP can bind a Verse event field to a UMG widget. Dialog popups no longer stall MCP waiting for user input.

## Entity/Python toolset missing from `list_toolsets`

The engine's Python-backed toolsets (including `ValkyrieToolset.EntityToolset`) load only after `ValkyriePythonToolset`
enables Python. If an editor lists only generic toolsets, enable `ValkyriePythonToolset` first, then `list_toolsets`
again and `describe_toolset ValkyrieToolset.EntityToolset`; also check `bEnableToolsetsForProject = true` in the
`.uefnproject` and compare the engine version (HYDRA 42.30 lists it). See `skills/scene-graph-author` for the call shapes
and the prefab route (`SceneGraphScriptSubsystem`).

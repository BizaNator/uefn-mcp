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

## Entity/Python toolset missing from `list_toolsets` (UNPROVEN, under investigation)

2026-10-14: a laptop editor on the SAME engine as HYDRA (6.0.0-58813929 Release-42.30) advertised neither
`ValkyrieToolset.EntityToolset` nor `ValkyriePythonToolset`, while HYDRA lists the entity toolset. "Enable
ValkyriePythonToolset first" was tried as a hypothesis and did NOT reproduce (describe returns not found, no enable
method exposed); a version mismatch is ruled out. The differing setting is still being identified (read-only config
diff of `.uefnproject`, editor per-project user settings, `.mcp.json`, launch arguments). Check
`bEnableToolsetsForProject = true` first; see `skills/scene-graph-author` for call shapes on an editor that lists it.

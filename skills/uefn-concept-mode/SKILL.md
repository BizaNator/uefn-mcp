---
name: uefn-concept-mode
description: Concept → GDD cycle for a UEFN island — pick one playable loop and theme, then persist a Doc pack (GDD, runbook, theme, play loop). Use before inventing a mode, theme, or design document. Hosted playbook; client write_project_doc saves the pack under Content/Docs.
---

# UEFN concept → GDD cycle

**When to use:** picking a game mode, theme, or play loop, or writing a GDD / Doc pack. Do not invent lore or APIs.

Call hosted MCP tools `list_skills` / `get_skill('uefn-concept-mode')` for the full playbook. Do not invent parallel flows.

Then `call_hosted_mcp` with `list_agent_types` / `get_agent_type` / `write_design_doc`. Hosted MCP does not write the island — persist the returned pack with CLIENT `write_project_doc` under `Content/Docs/<slug>/` (`dryRun` first).

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

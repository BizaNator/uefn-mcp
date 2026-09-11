---
name: uefn-p4
description: Epic/Perforce (P4) workflows for UEFN — depot paths, workspace sync, checkout/edit, submit hygiene, stream/branch notes. Use before depot/sync/checkout work. Submit stays human-gated.
---

# UEFN Perforce (P4)

**When to use:** depot paths, workspace sync, checkout/edit, or P4 status on a UEFN island. Do not submit from the agent.

Call hosted MCP tools `list_skills` / `get_skill('uefn-p4')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Read-only local wrappers: `p4` (`info`, `opened`, `where`, `sync-preview` = `p4 sync -n`, `status`). Submit stays human-gated.

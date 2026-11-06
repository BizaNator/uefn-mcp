---
name: uefn-in-island-transactions
description: In-island transactions — sell for V-Bucks, entitlement offers, offer validation, sandbox vs live, and refunds/compliance. Hosted aliases island-purchases, offer-validation, vbucks. Child of uefn-ui. Pointer to the hosted playbook.
---

# In-island transactions

**When to use:** sell for V-Bucks / offer lifecycle, entitlement offers, offer validation, sandbox vs live, or refunds/compliance. Hosted aliases `island-purchases`, `offer-validation`, `vbucks`. Child of `get_skill('UI')` (hosted `uefn-ui`). Alias `in-island-transactions` (FORT-1181959) stays `get_skill('uefn-epic-update-troubleshooting')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-in-island-transactions')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT tool. Confirm every type and signature against the project's Verse digest before writing code, then follow `get_skill('verse-change-workflow')`.

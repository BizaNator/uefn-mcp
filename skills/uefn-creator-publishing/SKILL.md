---
name: uefn-creator-publishing
description: Publish this island from Creator Portal (IARC, private and public versions). Use when asked to publish an island. Hosted aliases creator-portal, publish-island, iarc. Playbook is hosted get_skill('uefn-creator-publishing'). No CLIENT publish or upload tool.
---

# Creator publishing

**When to use:** "publish this island", Creator Portal, or IARC (hosted aliases `creator-portal`, `publish-island`, `iarc`).

Child of hosted production-workflow. This checkout has no production-workflow skill folder, so the pointer lives here.

Call hosted MCP tools `list_skills` / `get_skill('uefn-creator-publishing')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT publish, upload, or offer-validation tool. Editor and Creator Portal paths stay manual.

Sell for V-Bucks / offer lifecycle → `get_skill('uefn-in-island-transactions')` (child of `get_skill('UI')`). Stuck In-Island Transactions check (FORT-1181959, alias `in-island-transactions`) stays `get_skill('uefn-epic-update-troubleshooting')`.

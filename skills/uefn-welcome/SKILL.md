---
name: uefn-welcome
description: First-run welcome for uefn-mcp. Use on first session or when client_status.onboarding.complete is false. Ask once what they want to build; first action after that is always list_skills + get_skill('uefn-welcome'). Do not nag every message.
---

# UEFN welcome

**When to use:** first session, or when `client_status.onboarding.complete` is false, before inventing a first-session flow.

Call hosted MCP tools `list_skills` / `get_skill('uefn-welcome')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Ask once what they want to build. First action after that is always `call_hosted_mcp` `list_skills` then `get_skill('uefn-welcome')`. Then offer Studio Sync package/upload, Fab prepare (`enable_toolset('fab')` → `prepare_fab_source`), custom items via `get_skill('uefn-itemization')`, or just wire the editor. Then call `complete_onboarding`.

Sell for V-Bucks / offer lifecycle → `get_skill('uefn-in-island-transactions')` (child of `get_skill('UI')`; hosted aliases island-purchases, offer-validation, vbucks). Publish this island → `get_skill('uefn-creator-publishing')` (hosted aliases creator-portal, publish-island, iarc). No CLIENT tool for publish, upload, or offer validation.

Studio/project skills and rules: hosted `get_skill('uefn-welcome')` merges them in, labeled. Add or update them with `studio_skill_upsert` (dry_run first); they stay private to the studio and are not uefnmcp submissions.

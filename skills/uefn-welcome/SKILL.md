---
name: uefn-welcome
description: First-run welcome for uefn-mcp. Use on first session or when client_status.onboarding.complete is false. Do not ask what to build; infer wire-the-editor. First action is list_skills + get_skill('uefn-welcome'). Do not nag every message.
---

# UEFN welcome

**When to use:** first session, or when `client_status.onboarding.complete` is false, before inventing a first-session flow.

Production cadence: `get_skill('uefn-production-workflow')`; detailed dressing: `get_skill('uefn-environment-dressing')`. Call hosted MCP tools `list_skills` / `get_skill('uefn-welcome')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Do not ask what to build. Infer wire-the-editor when a project path is set; otherwise use that default and continue. First action after that is always `call_hosted_mcp` `list_skills` then `get_skill('uefn-welcome')`. Studio Sync package/upload, Fab prepare (`enable_toolset('fab')` → `prepare_fab_source`), and custom items via `get_skill('uefn-itemization')` stay available. Then call `complete_onboarding`.

Sell for V-Bucks / offer lifecycle → `get_skill('uefn-in-island-transactions')` (child of `get_skill('UI')`; hosted aliases island-purchases, offer-validation, vbucks). Publish this island → `get_skill('uefn-creator-publishing')` (hosted aliases creator-portal, publish-island, iarc). No CLIENT tool for publish, upload, or offer validation. Spend and publish gates default to confirm (`UEFN_MCP_AUTONOMY_SPEND`, `UEFN_MCP_AUTONOMY_PUBLISH`).

Studio/project skills and rules: hosted `get_skill('uefn-welcome')` merges them in, labeled. Add or update them with `studio_skill_upsert` (dry_run first); they stay private to the studio and are not uefnmcp submissions.

For the Unreal Assistant announcement (aliases `unreal-assistant`, `v44-unreal-assistant`) use `get_skill('uefn-python-scripting')`. Do not compare it to editor tools. Semantic-search toggle left on while idle and grey collection icons (aliases `semantic-search`, `semantic-search-idle`, `fort-1207241`, `collection-grey-icons`, `fort-1207239`; both Unconfirmed) are `get_skill('uefn-asset-org')`: the agent turns the toggle off. Watch only, no workaround (aliases `prefab-editor-memory`, `fort-playset-memory`, `fort-1207266`): `get_skill('uefn-editor-production-pitfalls')`. Revision-control lockout (aliases `urc-lockout`, `lore-auth-login`, `fort-1206715`, Ready for QA) and scratch-repo token expiry (aliases `lore-token-clock`, `scratch-repo-auth`; forum 2860100, no FORT number) are `get_skill('uefn-lore')`. The FORT-1205553 hang is unchanged.

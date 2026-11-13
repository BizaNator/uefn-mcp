---
name: uefn-creator-publishing
description: Publish this island from Creator Portal — private version through release, IARC, media specs, and tags. Hosted aliases creator-portal, publish-island, iarc. Child of uefn-production-workflow. Child skill: uefn-upload-moderation-gate. Pointer to the hosted playbook. No CLIENT publish or upload tool. 43.10: Enable Control Rigs in Verse may fail to launch; experimental Perception and Loot Pool cannot publish yet.
---

# Creator publishing

**When to use:** "publish this island", or before a Creator Portal private version through release, IARC, media specs, or tags. Hosted aliases `creator-portal`, `publish-island`, `iarc`. Child of `get_skill('uefn-production-workflow')`. Upload moderation is the child `get_skill('uefn-upload-moderation-gate')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-creator-publishing')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT publish tool. Do not invent a release or compliance flow.

**43.10:** experimental Enable Control Rigs in Verse may fail to launch. Experimental Perception (`get_skill('uefn-scene-graph-perception')`, child of `get_skill('uefn-scene-building')`) and Loot Pool (`get_skill('uefn-loot-pools')`, child of `get_skill('uefn-inventory')`) cannot publish yet. `project_preflight` and doctor warn and do not block. Details: `get_skill('uefn-creator-publishing')` and `get_skill('uefn-epic-update-troubleshooting')`. **Creator Portal (FORT-1194342, Needs Triage):** since 43.00 an `event(t)` passed to `awaitable()` or `awaitable(true)` compiles locally and fails published validation. Use `awaitable(any)` or a matching type. `get_skill('uefn-verse-pitfalls')` and `get_skill('uefn-creator-publishing')`.

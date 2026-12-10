---
name: uefn-tag-driven-gameplay
description: Use before designing or reviewing Verse gameplay where behaviour comes from gameplay tags and shared data tables instead of per-object device wiring, and when a tagged object does not answer. Call hosted get_skill('uefn-tag-driven-gameplay') via the uefn-mcp client (call_hosted_mcp). Hosted aliases tag-driven, gameplay-tags. Playbook only.
---

# Tag-driven gameplay

**When to use:** tag taxonomy, world events, interaction verbs, gate hints, loot, effects, NPC needs, teams, missions, and a save-at-defined-points policy. Hosted aliases `tag-driven` and `gameplay-tags`.

**What it does not do:** compile traps stay `get_skill('uefn-verse-pitfalls')`. Device binding stays `get_skill('uefn-level-scripting')`. Player state stays `get_skill('uefn-multiplayer-state')`. Items and inventories stay `get_skill('uefn-itemization')` and `get_skill('uefn-inventory')`. Progression API quests stay `get_skill('uefn-progression-quests')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-tag-driven-gameplay')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT tool. Confirm every type and signature with `search_digest` / `get_symbol`, then follow `get_skill('verse-change-workflow')`.

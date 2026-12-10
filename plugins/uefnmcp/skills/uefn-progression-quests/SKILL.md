---
name: uefn-progression-quests
description: Build quests in Verse with the Progression API (out of Experimental and publishable since Fortnite v43.00) — quests, objectives, participants, collections, completion reasons, rewards, persistence, and migrating a pre-43.00 project. Pointer to the hosted playbook.
---

# Progression API quests

**When to use:** before writing Verse that creates quests, objectives, or quest rewards with `/Verse.org/Progression`, `/UnrealEngine.com/Progression`, or `/Fortnite.com/Progression`, or before pushing a project that used the experimental Progression API.

Call hosted MCP tools `list_skills` / `get_skill('uefn-progression-quests')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Confirm every type and signature against the project's Verse digest before writing code, then follow `get_skill('verse-change-workflow')` and compile.

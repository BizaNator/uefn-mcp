---
name: uefn-verse-pitfalls
description: Verse compiler and API traps that cost real debugging time — failure expressions vs booleans, missing ToString overloads, map lookups that are not options, generated-code newline corruption, why the API catalogue disagrees with the editor, and version-scoped known issues for fort_template_ability.Use and prop-manipulator events. Use when writing or generating Verse, and when a compile error's message does not match what the code looks like it is doing.
---

# Verse pitfalls

**When to use:** writing or generating Verse, when a compile error's message does not match what the code looks like it is doing, or when `fort_template_ability.Use` or a prop-manipulator damage event misbehaves.

Call hosted MCP tools `list_skills` / `get_skill('uefn-verse-pitfalls')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Known issue (FORT-1143321, Closed, fixed for 42.40):** `fort_template_ability.Use` with `ability_context` Instigator set to a player fails on player targets and works on NPCs.

**Known issue (FORT-1022796, Backlogged):** The ticket covers `DamagedEvent` on `SpawnProp` (also `HarvestingEvent`). Community workarounds from thread 1201347, not the ticket: `DestroyedEvent`, pre-place a hidden prop under `/ExampleProject` and teleport it, or turn off Is Spatially Loaded.

---
name: uefn-editor-production-pitfalls
description: Use when the editor crashes or hangs during scripted work, a save strips or nulls a placed device, a session will not start, or a memory number jumps, and before bulk scripted edits on a large level. Call hosted get_skill('uefn-editor-production-pitfalls') via the uefn-mcp client (call_hosted_mcp). Hosted aliases editor-pitfalls, production-pitfalls. Playbook only.
---

# Editor production pitfalls

**When to use:** a symptom index for editor crashes, saves that strip devices, dirty packages, data layers, launch stalls, cooks, and playtest logs. Hosted aliases `editor-pitfalls` and `production-pitfalls`.

**What it does not do:** modal dialogs and relay game-thread timeouts stay `get_skill('uefn-editor-dialogs')`. Verse compile traps stay `get_skill('uefn-verse-pitfalls')`. An update that will not install stays `get_skill('uefn-epic-update-troubleshooting')`. Memory measurement stays `get_skill('uefn-performance-audit')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-editor-production-pitfalls')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT tool. List and answer modals with `get_editor_dialogs` / `dismiss_editor_dialog`. Read update state with `epic_update_state` before closing processes.

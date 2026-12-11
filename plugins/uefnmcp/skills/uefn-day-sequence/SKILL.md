---
name: uefn-day-sequence
description: 43.10 Day Sequence device Verse API (Enable, Disable, IsEnabled, FadeIn, FadeOut, and the day/night, sky, fog, and sunlight fields). Hosted alias day-sequence. Child of uefn-level-scripting. Playbook only. Call get_skill('uefn-day-sequence'). Watch only: a custom Light Function on the Day Sequence Sun does not show in game (no FORT ticket; forum 2875613).
---

# Day Sequence

**When to use:** before inventing the 43.10 Day Sequence device Verse API. Hosted alias `day-sequence`. Child of `get_skill('uefn-level-scripting')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-day-sequence')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Confirm names with `search_digest` / `get_symbol`. Parent context stays `get_skill('uefn-level-scripting')`. Watch only: a custom Light Function on the Day Sequence Sun does not show in game (no FORT ticket; forum 2875613). Do not invent a workaround. Details: `get_skill('uefn-day-sequence')`.

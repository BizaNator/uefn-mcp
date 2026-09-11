---
name: uefn-verse-pitfalls
description: Verse compiler and API traps that cost real debugging time on a shipping UEFN island — failure expressions vs booleans, missing ToString overloads, map lookups that are not options, generated-code newline corruption, and why the API catalogue disagrees with the editor. Use when writing or generating Verse, and when a compile error's message does not match what the code looks like it is doing.
---

# Verse pitfalls

**When to use:** writing or generating Verse, or when a compile error's message does not match what the code looks like it is doing.

Call hosted MCP tools `list_skills` / `get_skill('uefn-verse-pitfalls')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

---
name: uefn-creator-publishing
description: Creator Portal publishing — private version through release, IARC, media specs, and tags. Child of uefn-production-workflow. Pointer to the hosted playbook.
---

# Creator publishing

**When to use:** before taking an island from a Creator Portal private version through release, or before IARC, media specs, or tags. Child of `get_skill('uefn-production-workflow')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-creator-publishing')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT publish tool. Do not invent a release or compliance flow.

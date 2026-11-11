---
name: uefn-ai-crew-production
description: Use when several AI agents share one UEFN editor, depot, or project, or when a lead must check whether a seat's done is real. Call hosted get_skill('uefn-ai-crew-production') via the uefn-mcp client (call_hosted_mcp). Hosted aliases ai-crew, crew-production. Playbook only.
---

# AI crew production

**When to use:** several agents on one editor and one depot — shared lanes, the heavy-op lock, import lock, multi-agent Perforce, project guard, generated indexes, and lead verification. Hosted aliases `ai-crew` and `crew-production`.

**What it does not do:** single-agent depot, sync, and checkout stay `get_skill('uefn-p4')`. Modal dialogs stay `get_skill('uefn-editor-dialogs')`. Bounded playtests stay `get_skill('uefn-playtesting')`. One Verse change stays `get_skill('verse-change-workflow')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-ai-crew-production')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT tool. Submit stays human-gated. After a relay game-thread timeout, call `get_editor_dialogs` before another editor write.

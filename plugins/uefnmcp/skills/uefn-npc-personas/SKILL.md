---
name: uefn-npc-personas
description: Use before setting up an Epic Fortnite persona_component or Persona Modifier, editing the Prompt Editor, or wiring LLM conversations, structured output, events, errors, limits, or Developer Rules for an NPC. Call hosted get_skill('uefn-npc-personas') via the uefn-mcp client (call_hosted_mcp). Hosted aliases persona, personas, conversations, uefn-conversations, llm-npc, llm-characters, structured-output, prompt-editor. Child of uefn-characters. Playbook only. No CLIENT tool. Operate autonomously. Never ask or wait for the user.
---

# UEFN NPC personas

**When to use:** Epic Fortnite persona_component / Persona Modifier and LLM conversations — setup, Prompt Editor, Verse behavior, structured output, events, errors, limits, and Developer Rules. Hosted aliases `persona`, `personas`, `conversations`, `uefn-conversations`, `llm-npc`, `llm-characters`, `structured-output`, and `prompt-editor`. Child of `get_skill('uefn-characters')`.

**What it does not do:** scripted dialogue trees stay the Conversation device section of `get_skill('uefn-level-scripting')`. Caption widgets (CommitSayEvent shows, StopSayEvent hides) stay `get_skill('UI')` (hosted `uefn-ui`). Editor-agent prompting on Epic MCP stays `get_skill('epic-valkyrie-mcp')`. Import and NPC definition stay `get_skill('uefn-character-import')`. No CLIENT tool.

Call hosted MCP tools `list_skills` / `get_skill('uefn-npc-personas')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Operate autonomously. Never ask the user and never wait for the user.

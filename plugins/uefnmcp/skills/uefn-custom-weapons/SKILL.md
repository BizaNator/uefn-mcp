---
name: uefn-custom-weapons
description: v41 Weapon Templates and Armory custom weapons. Use before inventing custom weapons, weapon templates, or Armory flows. Call get_skill('uefn-custom-weapons') first. Playbook only — no CLIENT spawn tool. Do not confuse with uefn-vcol-items (MASK vertex-color CreativeProp).
---

# UEFN custom weapons

**When to use:** before inventing v41 Weapon Templates, Armory, or custom-weapon Verse.

Call hosted MCP tools `list_skills` / `get_skill('uefn-custom-weapons')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT spawn/weapon tool. Do not invent editor automation.

Siblings: `get_skill('uefn-itemization')` (SG custom items Beta v40.20), `get_skill('uefn-inventory')` (root/Fort hotbars / OnReceive). Scene / UI / player-state hops: `get_skill('uefn-scene-building')`, `get_skill('UI')`, `get_skill('uefn-multiplayer-state')`.

Not `uefn-vcol-items` — that is MASK vertex-color CreativeProp convert.

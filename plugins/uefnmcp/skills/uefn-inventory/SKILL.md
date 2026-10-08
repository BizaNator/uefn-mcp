---
name: uefn-inventory
description: Root/Fort hotbars and OnReceive inventory. Use before inventing inventory, hotbars, or item-receive Verse. Call get_skill('uefn-inventory') first. Playbook only — no CLIENT tool. Do not confuse with uefn-vcol-items (MASK vertex-color CreativeProp).
---

# UEFN inventory

**When to use:** before inventing root/Fort hotbars, OnReceive, or inventory Verse.

Call hosted MCP tools `list_skills` / `get_skill('uefn-inventory')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT inventory/hotbar tool. Do not invent editor automation.

Siblings: `get_skill('uefn-itemization')` (SG custom items Beta v40.20), `get_skill('uefn-custom-weapons')` (v41 Weapon Templates / Armory). UI / player-state hops: `get_skill('UI')`, `get_skill('uefn-multiplayer-state')`.

Not `uefn-vcol-items` — that is MASK vertex-color CreativeProp convert.

---
name: uefn-itemization
description: Scene Graph custom items (Beta v40.20). Use before inventing itemization, custom items, or item definitions. Call get_skill('uefn-itemization') first. Playbook only — no CLIENT convert/spawn tool. Do not confuse with uefn-vcol-items (MASK vertex-color CreativeProp).
---

# UEFN itemization

**When to use:** before inventing Scene Graph custom items (Beta v40.20), item definitions, or itemization flows.

Call hosted MCP tools `list_skills` / `get_skill('uefn-itemization')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT convert/spawn/editor tool. Do not invent editor automation.

Siblings: `get_skill('uefn-inventory')` (root/Fort hotbars / OnReceive), `get_skill('uefn-custom-weapons')` (v41 Weapon Templates / Armory). Scene / UI / player-state hops: `get_skill('uefn-scene-building')`, `get_skill('UI')`, `get_skill('uefn-multiplayer-state')`.

Paid consumable recovery across full server termination (forum 2845808; no receipt, idempotency key, or atomic consume-and-persist API; do not invent one): `get_skill('UI')` (hosted `uefn-ui`) and `get_skill('uefn-multiplayer-state')`.

Not `uefn-vcol-items` — that is MASK vertex-color CreativeProp convert.

**43.10:** experimental Loot Pool API is `get_skill('uefn-loot-pools')` (alias `loot-pool`), child of `get_skill('uefn-inventory')` (cannot publish yet).

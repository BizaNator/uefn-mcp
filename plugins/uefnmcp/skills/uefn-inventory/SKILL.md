---
name: uefn-inventory
description: Root/Fort hotbars and OnReceive inventory, including 42.30 client-side Scene Graph OnReceive (ignored and logged). 43.10 experimental Loot Pool is get_skill('uefn-loot-pools') (alias loot-pool), child of this skill. Use before inventing inventory, hotbars, or item-receive Verse. Call get_skill('uefn-inventory') first. Playbook only — no CLIENT tool. Do not confuse with uefn-vcol-items (MASK vertex-color CreativeProp).
---

# UEFN inventory

**When to use:** before inventing root/Fort hotbars, OnReceive, or inventory Verse, including a Scene Graph receive that used to run on the client.

Call hosted MCP tools `list_skills` / `get_skill('uefn-inventory')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT inventory/hotbar tool. Do not invent editor automation.

**42.30:** Scene Graph OnReceive on the client is ignored and logged (no crash). Rework any setup that depended on that client invocation. Same pointer: `get_skill('uefn-scene-building')`.

Siblings: `get_skill('uefn-itemization')` (SG custom items Beta v40.20), `get_skill('uefn-custom-weapons')` (v41 Weapon Templates / Armory). UI / player-state hops: `get_skill('UI')`, `get_skill('uefn-multiplayer-state')`.

Paid consumable recovery across full server termination (forum 2845808; no receipt, idempotency key, or atomic consume-and-persist API; do not invent one): `get_skill('UI')` (hosted `uefn-ui`) and `get_skill('uefn-multiplayer-state')`.

Not `uefn-vcol-items` — that is MASK vertex-color CreativeProp convert.

**43.10:** experimental Loot Pool API (cannot publish yet), including `fort_loot_pool_*` tables, is `get_skill('uefn-loot-pools')` (alias `loot-pool`), child of `get_skill('uefn-inventory')`. Confirm names with `search_digest` / `get_symbol`.

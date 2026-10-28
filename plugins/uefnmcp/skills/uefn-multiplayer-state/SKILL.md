---
name: uefn-multiplayer-state
description: What solo testing cannot tell you about Verse on a creative_device — every var, material parameter and held widget is ONE copy for the whole island. Use before writing Verse that touches player state, before a persistence load (FORT-1171283 (To Do) is the tracked load gap; FORT-1179431 is only named alongside it and is not a separate public repro; session default that never writes on a miss), before a paid consumable that must survive full server termination (no receipt, idempotency key, or atomic consume-and-persist API), and before calling a mechanic done without 2 players.
---

# UEFN multiplayer state

**When to use:** before writing Verse that touches player state, before a persistence load (FORT-1171283 (To Do) is the tracked load gap; FORT-1179431 is only named alongside it and is not a separate public repro; session default that never writes on a miss), before a paid consumable that must survive full server termination, and before calling a mechanic done without 2 players.

Call hosted MCP tools `list_skills` / `get_skill('uefn-multiplayer-state')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Before inventing inventory / hotbars that touch player state → `get_skill('uefn-inventory')`. Custom weapons → `get_skill('uefn-custom-weapons')`.

**Persistence load:** FORT-1171283 (To Do) is the tracked load gap. FORT-1179431 is only named alongside FORT-1171283 and is not a separate public repro. The defensive pattern is a session default that never writes on a miss. Details: `get_skill('uefn-multiplayer-state')`.

**Paid consumable (forum 2845808, TEST MODE):** record a pending operation before consuming the entitlement, then persist the benefit and clear that pending record together after a successful consume. A disconnect while the server stayed up recovered once. Full server termination is an open gap: no receipt, idempotency key, or atomic consume-and-persist API. Do not invent one. Details: `get_skill('uefn-multiplayer-state')` and `get_skill('UI')` (hosted `uefn-ui`). Inventory and itemization only point here.

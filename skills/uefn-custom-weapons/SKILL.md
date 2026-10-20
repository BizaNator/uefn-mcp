---
name: uefn-custom-weapons
description: v41 Weapon Templates, Armory, and 42.30 held items (held_item_template). Use before inventing custom weapons, weapon templates, Armory flows, or carryable non-weapon props. Call get_skill('uefn-custom-weapons') first. Playbook only — no CLIENT spawn tool. Do not confuse with uefn-vcol-items (MASK vertex-color CreativeProp).
---

# UEFN custom weapons

**When to use:** before inventing v41 Weapon Templates, Armory, custom-weapon Verse, or 42.30 carryable non-weapons (`held_item_template`).

Call hosted MCP tools `list_skills` / `get_skill('uefn-custom-weapons')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT spawn/weapon tool. Do not invent editor automation.

**42.30 held items:** `held_item_template` is a carryable non-weapon entity prefab (default torch mesh and icon). Reskin it into lanterns, tools, banners, or other equipped props and place it under `/ExampleProject`.

Siblings: `get_skill('uefn-itemization')` (SG custom items Beta v40.20), `get_skill('uefn-inventory')` (root/Fort hotbars / OnReceive). Scene / UI / player-state hops: `get_skill('uefn-scene-building')`, `get_skill('UI')`, `get_skill('uefn-multiplayer-state')`.

**Known issue (FORT-1173017, Unconfirmed):** template weapon prefabs (assault rifle, pistol, shotgun) ghost or trail during ADS in published islands but look fine in edit sessions. No workaround known; test ADS in a published private version. Details: `get_skill('uefn-custom-weapons')`.

Not `uefn-vcol-items` — that is MASK vertex-color CreativeProp convert.

**Known issue (FORT-1175064, Unconfirmed):** a `fort_projectile_component` subclass's `OnImpactEvent` fires for static meshes, landscape and water but not for Scene Graph entities. Reporter's workaround: alive-after-impact time 0 and impact logic in `OnRemovingFromScene`. Details: `get_skill('uefn-custom-weapons')`.

**Known issue (no ticket yet):** a `fort_item_ability_component` cooldown faked with an element's time resets when the player swaps off the item and back. Per-player Verse tracking is an untested idea. Also (no ticket yet): two Scene Graph custom item prefabs on the base `item_component` merge into one inventory slot. Details: `get_skill('uefn-held-items')`.

**Known issue (FORT-1175985, Needs Triage):** with the unarmed item equipped, the First Person Camera can end up behind the head, more in public versions than edit sessions. Details: `get_skill('uefn-custom-weapons')`.

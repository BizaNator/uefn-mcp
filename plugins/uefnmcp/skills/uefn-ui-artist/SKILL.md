---
name: uefn-ui-artist
description: Use when designing, building, debugging, or handing off controller-first UEFN menus, HUD, prompts, toasts, or overlays (widget contracts, native Widget Blueprints, Verse menu input, focus drawing, on-screen playtest witnesses). Does not cover the three UI systems, Marketplace paths, text chat, touch-layout overrides, paid consumables, or local saved-contract readback. Call hosted get_skill('uefn-ui-artist') via the uefn-mcp client (call_hosted_mcp). Hosted alias ui-artist. Child of UI. Playbook only.
---

# UEFN UI artist

**When to use:** designing, building, debugging, or handing off controller-first, touch-aware game UI — menus, HUD, prompts, toasts, and overlays. Hosted aliases `uefn-ui-artist` and `ui-artist`. Child of `get_skill('UI')` (hosted `uefn-ui`).

**What it does not do:** the three UI systems, canvas positioning, Marketplace paths, text chat, touch-layout overrides, and paid consumables stay `get_skill('UI')`. Saved-contract readback and offline receipt audit stay in `skills/uefn-ui-native-authoring`. No CLIENT tool. Gameplay values, shaders, what to show, and audio stay with their owners.

Creating or editing a Widget Blueprint or the Verse that drives it → `get_skill('uefn-umg-ui')` (Widget Blueprint first; Verse fields carry data).

Call hosted MCP tools `list_skills` / `get_skill('uefn-ui-artist')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** Confirm Verse signatures against the project's digest before writing code, then follow `get_skill('verse-change-workflow')`.

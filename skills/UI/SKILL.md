---
name: uefn-ui
description: UEFN UI reference - the three UI systems (Scene Graph in-world User Widgets, screen-space Verse UI, UMG User Widgets) and when to use which, plus canvas positioning, interactable widgets, material_block, Verse Fields, custom buttons, Scene Graph components/prefabs, and the 42.30 Marketplace module move. Use when building or debugging any UEFN UI, or when Fortnite.com/Marketplace conflicts with a local Marketplace symbol.
---

# UEFN UI

**When to use:** building or debugging any UEFN UI (Scene Graph in-world User Widgets, screen-space Verse UI, or UMG User Widgets), or when a 42.30 Marketplace path or local `Marketplace` symbol fails to compile.

Call hosted MCP tools `list_skills` / `get_skill('UI')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Before inventing inventory / hotbars / OnReceive → `get_skill('uefn-inventory')`. Custom weapons → `get_skill('uefn-custom-weapons')`. SG custom items → `get_skill('uefn-itemization')`.

**42.30 Marketplace:** `Fortnite.com/Marketplace` moved to `/UnrealEngine.com/Marketplace`. Aliases keep existing calls working. `using {/UnrealEngine.com}` plus a local `Marketplace` symbol (module placeholder `/ExampleProject`) conflicts — remove that using, or rename or qualify the local symbol.

**Known issue (42.30, no FORT yet):** UMG View Binding *Make Image Brush from Texture* loses its link to a Verse `texture` field after compile. Set the brush from Verse at runtime instead. Details: `get_skill('UI')` → Known issues.

---
name: uefn-ui
description: UEFN UI reference - the three UI systems (Scene Graph in-world User Widgets, screen-space Verse UI, UMG User Widgets) and when to use which, plus canvas positioning, interactable widgets, material_block, Verse Fields, custom buttons, Scene Graph components/prefabs, the 42.30 Marketplace module move, 42.40 text chat channels (text_channel), and the 42.40 mobile touch-control Apply Canvas Transform setting. Use when building or debugging any UEFN UI, when Fortnite.com/Marketplace conflicts with a local Marketplace symbol, or for a paid consumable that must survive full server termination (with uefn-multiplayer-state; no receipt, idempotency key, or atomic API). FORT-1206377 (Unconfirmed): unticking Show Elimination Feed still shows joined and guard-eliminated messages. No workaround is documented.
---

# UEFN UI

**When to use:** building or debugging any UEFN UI (Scene Graph in-world User Widgets, screen-space Verse UI, or UMG User Widgets), when a 42.30 Marketplace path or local `Marketplace` symbol fails to compile, or for a paid consumable that must survive full server termination (also `get_skill('uefn-multiplayer-state')`).

Call hosted MCP tools `list_skills` / `get_skill('UI')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Before inventing inventory / hotbars / OnReceive → `get_skill('uefn-inventory')`. Custom weapons → `get_skill('uefn-custom-weapons')`. SG custom items → `get_skill('uefn-itemization')`.

**42.30 Marketplace:** `Fortnite.com/Marketplace` moved to `/UnrealEngine.com/Marketplace`. Aliases keep existing calls working. `using {/UnrealEngine.com}` plus a local `Marketplace` symbol (module placeholder `/ExampleProject`) conflicts — remove that using, or rename or qualify the local symbol.

**Known issue (42.30, no FORT yet):** UMG View Binding *Make Image Brush from Texture* loses its link to a Verse `texture` field after compile. Set the brush from Verse at runtime instead. Details: `get_skill('UI')` → Known issues.

**42.40 text chat:** `text_channel` in `/Verse.org/Chat` (AddChatChannel / RemoveChatChannel, Enable / Disable / IsEnabled, GetTextChannels, CanSend, text_message_style, SystemMessageColor), up to 100 participants. Details: `get_skill('UI')`.

**42.40 mobile HUD:** Touch Control Layout Override has Apply Canvas Transform; leave it unchecked for icon-only overrides so players' own layouts stay. Details: `get_skill('UI')`.

**Known issue (FORT-1174190, Needs Triage):** since 42.40 an Override Touch Widget may not apply custom positions or icons at all, whatever Apply Canvas Transform is set to. Report it as a regression; do not keep reworking the widget. Details: `get_skill('UI')`. Unticking Show Elimination Feed still shows joined and guard-eliminated messages (FORT-1206377, Unconfirmed). No workaround is documented. Do not invent one. Details: `get_skill('UI')` and `get_skill('uefn-epic-update-troubleshooting')`.

**Paid consumable (forum 2845808, TEST MODE):** record a pending operation before consuming the entitlement, then persist the benefit and clear that pending record together after a successful consume. A disconnect while the server stayed up recovered once. Full server termination is an open gap: no receipt, idempotency key, or atomic consume-and-persist API. Do not invent one. Details: `get_skill('UI')` (hosted `uefn-ui`) and `get_skill('uefn-multiplayer-state')`.
Controller-first menus, HUD, prompts, toasts, and overlays (hosted aliases `uefn-ui-artist`, `ui-artist`) → `get_skill('uefn-ui-artist')`. Saved-contract readback stays `skills/uefn-ui-native-authoring`.
Creating or editing a Widget Blueprint or the Verse that drives it → `get_skill('uefn-umg-ui')` (Widget Blueprint first; Verse fields carry data).
Sell for V-Bucks / offer lifecycle (hosted aliases `island-purchases`, `offer-validation`, `vbucks`) → `get_skill('uefn-in-island-transactions')`. Alias `in-island-transactions` (FORT-1181959) stays `get_skill('uefn-epic-update-troubleshooting')`.
NPC speech captions (CommitSayEvent shows, StopSayEvent hides) stay in this skill. LLM persona conversations → `get_skill('uefn-npc-personas')`, child of `get_skill('uefn-characters')`.

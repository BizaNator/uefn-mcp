---
name: uefn-verse-pitfalls
description: Verse compiler and API traps that cost real debugging time — failure expressions vs booleans, missing ToString overloads, map lookups that are not options, generated-code newline corruption, why the API catalogue disagrees with the editor, and version-scoped known issues for fort_template_ability.Use and prop-manipulator events, 42.30 ability-template compile breaks, the 42.40 ability migration, the 43.10 modifier-stack position removal, and VerseVM session testing (empty ?int map keys false vs option{0 > 10}, a branch + defer + Sleep(Inf) cancel workaround, and FORT-1179855 Fancy Ragdoll sidekick laser-pointer emote server freeze, Unconfirmed, not a Verse issue). Use when writing or generating Verse, when a compile error's message does not match what the code looks like it is doing, when that emote freezes a server.
---

# Verse pitfalls

**When to use:** writing or generating Verse, when a compile error's message does not match what the code looks like it is doing, or when `fort_template_ability.Use` or a prop-manipulator damage event misbehaves, or a 42.30 or 42.40 ability template fails to compile, or a session runs on the 42.40 VerseVM toggle, or Verse VM breaks on empty `?int` map keys (`false` vs `option{0 > 10}`) or on a `branch` + `defer` + `Sleep(Inf)` cancel workaround beside a `race` inside a cancellable function, or a Fancy Ragdoll sidekick laser-pointer emote freezes a server (FORT-1179855, Unconfirmed, not a Verse issue).

Call hosted MCP tools `list_skills` / `get_skill('uefn-verse-pitfalls')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Known issue (FORT-1143321, Closed, fixed for 42.40):** `fort_template_ability.Use` with `ability_context` Instigator set to a player fails on player targets and works on NPCs.

**Known issue (FORT-1022796, Backlogged):** The ticket covers `DamagedEvent` on `SpawnProp` (also `HarvestingEvent`). Community workarounds from thread 1201347, not the ticket: `DestroyedEvent`, pre-place a hidden prop under `/ExampleProject` and teleport it, or turn off Is Spatially Loaded.

**42.30 ability templates:** no Verse context is required. `fort_template_ability` is no longer parametric (`class(fort_template_ability)`). Targeting is `[]fort_target_affiliation` (`Neutral` replaces Any); its module path is unverified, so call get_verse_symbol before adding a `using`. Animation span (`fort_ability_animation_element_span`) uses `AnimationSequence` and `play_animation_layer`. `fort_ability_status_effect_removal_point` removes the selected status effects from the ability target.

**42.40 abilities (out of Experimental):** abilities use entities instead of agents; `fort_ability_attach_socket` and `fort_target_query_affiliation` are enums; `fort_wedge_ability_target_query.CentralAngle` is now `Angle`, in radians. Ground each name with `get_verse_symbol` on 42.40. Details: `get_skill('uefn-verse-pitfalls')`.

**42.40 VerseVM toggle (three-dot menu next to Launch Session → Use Verse VM):** Verse Reload is off and Live Edit does not send Verse properties while it is On. On Verse VM, empty `?int` map keys (`false` vs `option{0 > 10}`) and a `branch` + `defer` + `Sleep(Inf)` cancel workaround beside a `race` inside a cancellable function are runtime differences. `compile_check` does not catch them. Retest with Use Verse VM on and off. **FORT-1179855 (Unconfirmed):** Fancy Ragdoll sidekick laser-pointer emote server freeze; not a Verse issue. Details: `get_skill('uefn-verse-pitfalls')`.
**Known issues:**
- **FORT-1174293, Closed as Fixed Oct 21, 2026:** a UEFN crash right after a SUCCESS `BuildAll` sent through Epic's MCP is not a Verse error. Update UEFN; on an older build, do not rewrite code that compiled. Details: `get_skill('epic-valkyrie-mcp')`.
- **no ticket yet:** a `collision_box` passed to `FindSweepHits` may sweep as a plane. Details: `get_skill('uefn-scene-building')`.
- **no ticket yet:** setting a device on an `@editable` optional device field (e.g. `?movement_modulator_device = false`) can crash UEFN about 1 in 10 times. Prefer a non-optional field with a default instance (reporter's workaround, untested). Details: `get_skill('uefn-verse-pitfalls')`.
- **no ticket yet, frequent:** after a compile that changes a placed device's class or base class, UEFN can show a "missing Verse classes" dialog. The placed instances are stale, not gone. Never save; reload the `__ExternalActors__` packages with `reload_packages(..., ASSUME_POSITIVE)` and confirm nothing is dirty. Details: `get_skill('uefn-verse-pitfalls')`.
Cook/size GFS → `get_skill('uefn-performance-audit')`. **43.00:** breaking changes, new API, and known issues: `get_skill('uefn-verse-pitfalls')` → 43.00. **43.10:** `AddModifier` no longer takes a position (`FirstPosition`, `LastPosition`, and rational positions are gone; add in run order). Fixed Angle, Fixed Point, and Orbit camera modifiers are replaced by the small-piece modifiers. A user `camera_modifier` moves the whole camera stack to the server. Experimental; cannot publish yet. `get_skill('uefn-verse-pitfalls')` → 43.10 and `get_skill('uefn-scene-building')`. Quests: `get_skill('uefn-progression-quests')`.

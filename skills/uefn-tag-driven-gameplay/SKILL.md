---
name: uefn-tag-driven-gameplay
description: Verse gameplay architecture for a large UEFN world where behaviour comes from gameplay tags (Verse tag classes in Verse Tag Markup) and shared data tables instead of per-object device wiring. Covers interaction verbs and providers on component-driven objects, world events answered by tag (locks, barriers, gates, spawners, hazards, markers, place sensors), gate hints that tell the player what a locked thing needs, one tag-driven loot roller and one item catalog, a data-driven consumable effect table, team/class override order, NPC needs loops that look up tagged places on use, one mission facade, custom-item delivery notes and a save-at-defined-points policy. Also the Verse and level traps found building it - rollback inside `not`, stale placed devices after class changes, Verse devices that refuse data layers, devices that bind props only at game start, saved refs into runtime layers, startup cost of heavy OnBegin and whole-level tag scans, runtime errors that halt all Verse. Use when designing or reviewing systemic gameplay for an open-world or many-object island, when a tagged object does not answer, or when adding loot, effects, missions or save triggers.
---

# Tag-driven gameplay architecture for large UEFN worlds

The idea: **level designers tag things; Verse systems answer tags.** A door is a door because it carries a lock
responder tag, not because a device was wired to it. Code emits an event ("unlock place X", "spawn horde in zone
Y"), and every tagged object that matches answers. One table per concern (loot pools, items, effects, places,
hints) holds the data, and one module per concern owns the mutation.

This page is the architecture and the traps. Everything in `<angle brackets>` or with a `my_`/`example_` prefix is a
placeholder, not an Epic symbol. Ground every Epic API with `get_verse_symbol` / `search_verse_api` first.

## Scope

| Topic | Where it lives |
|---|---|
| `<decides>`, `<transacts>`, error 3512, general compile traps | `get_skill('uefn-verse-pitfalls')`, `get_skill('uefn-verse-transactions')` |
| Device class shape, `@editable` binding, NPC Spawner retry | `get_skill('uefn-level-scripting')` |
| Per-player state, `weak_map` persistence, the missing-row-on-rejoin issue | `get_skill('uefn-multiplayer-state')` |
| Progression API quests (objectives, rewards, Fortnite quest UI) | `get_skill('uefn-progression-quests')` |
| Item prefabs, inventories, OnReceive veto, held items | `get_skill('uefn-itemization')`, `get_skill('uefn-inventory')`, `get_skill('uefn-held-items')` |
| Scene Graph entities, staged `.verse` file cap, custom-component memory | `get_skill('uefn-scene-building')` |
| "missing Verse classes" dialog, `prop_manipulator` start-loaded rule | `get_skill('uefn-verse-pitfalls')` (known issues) |
| Change process (intent gate, compile_check, review) | `get_skill('verse-change-workflow')` |
| **This page** | the tag taxonomy, one-authority-per-concern layout, event/answer contracts, data tables, save policy, and the systemic traps above |

Details: [references/world-events-and-interaction.md](references/world-events-and-interaction.md) (tags, events,
verbs, gate hints, NPC needs), [references/loot-items-effects.md](references/loot-items-effects.md) (loot roller,
catalog, effects, item delivery), [references/save-missions-teams-traps.md](references/save-missions-teams-traps.md)
(save policy, missions, teams, the trap list in full).

## Method

### 1. Design the tag taxonomy first

Verse tags are classes (`my_lock_tag := class(tag){}`) placed on actors through the **Verse Tag Markup** component
in the Details panel. Use four kinds and keep them orthogonal:

| Kind | Says | Example placeholders |
|---|---|---|
| Responder | what the object does when an event arrives | `world_lock_tag`, `world_barrier_tag`, `world_spawn_tag`, `world_hazard_tag`, `world_marker_tag`, `world_signal_tag` |
| Zone | which region (usually one data layer) it belongs to | `zone_<name>_tag` |
| Place | the one named spot the story can address | `place_<name>_tag` (subclass of a `world_place_tag`) |
| Modifier / sensor | how it behaves or what it reports | `world_exit_tag` (never close the last way out), `world_starts_closed_tag`, `world_place_zone_tag` (reports enter/leave), `world_use_tag` (reports use) |

Object-kind tags (`fridge_tag`, `cabinet_tag`, `loot_pool_<name>_tag`) drive interaction, loot and NPC lookups.

Rules that paid off:
- **Give a leaf object only its leaf tag.** In one project a prop carrying both a parent tag and a child tag made a
  child-tag query match the wrong child, because the code returned the first match. Parent tags are for code that
  asks "is this any of the family" **(verify the hierarchy behaviour on your build)**.
- **Instance tag markup replaces the Blueprint's.** If a placed instance adds a tag, repeat every tag the Blueprint
  carried.
- **Never rename a place id or a tag** once levels or saves hold it. Add, deprecate, don't rename.
- Every tag and place id gets a table row; a static checker fails on an orphan (section "Verification").

### 2. One authority per concern

| Concern | One owner | Everyone else |
|---|---|---|
| Interaction menu, focus, verbs | interaction controller + providers | adds a verb or provider, never a per-object menu |
| World reactions | one world-event host device | emits events; never calls a door directly |
| Loot | one roller + one delivery function | calls `RollLoot` / `DeliverLoot`; never `item_granter_device` per item |
| Item identity | one catalog of stable numeric IDs | refers to IDs, never display names |
| Consumable effects | one effect table + generator | points an item key at an effect row |
| Missions | one mission facade (start/advance/complete/fail) | calls the facade; producers write values, never pay directly |
| Persistence | one save module | stages fields; a static check fails on any direct map write elsewhere |

Enforce the rule with small static scripts in CI (grep for forbidden calls with an allowlist of legacy "debt" whose
counts may only go down).

### 3. World events answered by tag

Place **one** host device (no bindings; its settings are limits). Systems emit an event with a kind, and optionally
a place, a zone, a radius or the agent's position. The host selects responders: all objects with the kind's tag,
narrowed by zone tag, place tag and radius, nearest first, up to a limit. It reports back what answered or why
nothing did (`none`, `zone`, `place`, `budget`, `last_exit`, `no_agent`, `no_device`). That reason event is your
debugging tool. Reason codes and the full selection rules are in the reference.

Recommended guards: spawn budgets per zone per minute, hazards and alarms that switch off by themselves, the last
open exit of a zone is never closed, and a boss spawner refuses while its boss lives. Dialogue and AI never call
the emit functions directly; they request through a default-deny trigger list.

### 4. Interaction verbs and providers

An object exposes **actions** (`Id`, `Label`, `Glyph`, `NeedsTarget`, `IsAvailable`, suspending `Execute`). A
**provider** finds candidate targets (cached, stable session IDs, never an array index as identity) and resolves
them. Add a verb only when no existing one fits; **recheck requirements at execute time**, not only when drawing the
menu. Separate "who performs" from "who benefits" in the context. Glyphs come from the active input device, never
typed key letters.

### 5. Gate hints

Every lock/tool/skill gate reads its hint from **one** table so the same lock always reads the same:
`HintForItem(ItemId)`, `HintForSkill(Obj)`, `HintForStoryLock(Obj)`, and a combined `GateHintFor(Agent, Obj)` that
returns what this player still lacks, in order (item lock, unused tool verb, skill, story lock). Write the clue in
the player's words without naming the item ("Too heavy. Something to pry it with?"). Short menu reasons may name the
item; the full line goes on Inspect and on a failed try. A story-only lock must not hint at a key.

### 6. Loot, catalog, effects

- One roller: a table `{type, weight, chance, ids, weights, count min/max}` filled **from the prop's tags** (pool,
  first-search item, quality), or authored IDs for fixed rewards. Roll result = catalog IDs only.
- Two delivery modes for one item definition: **ToPlayer** (rewards, gifts) and **InWorld** (containers, search).
  Placement in the world is not an inventory grant; the native pickup owns the transfer.
- Catalog IDs are allocated once, never renumbered, never reused (keep a retired list). Generated Verse is never
  hand-edited.
- Effects: one table of effect rows (kind, magnitude, duration, stacking Refresh / Stack / Independent, chance,
  delay); items and food point at rows. A missing row falls back to the old behaviour.

### 7. NPC needs from tagged places

Needs (eat, rest, social, work) rise on a shared clock feed. When a need wins, the NPC **looks up** the nearest
loaded object with the matching tag (cached per tag, rebuilt only when the data-layer state changes), walks, dwells,
recovers, returns. No polling, no per-tick world scan. A miss parks the goal for a retry interval; the fix is a
tagged place in that zone, not a larger search radius.

### 8. Missions, teams, items, save

- Missions: one facade, idempotent `Start` (replayable triggers are safe), stable lowercase IDs (they are save
  keys), the destination expressed as a world-event place ID. Durable state = completion and its reward, committed
  together; mid-progress stays in session (one project's owner rule; choose yours). For quest UI use the Progression
  API: `get_skill('uefn-progression-quests')`.
- Teams/classes: override order Island Settings < Team Settings & Inventory < Class Designer. Details and the
  verified API gaps are in the reference.
- Save: write only at defined points through one module with a reason enum; field-scoped commits from the latest
  durable base; schemas append-only. See the reference.

## Key facts (observed in one large project; versions noted)

- `if (not Fn[...])` where `Fn` has effects **always rolls the effect back when it succeeds** (the `not` context
  fails). Two production cases: a registry write that never stuck, and every story save silently undone. Bind first:
  `Ok := if (Fn[...]) then true else false`.
- Placed Verse device actors refused data-layer assignment (both the editor subsystem call and the scene tools
  returned false). Keep such devices light: no project tags, no saved heavy asset refs, assign heavy data at runtime.
- A Verse device's saved `@editable` ref to an actor on a runtime data layer gave a Map Check runtime-layer error and
  could be null in game. Fix: unique tag on the target, find by tag at runtime, clear the saved ref.
- Devices that bind props at game start (Prop Manipulator) never saw props streamed in later by a runtime layer;
  those props had to be always loaded.
- Session-start stalls (editor beacon "Connection TIMED OUT" after 30 s) came from Verse startup cost: ~641 KB of
  data-as-code in one file, later ~1 MB of route data, and ~15 whole-level `FindCreativeObjectsWithTag` scans over
  ~16.7k actors in begin code. A blank-island control on the same machine passed.
- An unrecoverable Verse runtime error stops **all** Verse for the session; native-only interactions keep working.
  One cause: subscribing a method of a temporary object (`Subscribe(X{}.Handler)`).
- A Blueprint child-actor `creative_prop` nested inside another was found by tag, but its `GetTransform()` read
  (0,0,0). Use attached separate actors for anything positional.
- A `fort_ability_attribute_modifier_span` on Gravity crashed the whole server once (42.x/43.00 era) **(verify)**;
  Speed and MaxHealth spans were fine.

## Verification (what counts as proof)

1. **Static checks before compile:** every tag/place has a row, no duplicate IDs, every zone exists, every gate item
   has a hint line, no forbidden grant calls outside the allowlist, no direct save-map writes, no `if (not
   <mutator>[`, no begin-code or per-tick whole-level scans. These catch drift; they prove nothing at runtime.
2. **Native build with 0 errors** in UEFN. Hosted `compile_check` is front end only.
3. **Full Map Check, 0 new errors**, for any change that places or rebinds Verse devices or their targets. The asset
   validator does not see World Partition streaming refs.
4. **Cold editor reopen** readback of placed device `Script` and refs after any class change, before a session.
5. **Runtime witness in a fresh session** (no leave/rejoin unless that is the test): a reason event or log line per
   emitted event, the object visibly answering, a walk-through for anything that opens access (editor sweeps cannot
   see gameplay-only Barrier devices), and two players for anything per-player.
6. **Logs from the right place:** server Verse prints are in the session/server log, not a remote client log.
   Normal-level prints from `OnBegin` may be dropped if your logger enables debug later; use Error level or an
   action-triggered line.

## Pitfalls (symptom -> cause -> fix)

| Symptom | Cause | Fix |
|---|---|---|
| Feature "runs" but its registry/lookup is empty; saved state lost | `if (not Mutator[...])` rolled back the success | bind the result first; grep for the pattern |
| Event emitted, `0 answered none` | object missing zone or place tag, or instance markup dropped the Blueprint tags | add tags; repeat Blueprint tags on the instance |
| Tagged query returns the wrong family member | prop carries parent and child tags; code takes first match | leaf tag only on objects |
| Placed device `Script` = null after a compile | class redefined (new editable/var) or saved after a session launched in that editor | cold reopen first; re-place from the compiled class only if still null; batch class changes before placing |
| Device refuses a data layer | Verse devices are unlayerable here | keep it light, always loaded; heavy refs at runtime |
| Ref null in game, Map Check runtime-layer error | always-loaded device holds a saved ref into a runtime layer | tag + runtime lookup, clear the saved ref |
| Prop Manipulator gets no events | props streamed in after game start | make those props always loaded (hide/show instead) |
| Session will not auto-start, beacon 30 s timeout | heavy OnBegin, data-as-code, whole-level scans | lazy/chunked build with `Sleep(0.0)`, move data out of Verse, resolve once and cache; blank-island control first |
| Some interactions dead, native ones fine | an unrecoverable Verse runtime error halted Verse | check the runtime-error section of the log before bisecting |
| Nested prop at wrong spot / distance 0 | child-actor prop transform reads origin | separate attached actor |
| Editor sweep says clear, player blocked | gameplay-only Barrier device | list Barrier bounds; runtime walk-through |
| New precondition breaks a core action (sleep, sit, eat) | fit test fails on real furniture | always fall back to the previous behaviour; test 2+ instances in game |
| `@editable` button/trigger picker shows only None | target is a legacy Blueprint device, not the current device family | place a current-catalog device, bind, retire the old one |
| Error 3512 on a read helper inside `if` | helper is not `<transacts>` | bind it to a local before the `if` |

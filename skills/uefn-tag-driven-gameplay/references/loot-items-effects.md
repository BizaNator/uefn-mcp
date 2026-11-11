# Loot roller, item catalog, consumable effects, custom-item delivery

Identifiers are **example names from one project's pattern**. Itemization symbols (`item_component`,
`inventory_component`, `AddItem`, `Drop`, ...) are Epic's; confirm with `get_verse_symbol` and read
`get_skill('uefn-itemization')` / `get_skill('uefn-inventory')` first.

## One loot roller

| Call (example) | Use |
|---|---|
| `RollLoot(loot_table{LootType, Weight, Chance, Ids, Weights, CountMin, CountMax}, ?ChanceBonus)` -> `loot_roll{Hit, Quality, Ids}` | chance check, quality from weight, pick `CountMin..CountMax` IDs |
| `DeliverLoot(Roll, Mode, ?Recipient, Where)` | Mode = ToPlayer or InWorld |
| `RewardLoot(Recipient, LootTableOf(<id>))` | fixed reward / gift |
| container component `SpawnLootFor(request)` / `SpawnLoot()` | open/search with or without a beneficiary |

- The table is filled **from the prop's tags**: `loot_pool_<name>_tag` picks a pool, `loot_first_<name>_tag` a
  guaranteed first-search item, plus quality/chance modifiers (luck x roll). Never hard-code "this shelf gives that
  item" in the interaction code; a special-case grant inside a search/inspect provider fights the shared toasts.
- Pools live in a data file (JSON) and a generator writes the Verse table; `--check` fails when the Verse is stale.
- Optional currency in a pool: `{min, max, chance, skew}`; skew > 1 weights toward `min`.
- Forbidden outside the central path (enforce with a scan + allowlist): `item_granter_device.GrantItem*`,
  `item_spawner_device.SpawnItem`, direct construction of item prefab classes. A legacy call site has a count in the
  allowlist that may only go down; lower it in the same change that migrates it. Comments don't count.
- A regrowing loot field (spawner keeps N items within a radius while its zone is loaded, regrows a spot after
  pickup) needs: pickup heard through the item's inventory-change event, a rejected native drop retried later, an
  unconfirmed one never retried, and items removed when the zone unloads. Place it on open flat ground; items land
  at device height.
- Policies to decide explicitly before production: re-roll on every open after a cooldown, or once ever; despawn of
  dropped items; whether removing a container reclaims its drops.

## Placement is not a grant

- **ToPlayer:** grant into that player's inventory and keep the exact-entity native result. Only confirmed ownership
  counts as Applied.
- **InWorld:** construct a fresh, unowned item entity with a mesh and a pickup interactable, then `Drop`. Never drop
  an already-carried item to fake a spawn. Success means "placed", not "rendered" or "picked up"; the native pickup
  owns the later transfer and the inventory events refresh your bag UI.
- An Unconfirmed native result: keep the receipt, block further attempts on that source, no hidden fallback grant,
  no automatic retry or refund.

## Item catalog

| Rule | Why |
|---|---|
| One numeric `ResourceId` per item, allocated once, never renumbered or reused; keep `retired_ids` | IDs are save and loot identity |
| Display name/icon is never identity | names change; stacks and saves must not |
| Generated Verse (catalog, stock map) is never hand-edited; regenerate and `check` before submit | drift |
| Map legacy items to stock Fortnite classes with an explicit match grade (`exact` / `close` / `none` / `abstract` / `<project>_prefab`); only `exact` is enabled by default | a "close" stock item changes gameplay |
| The generator refuses a stock class or prefab class not in the **current** digest | a renamed prefab breaks the whole build |
| A lookup by name that can return an empty row (ID 0) must be guarded `ID > 0` | silent wrong item |
| Gate factory enable per item on "a saved prefab exists and carries `item_component`"; list holdbacks | missing prefab = runtime failure |

Digest format changed between 42.x and 43.00 in one project's observation (`class<final><concrete>(entity)` vs
`class<concrete>(<parent>)`) **(verify)**. A regex that matches 0 prefabs on a new build silently treats every item
as having a prefab; if a regenerate suddenly reports many new lines, suspect the digest parser first.

New `.verse` files must be registered by UEFN (compile once, or touch them) before code that references them
compiles; a first compile of new + referencing files together failed with "Unknown identifier" **(verify)**. Stage
generated Verse outside the live tree, compile, then copy in. Mind the staged `.verse` file cap
(`get_skill('uefn-scene-building')`).

## Custom item lifecycle notes (beyond the hosted itemization skills)

- Diagnose separately: the saved prefab, a freshly constructed runtime entity, inventory ownership, and rendering.
  An empty saved prefab says nothing about what a runtime factory builds.
- Equip and inventory membership are separate: Unequip clears equipped state but may leave the slot occupied.
  Read `IsEquipped`, parent inventory and the same entity identity after each transition.
- `RemoveItem` removes the whole entity; its removed amount is the stack count. Consuming one of a stack needs your
  own policy. "Consume one" does not run any heal or ability: the effect is a separate authored outcome.
- Render bounds are not collision bounds. A small mesh can carry a huge collision shape. `mesh_component` exposes
  `Collidable`, `Queryable`, `Visible` separately; disabling `Queryable` also stops entered/exited events. A dropped
  item with oversized collision impaired camera and movement in one project.
- Native entity references are session-local; never persist them. Persist catalog IDs and quantities with an
  explicit restoration policy, and never keep both a saved count and a native count as authorities.
- Stackables: `stackable_component` is abstract; use a concrete implementation and make split/merge preserve
  identity and metadata both ways **(verify against the digest)**.

## Consumable effects table

Data file -> generator -> Verse config. One effect row is defined once and reused.

| Field | Meaning |
|---|---|
| `kind` | Heal, Shield, Poison, Speed, Jump, MaxHealth, Stamina, plus game-specific traits (hunger, water, rest, sickness) |
| `magnitude`, `duration` | units documented in the file header |
| `stacking` | Refresh (default), Stack (up to MaxStacks), Independent |
| `begin` | delay (e.g. a crash that starts when a rush ends) |
| `chance` | rolled once per use |
| `label` | player-facing timed-status text; required if shown |

Item rows: object-kind keys (`food_<id>`), verb keys (`water_tap`), or catalog item IDs, each listing effect IDs
with optional per-item magnitude overrides. Routed item kinds (`speed_boost`, ...) map to a `from_item` effect that
takes the item's own magnitude. A missing row means "old behaviour" so removing a row is always safe.

Ability mapping one project used (all `/Fortnite.com/Abilities`, non-experimental in 42.40 per that project's
notes **(verify)**): heal/shield = `fort_ability_heal_point` ticks; poison = `fort_ability_damage_point`; speed /
max health = `fort_ability_attribute_modifier_span`; stamina = `fort_ability_status_effect_slap_point`.

- Witness the first ability heal of a session (health before/after the first tick). If it did not move, fall back
  to `fort_character.Heal` for the session and log it; which entity a heal point applies to was not documented.
- Clamp multiplicative stacks (speed from items x speed from skills).
- Avoid a Gravity attribute span: it crashed a server once; jump effects were remapped to a small speed span.
- Verse string literals cannot contain `{` or `}` unescaped (interpolation); the generator should refuse them.
- A shared nutrition source (one table for food values) avoids two places defining "an apple heals 10".

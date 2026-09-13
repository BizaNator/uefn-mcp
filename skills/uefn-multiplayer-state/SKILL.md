---
name: uefn-multiplayer-state
description: What solo testing cannot tell you about Verse on a creative_device — every var, material parameter and held widget is ONE copy for the whole island. Four real multiplayer bugs, the smell that predicts them, per-player patterns that work (widget primitives, per-player UMG construction), device APIs with no agent parameter, and the persistence rules. Use before writing any Verse that touches player state, and before calling a mechanic "done" without a second player.
---

# Multiplayer state in Verse: what solo testing cannot tell you

Written 2026-08-13 from a shipping island (RinProject_16_VI, `++Fortnite+Release-41.30`);
re-checked 2026-09-13 on `42.10` / UE 6.0 — every finding still holds, two additions marked.

Four separate bugs in one day, all the same root cause, none of them findable without a
second player. Every one looked perfect in solo testing. If you write UEFN Verse that
touches player state, read this before you write it, not after.

---

## The one sentence

**A `creative_device` is a single object. Every `var` on it, every material instance it
constructs, and every widget object it holds is ONE copy shared by the entire island.**

With one player, "shared" and "per-player" are indistinguishable. That is why this class of
bug survives all the way to a multiplayer test.

---

## The four failures, and what each one teaches

### 1. Both players' currency bars moved together

```verse
# WRONG - looks per-player, is not
var Bars : [player]UI_Rin.MI_Rin_ProgressBar_Segments2 = map{}
...
set Bar.Progress = Fill      # mutates the shared material ASSET
```

The map IS per-player. The problem is one level lower: constructing a material instance
class in Verse gives you a **handle to the one shared material asset**, not a private copy.
Writing a parameter mutates the asset, so every player sees it.

**Material parameters are global state. Full stop.** Fine for genuinely shared values -
a boss's health, a shared trial's progress, a global alert flash. Never for anything
per-player.

Epic's own `materialblock_gameplay_device.verse` never exposes this, because it only ever
drives ONE shared meter (an enemy's health). Do not read that sample as a per-player
pattern.

**Design consequence (added 2026-09):** a world prop can only ever show state that is true
for everyone. It can show "the fire is lit"; it cannot show "you can afford this". Anything
per-player has to live in that player's own widget tree.

**Fix:** use a widget primitive, which IS a real per-instance object.

```verse
# RIGHT - color_block is per-widget, and each player has their own widget tree
var Fills : [player]color_block = map{}
...
Fill.SetDesiredSize(vector2{X := BarWidth * Fraction, Y := BarHeight})
```

### 2. One player finished an objective, everyone's checklist ticked

```verse
var ParkourDone : logic = false      # WRONG - one flag for the whole island
```

Trivially fixed once seen:

```verse
var ParkourDone : [player]logic = map{}

IsDone(Flags : [player]logic, P : player)<transacts> : logic =
    if (V := Flags[P]) then V else false
```

Note the helper: a player with no entry has simply not done it, which is not an error.

The same bug had a nastier sibling - the "all objectives complete" bonus fired **once for
the island and paid every player**, so one person finishing would have paid everybody.

### 3. Player 1 walked into the zone, Player 2 got the HUD

```verse
ShowUI(InAgent : agent) : void =
    for (Player : GetPlayspace().GetPlayers()):        # ignores InAgent entirely
        if (PlayerUI := GetPlayerUI[Player]):
            PlayerUI.AddWidget(HotbarWidget)           # ONE widget object
```

This is Epic template code. A single UMG User Widget instance can only be displayed on one
player's screen, so the **last `AddWidget` wins** - the bar lands on whoever is last in the
player list, not on the person in the volume.

> **THE SMELL: a `for (P : GetPlayspace().GetPlayers())` inside a handler that already
> received an agent.** If the handler takes an agent, act on THAT agent. Only loop all
> players when the effect is genuinely island-wide - and say so in a comment, so the next
> reader knows it was a decision rather than an oversight.

```verse
if (Player := player[InAgent], PlayerUI := GetPlayerUI[Player]):
    PlayerUI.AddWidget(HotbarWidget)
```

**A UMG User Widget held as a device field is ONE object.** Verse-built widgets
(`text_block{}`, `color_block{}`, `canvas{}`) are real instances - construct one per player.

**Added 2026-09 - UMG widgets CAN be per-player, if you construct them per player.** A
project widget blueprint reflects into the digest as a class (`UI_Rin.UW_Timer_Rin`, with
its Verse-exposed variables as `var`s). Constructing it fresh inside the per-player path -
`Clock := UI_Rin.UW_Timer_Rin{}` - and keeping it in a `[player]` map gives each player
their own object, exactly like a `text_block{}`. The trap in the template code is holding
ONE instance as a device field and adding it everywhere, not UMG itself. Proven on a
per-player currency card and a per-player countdown.

### 4. The wrong player received the granted item

```verse
ItemGranter.GrantItemIndex(SelectedSlotIndex)   # NO agent parameter
```

The signature is `GrantItemIndex(ItemIndex:int):void`. It acts on the **granter**, not on a
player. Per-player granting is two calls:

```verse
ItemGranter.SetNextItem(Index)
ItemGranter.GrantItem(Agent)
```

> **CHECK EVERY DEVICE API FOR AN `Agent` PARAMETER. Its absence means device-global.**
> Use `get_symbol` / `list_members` (or read the digest) rather than assuming - the names
> are not a reliable guide. `GrantItem(Agent)` and `GrantItemIndex(Index)` sit next to each
> other and differ on exactly this.

---

## Checklist before calling anything "done"

- [ ] Does every handler that receives an `agent` act on **that** agent?
- [ ] Is every `for (P : GetPlayspace().GetPlayers())` deliberately island-wide?
- [ ] Is per-player state `[player]X`, not a bare `var`?
- [ ] Does any per-player visual depend on a **material parameter**? It cannot.
- [ ] Is any single widget object shown to more than one player?
- [ ] Does every device call that should target a player actually take an `agent`?
- [ ] **Has it been run with two players?** Nothing above is findable solo.

---

## Persistence, while you are here

`[player]X` is in-session and resets each match. `weak_map(player, t)` at **module scope**
is what survives - the engine loads every such map when the player joins and persists your
writes. Rules that change the design, all easy to discover too late:

- Only `weak_map(session, t)` and `weak_map(player, t)` are allowed at module scope. A plain
  `[player]int` there does not compile.
- The value type must be a **named** type - a persistable `class<final><persistable>` (or a
  primitive). No `var` fields in it; no `agent`, `player` or device references; every field
  itself persistable. Keep a `Version:int` and update via a copy-constructor.
- Reads and writes are **failable** (`[]`): a first-time player has no entry.
- The island setting **Use Persistent Storage** must be on, or nothing saves.
- **Once published, that class is a contract with every save already out there.** You may
  ADD fields with defaults. Never rename, retype or remove one.

So spend it on one class holding everything:

```verse
ember_save_data<public> := class<final><persistable>:
    Version<public> : int = 1
    Embers<public> : int = 0
    LifetimeEarned<public> : int = 0
    Purchases<public> : []string = array{}

var PlayerSave<public> : weak_map(player, ember_save_data) = map{}
```

> The 2026-08 draft of this note stated an island gets **exactly two** persistent
> variables. That number could not be re-verified against current documentation on
> 2026-09-13 (the rules above are confirmed; the count is not). Treat the count as
> unverified and design as if it were small anyway - one record class per island is the
> pattern that never needs revisiting.

---

## Effect-system errors you will hit doing this

These cost real time and the messages do not point at the fix. (The fuller list, with
more error numbers, is in `uefn-verse-pitfalls`.)

| Error | Cause | Fix |
|---|---|---|
| 3512 `no_rollback` not allowed | Calling a mutating function inside an `if` condition | Resolve it to a local first, then branch: `Paid := Bank.TrySpend(...)` then `if (Paid?)` |
| 3512 on a `<transacts>` function | `set` on a local inside it, or calling a `<localizes>` message function | Rewrite without `set`; drop `<transacts>` if no failure context needs it |
| 3511 parentheses vs brackets | Calling a `<decides>` function with `(...)` | `AlreadyOwns[P, Id]` |
| 3535 return out of failure context | `return` inside a `for` used as a filter | Build the filtered array, test `.Length > 0` |
| 3509 on `DefaultOpacity` | It is `type{_X:float where 0.0 <= _X, _X <= 1.0}`, not `float` | Declare the constant with that type |

Rule of thumb: **a function that changes the world cannot be asked a question.** Split
"do it" from "did it work".

---

## See also

- `uefn-verse-pitfalls` - the compiler traps, with error numbers.
- `UI` - UMG + Verse UI, pad navigation, porting widgets.
- Material instance parameters ARE Verse-drivable, but parameter names containing spaces
  are silently dropped from the digest. Rename to a valid identifier to expose them.

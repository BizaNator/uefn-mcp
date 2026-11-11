# Save policy, missions, teams, and the trap list

Example identifiers are placeholders. Persistence mechanics (`weak_map`, `<persistable>`, the missing-row issue) are
on `get_skill('uefn-multiplayer-state')`; quest objects on `get_skill('uefn-progression-quests')`.

## Save policy pattern

Decide **when** data becomes durable and **what** is durable, then route every write through one module.

### Save points (choose yours; one project's list)
Save terminal; chapter end; spending money; gaining a story item; stat upgrade (level up); infection or death; and,
under a later owner ruling, carried items, money and vitals in real time, with each finished story step committed
immediately.

### What is durable vs session (one project's rules, as examples)
| Durable | Session only |
|---|---|
| mission completion + its reward, committed together | mission accept, steps, abandon |
| carried items and money (lost on death, per that design) | transient HUD and buffs |
| protected storage (locker, bank) | world event state, except a separate world snapshot |
| rank, level, faction pledge | anything not committed before leave |

### Module shape (example)
| Call | Role |
|---|---|
| `ReadPlayerSave[P]` | working-copy read, falling back to persisted; `?PersistentOnly := true` for admission/replay checks |
| `StagePlayerSave[P, Updated]` | capacity check, keep in the working copy (or save at once when the manual policy is off) |
| `CommitPlayerSave(P, save_reason.X)` | one save at a trigger; registered commit hooks flush first |
| `RequestPlayerSave(P, save_reason.X)` | debounced (one project: 5 s); **never** for death loss or spending, which commit at once |
| `RegisterSaveCommitHook(Hook)` | systems with their own queue flush on commit |

Rules:
- One writer: a static scan fails on `set <SaveMap>[...]` outside the save module.
- Field-scoped commits: build the new record from the **latest durable base** with only the event's fields changed,
  then mirror the same delta into the working copy. A full-snapshot commit can write stale unrelated fields.
- Release the working copy on leave: uncommitted changes are gone on purpose (quitting cannot undo a spend).
- Schemas are append-only: never remove, rename or retype a persistable field; add defaulted fields.
- A first-join record is written only on genuine new-player admission, never on an ambiguous missing load.
- Death loss commits **before** the dropped loot is exposed to others, so it cannot roll back or duplicate.
- Keep one spendable authority per currency; never sum legacy mirrors.

### Testing persistence
1. Ordinary play, leave and rejoin must emit **no** commits; each permitted trigger emits exactly one receipt with
   its reason and scope.
2. Sequence: play -> save point -> buy -> story item -> level up -> die -> leave and rejoin; each field shows its last
   permitted commit, unrelated fields intact.
3. Before publishing, one project's owner ruled that persistence must survive stop-game/start-game and leave/rejoin
   while the editor session stays up, and that stopping the session itself loses it **(verify on your build)**.
   A loss inside one live session is a code bug.
4. When "saved state is lost", grep the commit call site for `if (not <Commit>[` first.

## Missions facade

| Call (example) | Shows | Durable |
|---|---|---|
| `StartMission(Agent, Id, Title, Step, ?Place, ?Line)` | "New mission" toast + cue | nothing (or a running flag, if your policy allows) |
| `AdvanceMission(Agent, Id, Step, ?Place)` | "Mission updated" toast | nothing |
| `CompleteMission(Agent, Id, ?Xp, ?Currency, ?Line)` | completion card after the reward is accepted | completion + XP + currency in one commit |
| `FailMission(Agent, Id, ?Line)` | failure card | the row is removed; nothing paid |
| `IsMissionRunning` / `IsMissionFinished` | reads | none |

- IDs: lowercase, digits, `_`, stable forever (save keys); prefix by family.
- Idempotent: a second `Start` is a no-op, so a replayable trigger can call it on every press.
- Place = a world-event place id or `<kind>@<X>,<Y>`; the same values feed map stamps. If a stamp existed before the
  mission, the mission does not own or clear it.
- Producers write facts ("tower_cleared=<id>", "fetch_done=<id>") through the story/value API; the job host reads
  them. Producers never pay directly. Offers queue one toast at a time with a gap (4 s there).
- Only a beneficial outcome counts toward a "deal" job; hostile outcomes (calling a horde) never pay.
- Caller advances its objective only after `CompleteMission` returns true; an Unconfirmed reward keeps completion
  pending, with no automatic retry or refund.
- Name reads so they do not collide with existing enum/field names (`IsMissionRunning`, not `MissionActive`).
- A read helper that is not `<transacts>` gives error 3512 inside an `if`: bind it first
  (`Known := FindMission(P, Id)` then `if (M := Known?)`).
- Quest UI: one project's owner chose native Fortnite quest UI through the Progression API over a custom HUD; see
  `get_skill('uefn-progression-quests')` for the API and its persistence limits (quests are not persistable).

## Teams and classes

Override order (later wins for its members):
1. **Island Settings**: Teams = Free for All / Cooperative / Custom / Team Index; team size; friendly fire; UI team
   colours (Relationship or Team Color); default class.
2. **Team Settings & Inventory** device (one per team): name, colour, health/shields, inventory, respawns.
3. **Class Designer** device (one per class): loadout and attributes. It has no UI; pair it with a class selector or
   `class_and_team_selector_device`.

API facts one project verified on the 42.30 digest **(verify on yours)**:
- `GetPlayspace().GetTeamCollection()` -> `fort_team_collection`: `GetTeams()`, `AddToTeam[Agent, Team]`,
  `IsOnTeam[...]`, `GetAgents[Team]`, `GetTeam[Agent]`, `GetTeamAttitude[...]` (Friendly / Neutral / Hostile).
  No attitude setter, no create-team call, no team-changed event, no `Player.GetTeam()`.
- `GetTeams()` is 0-based: the editor's Team 1 is `GetTeams()[0]`.
- On Free for All every player has their own team; faction-style joining needs Team Index.
- A team change through a selector device forces a respawn (check its clear-items/health options); direct
  `AddToTeam` did not.
- No Verse team-colour API: set colours on each Team Settings device and UI Team Colors = Team Color.
- Different teams are always Hostile natively; "neutral" NPC factions must be your own policy layer.
- Because there is no team-changed event, emit your own from the one place that moves players, and have other
  systems await it. Join order is not guaranteed: a saved-faction restore can race a default-team assignment, so
  restore after the default assignment and re-join when needed.

## Trap list (detail)

1. **`not` rolls back.** `if (not Register[Self]) { return }` undoes the successful registration. Any mutator in
   `not`, `or`, or a failing condition is undone. Bind first. Diagnostics written in the positive form will not
   show it; a source read beat three diagnostic builds in one project.
2. **Stale placed devices after a class change.** Adding an editable or a session `var` to a placed device class can
   leave instances with `Script` = null. Actors saved after a session was launched in that editor reopened null
   even after a fresh BuildAll; actors saved in a cold, never-launched editor persisted. A hot compile touching the
   device's module nulled the live instance every time while the saved package was fine. So: cold reopen before
   judging; re-place only if still null; re-place and save in a cold editor, cold-reload to prove, then launch.
   Batch class changes before placing heavily bound devices. See also the hosted "missing Verse classes" note.
3. **Verse devices are unlayerable.** Keep them free of project tags, saved heavy refs and saved NPC definitions;
   assign heavy data at runtime.
4. **Saved refs into runtime layers.** Map Check flags them; the asset validator does not. Tag the target and look
   it up at runtime, or make the target not spatially loaded. Require Map Check 0 new errors for wiring changes.
5. **Begin-play binders.** Prop Manipulator binds props at game start; props on a runtime layer are invisible to it.
   Keep them always loaded and hide/show instead.
6. **Startup cost.** Large data-as-code literals and heavy `OnBegin` / `OnBeginSimulation` run before the first
   `Sleep` and can starve the 30 s editor beacon. Build lazily in chunks with `Sleep(0.0)`, move bulk data to
   assets, resolve tag lookups once per zone activation and cache. Use a blank-island control and fresh launches
   both ways before convicting a change; a pass that joined an idle old server is not an A/B.
7. **Whole-level tag scans.** `FindCreativeObjectsWithTag` over the whole level in begin code or per tick adds up;
   one project had ~15 such begin-code scans. Ban per-tick scans in review.
8. **Runtime errors halt all Verse.** Subscribing a method of a temporary (`Subscribe(X{}.OnRemoved)`) failed on
   player leave and stopped Verse for the session. Subscribe stable handlers; check the runtime-error log section
   before bisecting; test in a fresh session without leave/rejoin.
9. **Dropped startup logs.** If your logger gates Normal-level prints on a debug flag set by another device, every
   `OnBegin` Normal print is lost. Missing start-up lines are not evidence of "not running".
10. **Client logs lack server prints.** Read the session/server log (a locally launched session's editor log), or
    give the player a visible cue.
11. **Nested child-actor props** are tag-discoverable but report transform (0,0,0).
12. **New preconditions on core actions** must fall back to the previous behaviour.
13. **Gameplay-only blockers** (Barrier devices) are invisible to editor sweeps; prove access changes in game.
14. **Legacy device picker.** `@editable` `button_device` / `trigger_device` fields accepted only the current device
    family; legacy Blueprint devices stayed None even with the eyedropper. Before a manual bind, unlock the Details
    padlock and confirm the selected object, then read back.
15. **Spatially-loaded flag on small devices** (chairs) read false after a cold load although hot reload showed
    true; harmless, but record the cold value.

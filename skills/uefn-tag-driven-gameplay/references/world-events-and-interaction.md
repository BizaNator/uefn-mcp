# World events, interaction verbs, gate hints, NPC needs

All identifiers below are **example names from one project's pattern**, not Epic symbols. The Epic device classes
named (`lock_device`, `barrier_device`, `npc_spawner_device`, ...) are real Creative devices; confirm each member you
call with `get_verse_symbol`.

## World event host

### Once per island
1. Place ONE host device (`world_event_host_device`, example). It needs no bindings: at begin it finds responders by
   tag. Its editables are limits.
2. Optionally place a story/director device that emits events.
3. For tests, a test device with buttons and an `AutoRunOnBegin` option.

### Responder tags (example table)

| Object | Responder tag | Answers kinds | Typical Epic devices |
|---|---|---|---|
| door | `world_lock_tag` | Lock, Unlock | `lock_device`, `barrier_device`, creative prop |
| barricade | `world_barrier_tag` | BarrierOn, BarrierOff | `barrier_device`, prop |
| gate for single players | `world_gate_tag` | Admit, Bar | `barrier_device` |
| enemy spawn point | `world_horde_spawn_tag` | SpawnHorde, Despawn | `npc_spawner_device`, `creature_spawner_device` |
| boss spawn point | `world_boss_spawn_tag` | SpawnBoss, Despawn | `npc_spawner_device` |
| fire / gas | `world_fire_tag`, `world_gas_tag` | HazardOn, HazardOff | `fire_volume_device`, `damage_volume_device`, `vfx_spawner_device`, `audio_player_device`, light |
| alarm | `world_alarm_tag` | AlarmOn, AlarmOff | `audio_player_device`, `vfx_spawner_device`, light |
| anything wired the old way | `world_signal_tag` | Signal | `trigger_device` |
| where to go | `world_marker_tag` | MarkPlace, UnmarkPlace | `map_indicator_device`, beacon, light |

Sensors: `world_place_zone_tag` on `mutator_zone_device` / `volume_device` / `trigger_device` reports enter/leave;
`world_use_tag` on `button_device` / `conditional_button_device` / `trigger_device` reports use;
`world_item_use_tag` marks where a key item can be used.

### Adding a place
1. Declare `place_<name>_tag<public> := class(world_place_tag){}` in the tag module.
2. Add a row `{Id := "<name>", PlaceTag := place_<name>_tag{}, Zone := "<zone or empty>"}` to the places table.
3. Run the static check, then compile. Never rename the id or the tag later.

### Emitting (example API shape)
```verse
EmitWorldEventAtAgent(world_event_kind.SpawnHorde, Agent, "my_system")   # zone from the agent's position
EmitWorldEventAtPlace(world_event_kind.Unlock, "<place_id>", "my_system")
EmitWorldEventInZone(world_event_kind.AlarmOn, "<zone>", "my_system")
EmitWorldEvent(world_event_signal{Kind := world_event_kind.HazardOn, Place := "<place_id>", Seconds := 60.0, Source := "my_system"})
```
The host signals an "applied" event with the answer count or one reason.

### Who answers (selection order)
1. Every object with the kind's responder tag.
2. If the event names a zone: only objects with that zone tag. If no object of the kind carries any zone tag and the
   event is "where this agent stands", untagged objects within a fallback radius answer (one project: 6000 cm). An
   object tagged for another zone never answers.
3. If the event names a place: only objects with the place tag.
4. If the event names a radius: only those inside it.
5. Nearest first, up to the limit.

### Reason codes (example)
| Reason | Meaning |
|---|---|
| `none` | nothing tagged answers this kind/zone/place |
| `zone` | zone name unknown |
| `place` | place id has no row |
| `budget` | zone spawn budget for this minute used up |
| `last_exit` | object is the last open way out of its zone |
| `no_agent` | the device needs an instigator and there is none |
| `no_device` | the tagged object is not a device this kind can drive |
| `boss_out` | this spawner's boss is still alive |

### Host limits one project used (tune per island)
Max responders per event 6 (spawns, hazards); quiet responders 48 (locks, barriers, alarms, markers); spawns per
spawner 2 x intensity; 24 spawns per zone per minute; hazards 20 s default, 120 s max; alarms 15 s; boss respawn
120 s; sensor rebind every 30 s for sensors on data layers that load later.

### Limits of the pattern
- A responder's identity is its position; moving devices are not responders.
- `lock_device` needs an agent to lock/unlock **(verify)**; without an instigator that project used the first player.
- Zones as data layers: register them most-specific first; "which zone holds this agent" should only read, never
  activate a layer.
- The level must not accumulate helper/test actors: grep the session log for `LogValkyrieValidation` after a run.

## Interaction verbs and providers

Contract for a verb (example interface `interaction_action`):

| Member | Rule |
|---|---|
| `Id` | stable, unique; a checker fails on duplicates |
| `Label`, `Glyph` | label short; glyph from the active input device, never typed key letters |
| `NeedsTarget` | whether a second object is required (use X with Y) |
| `IsAvailable` | cheap read with a short unavailable reason |
| `Execute` (suspends) | **re-check requirements here**; the menu state may be stale |

Verbs whose own UI owns the session until closed (talk, inspect, trade) must be listed as inline actions so the
controller cancels and cleans up correctly.

Provider (example interface `interactable_provider`): distinct `ProviderId`, cached candidate search, `Resolve`
by stable session target ID, register/unregister with the one controller.

Rules that held up:
- Reuse the shared world/inspect/lock components before adding a provider; no per-object menu, no second inventory
  backend.
- Pick one item authority per interaction (saved inventory **or** native carried items); never sum or fall back
  across them.
- Treat native results as Applied / Rejected / Unconfirmed. Never auto-retry an uncertain mutation, and never
  announce an unconfirmed grant as success.
- Life-state checks (dead, downed, infected) in one gate shared by all verbs.
- The interaction hot path (focus, selector, presenter, verb classes) is performance-critical: one project lost two
  days to a hitch introduced there. Profile before and after any edit there.
- A placed device's value is not proven by the source default; read the placed instance back.
- One object at a time: author, configure, test the real object, then the next.

## Gate hints

API shape (example):

| Call | Returns |
|---|---|
| `GateHintForItem(ItemId)` | hint line for a tool item, "" if none |
| `GateHintForSkill(Obj)` | hint for the object's skill-gate tag |
| `GateHintForStoryLock(Obj)` | hint for a lock a story moment opens, keyed by place tag |
| `PropGateHint(Agent, Obj, Id)` | what this player still lacks, in order: item lock, unused tool verb, skill gate, story lock |

Wire it: Inspect findings end with the hint (read once on the press, not per frame); a tool verb used without the
tool toasts the hint; menu rows keep a short reason. Scene Graph interactables set their description/findings from
`GateHintForItem(RequiredItem)`. Procedural objectives reuse the same call; never a second wording.

Adding a tool: item in the catalog -> verb or lock row references it -> one hint line -> the checker that fails when
a gate item has no hint line.

## NPC needs from tagged places

- Needs tick from a shared clock event (one project: a 2 s publish on a 1200 s game day, rate scale 4: lonely in
  ~30 s, tired ~45 s, hungry ~2 min). Tune in one profile object.
- Resolve the destination **on use**: nearest loaded object with the need's tag (e.g. `chair_tag`, `home_tag`)
  within a search range (60 m there), approach point in front of the prop, use radius (3 m there).
- Tag cache per tag, rebuilt only when a data-layer change makes it stale; log one line per build. More than a
  handful per minute means a layer is flapping.
- Outcome lines worth logging per NPC: decide -> arrive -> activity -> recovered, plus `no_destination` (park the
  goal for a retry interval), `arrive_refused` (too far from the spot, or interrupted), `commit_denied` (NPC busy,
  held, talking), repeated-failure exclusion of a destination.
- Session switches for needs and for hostile conversions, off by default, with per-zone overrides; turning needs off
  should make NPCs idle on the next clock update, not tear them down.
- Measure server cost in A/B windows inside one session (off / on / on with combat), same session only.

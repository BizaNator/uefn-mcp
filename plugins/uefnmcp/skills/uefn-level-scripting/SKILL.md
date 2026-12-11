---
name: uefn-level-scripting
description: Edit a UEFN level from Python through the uefn-mcp relay — place devices, move actor clusters, wire Verse @editable references, and verify the changes actually reached disk. Use whenever changing actors programmatically instead of by hand in the editor, and especially before trusting that a save succeeded. 43.10 Day Sequence is get_skill('uefn-day-sequence') (alias day-sequence), child of this skill. NPC Spawner SpawnedEvent can miss an NPC eliminated before spawning finishes (FORT-1198910, Unconfirmed); the client verse lint warns when a kill or room-clear count hangs off that event.
---

# Scripting level edits in UEFN

**When to use:** changing actors programmatically instead of by hand, and especially before trusting that a save succeeded.

Call hosted MCP tools `list_skills` / `get_skill('uefn-level-scripting')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Object-typed `@editable` writes stay on this client: `bind_verse_editable_reference` / `inspect_verse_editable_reference`; arrays of native refs (`[]creative_prop`, `[]trigger_device`) use `bind_verse_editable_reference_array` (SetDeviceProperty with actor paths and ObjectTools.set_properties leave them empty).

**Known issue (FORT-1176314, Unconfirmed):** Guard Spawner guards with chrome weapons or the Unstable Bow lose the weapon on switch or upgrade. Details: `get_skill('uefn-level-scripting')`.

**Known issues (42.40):** rubberbanding when a Movement Modulator activates after Player Movement Settings (FORT-1177511, Needs Triage; reporter's untested workaround: activate the modulator first), and a `health_powerup_device` ghost powerup that `Despawn()` cannot clear (FORT-1178096, Unconfirmed). Details: `get_skill('uefn-level-scripting')`.

**Known issue (no ticket yet):** Movement Modulator **Apply Impulse** still plays VFX/SFX with *Show Movement Effects On Players* off. Details: `get_skill('uefn-level-scripting')`. **Known issue (no FORT number, Unconfirmed; aliases `sports-car-teleport`, `vehicle-spawner-teleport`, `assign-driver`):** `TeleportTo` on a sports car or other vehicle spawner, or on the spawned `fort_vehicle`, then `AssignDriver` (Verse or a device binding), leaves steering dampened and speed/boost camera effects broken until the driver exits and re-enters. The 26 November 2026 report includes the spawned vehicle. `project_preflight` warns and does not change pass or fail. Details: `get_skill('uefn-level-scripting')`.

Scripted dialogue trees stay the Conversation device section of this skill. LLM persona conversations (persona_component, Persona Modifier) → `get_skill('uefn-npc-personas')`, child of `get_skill('uefn-characters')`.

**Known issue (FORT-1190867, Unconfirmed):** in 43.00 the World Outliner can drop actors to the root folder with no error. CLIENT `snapshot_outliner_folders` / `restore_outliner_folders` (scene; `dryRun` defaults true; one undo; does not create, delete, or save). Full guidance is the hosted outliner folder-loss guidance via `get_skill('uefn-level-scripting')` and `get_skill('uefn-editor-production-pitfalls')` (alias `outliner-folders`). Related (FORT-1209377, Ready for QA): UEFN 44.00 crashes when editor Python enumerates every actor of a large level (`get_all_level_actors()` or `get_all_actors_of_class(world, Actor)`); client scene tools query by class on 44.x, and in your own `run_editor_python` look an actor up by path or query a concrete class. Details: `get_skill('uefn-editor-production-pitfalls')`.

**Verse-only push (FORT-1196365, 43.00/43.10):** `push_verse_changes` returns `leaked_objects: true` when the editor log for that push says `Pushing Verse-only changes leaked objects...`. Relaunch the session or do a full Push Changes. Not a failed push. Details: `get_skill('uefn-verse-pitfalls')`. **NPC Spawner SpawnedEvent (FORT-1198910, Unconfirmed):** the event can miss an NPC eliminated before spawning finishes, so a kill or room-clear count on that event misses those NPCs. The client verse lint reports that as a warning. Count eliminations instead. Details: `get_skill('uefn-level-scripting')`.

**43.10:** Day Sequence device Verse API (`Enable`, `Disable`, `IsEnabled`, `FadeIn`, `FadeOut`, and the day/night, sky, fog, and sunlight fields) is `get_skill('uefn-day-sequence')` (alias `day-sequence`), child of `get_skill('uefn-level-scripting')`. Confirm names with `search_digest` / `get_symbol`. Watch only: a custom Light Function on the Day Sequence Sun does not show in game (no FORT ticket; forum 2875613). Do not invent a workaround. Details: `get_skill('uefn-day-sequence')`.

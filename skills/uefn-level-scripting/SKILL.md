---
name: uefn-level-scripting
description: Edit a UEFN level from Python through the uefn-mcp relay — place devices, move actor clusters, wire Verse @editable references, and verify the changes actually reached disk. Use whenever changing actors programmatically instead of by hand in the editor, and especially before trusting that a save succeeded.
---

# Scripting level edits in UEFN

Everything here was measured on a live project (RinProject_16_VI, Fortnite Ecosystem 42.x,
2026-09). Where a claim came from a failure, the failure is named — those are the parts worth
trusting most.

---

## 1. THE SAVE TRAP — read this before anything else

**`set_actor_location()` from Python does NOT mark the actor's package dirty.** So:

```python
actor.set_actor_location(...)      # actor moves in the editor, visibly
save_editor()                       # -> {"saved": true}   <-- A LIE
```

`save_editor` / `save_dirty_packages` saves *dirty* packages. Nothing was dirty, so nothing was
written. The actor shows as moved in the viewport, the tool reports success, and **the change is
not on disk and will not be in your next push.**

This cost a full playtest cycle: a wood pile was moved, "saved", pushed, and the playtest was
identical because the push shipped the old positions.

**Always do this instead:**

```python
for a in actors:
    a.modify()                                  # marks the actor AND its package dirty
    a.set_actor_location(...)
unreal.EditorLoadingAndSavingUtils.save_packages(
    [a.get_package() for a in actors], only_dirty=False)
```

**Then verify ON DISK. Never trust the return value:**

```bash
find <Project>/Content/__ExternalActors__ -name '*.uasset' -newermt '-2 minutes' | wc -l
```

One `.uasset` per actor (OFPA). If the count does not match how many actors you touched, the
save did not happen. This same discipline is why the bulk-mesh-ops rule exists — an immediate
dirty check is a false all-clear.

---

## 2. Placing devices programmatically

The asset registry does **not** list Fortnite's own device blueprints, so `get_all_assets()`
searches for `Device_Button_V2` return nothing. **Take the class path off an actor already in the
level:**

```python
for a in unreal.EditorActorSubsystem().get_all_level_actors():
    if a.get_class().get_name() == "Device_Button_V2_C":
        print(a.get_class().get_path_name())
        # /CreativeCoreDevices/Device_Button_V2.Device_Button_V2_C
```

Verified class paths:

| Device | Class path |
|---|---|
| Button | `/CreativeCoreDevices/Device_Button_V2.Device_Button_V2_C` |
| Trigger | `/CreativeCoreDevices/Device_Trigger_V2.Device_Trigger_V2_C` |
| HUD Message | `/CreativeCoreDevices/Device_HUDMessage_V2.Device_HUDMessage_V2_C` |
| Bomb flower | `/CRD_WildsPlants/CRD_BombFlower.CRD_BombFlower_C` |

Then:

```python
cls = unreal.load_class(None, path)
a = sub.spawn_actor_from_class(cls, unreal.Vector(x,y,z), unreal.Rotator(0.0,0.0,0.0))
a.set_actor_label("Btn_Arena_Start")
a.set_folder_path("Arena")            # outliner folder; keeps generated actors findable
```

**A Verse device cannot be spawned this way** — see the separate rule about
`replace_selected_actors`.

`unreal.Rotator` positional order is **(roll, pitch, yaw)**. Passing a yaw first silently writes
roll and lays the actor on its side. Set the fields by name:

```python
r = unreal.Rotator(); r.set_editor_property("yaw", 37.0)
```

---

## 3. Wiring Verse `@editable` object references

**`savedActor` writes work through the plain Python relay.** Epic's MCP is only needed to
*discover* the mangled property name — not to perform the write. (Earlier guidance implied the
write required Epic's `ObjectTools`; it does not.)

```python
inner = unreal.find_object(None, f"{ACTOR_PATH}.{verse_class}_0")
prop  = unreal.find_object(inner, "__verse_0x4E42AABD_StartButton")
prop.set_editor_property("savedActor", target_actor)
```

### Getting the mangled `__verse_0xHASH_Name`

`DeviceToolset.GetDeviceProperties` returns it inside the property's `refPath`. If the MCP client
is disconnected, drive the editor's MCP server over plain HTTP — see the `epic-valkyrie-mcp`
skill for the curl handshake.

### Three traps

- **`savedActor` accepts ANY actor.** A wrong-class wiring succeeds and reads back correctly, then
  does nothing at runtime. **Verify by CLASS**, never by "the set worked."
- **Another Verse device is not wired via `savedActor`.** Assign the other device's *inner object*
  (`ember_bank_device_0`) directly. For these, `GetDeviceProperties` returns the **target** path,
  not the property path — inconsistent with actor-typed properties, and confusing on first read.
- **Array `@editable`s cannot be wired programmatically at all.** Elements are instanced
  subobjects, the array starts empty, and there is no API to grow it. **Details panel only.**
  Plan for this: name generated actors predictably (`Arena_Flower_01`…`10`) so the manual pass is
  quick.

### A Verse device actor's internal class name is misleading

The actor labelled `EmberBank` has the path `...PersistentLevel.Device_Volume_C_UAID_...`. Verse
devices are built on a volume base class, so a path that looks like it points into a volume device
is really pointing into your Verse device. Do not "fix" this.

---

## 4. Moving a cluster of actors

Gameplay props usually travel in groups (a pile = mesh + button + dressing). **Nothing is attached
to anything** — moving one member strands it.

- Move the whole group by one **rigid translation**, preserving relative layout. Scaling the group
  spreads its members apart and changes what it reads as.
- **Print old positions and the delta** before moving; the revert is the negated delta.
- Wirings are object references, so they survive a move untouched.

---

## 5. Ground truth: do not trust a downward line trace

`line_trace_single` from high above hits the **first** thing it meets — tree canopies, prop tops,
and the actor you are about to move. Symptoms of getting this wrong:

- "Ground" heights of 685 / 1161 / 1478 in a flat meadow — those were tree and rock tops, and were
  briefly misread as a cliff.
- A "ground" reading that is really the mesh you are moving, so it rises every time you move it.

```python
d = hit.to_dict()
z = d["impact_point"].z      # HitResult has NO .location attribute in Python
comp = d.get("component")    # get the owning actor to see WHAT you hit
```

**Always print what was hit, not just the height.** On a flat UEFN island the floor is usually a
single `BuilderGridPlane*` at a constant Z — use that constant and check *prop clearance* instead
of tracing.

### Measure clearance by nearest solid prop, not by prop count

Choosing an "open" site by counting actors within a radius picks **buildings**: a factory is a few
large pieces, so it scores as low density while being completely enclosed. Score candidate sites
by *distance to the nearest solid prop*, and ignore devices — `Device_*` and `VerseDevice_C`
actors have no collision or visual presence, so a flower 27 uu from an `Atmospheric Sparkles`
device is not actually crowded.

---

## 6. Reading properties when you do not know the name

Guessing property names wastes calls. Two reliable routes:

- **Display name with spaces often works where camelCase fails**: `"Interaction Text"` succeeds,
  `interactionText` may not. Both conventions exist on the same actor — `visibleDuringGame`
  (camelCase) and `Interaction Text` (display) are both live on `Device_Button_V2_C`.
- `export_text()` does **not** exist on actors (`FortCreativeDeviceProp`), and Python exposes no
  property iterator. To enumerate, use Epic's `ObjectTools.list_properties`.

Some devices expose almost nothing to Python: `Device_Volume_C` answers only `selectedClass` — no
enable/disable flag. When a device cannot be disabled programmatically, **moving it out of the
play zone is the honest equivalent** — say that is what you did, rather than claiming it was
disabled.

---

## 7. Deleting actors safely

**Deleting a wired actor leaves a dangling `@editable`, which blocks every push AND every compile
behind a "Validation failed" modal that names nothing.** Check referencers first:

```python
refs = unreal.EditorAssetLibrary.find_package_referencers_for_asset(
    actor.get_package().get_name(), False)
# ["/Project/ProjectMap"] only  -> just the level owns it, safe to delete
# anything else                 -> something references it, clear the field first
```

When in doubt, **move it far away instead of deleting it** — same practical effect, zero risk to
the wiring graph.

---

## 8. Verification checklist

- [ ] `modify()` called before every property/transform change
- [ ] `save_packages(..., only_dirty=False)` — not `save_editor` alone
- [ ] `.uasset` mtimes on disk match the number of actors touched
- [ ] Every `savedActor` verified by **class**, not by "the set returned"
- [ ] Array `@editable`s handed to a human with predictable actor names
- [ ] Old positions and the revert delta printed before any bulk move

# datalayer_state_event.verse (snippet template)
# UNCHECKED: not passed through compile_check and not compiled in an editor. Placeholder names only.
# Add this to the class that represents one loadable zone (here `datalayer`, the class your zone controller holds per
# data layer). Spawn points (sg_zone_spawner) then follow the zone by awaiting StateChangedEvent instead of being
# wired into the controller, so adding a spawner never touches the controller or its @editables.
#
# Rules:
# - Every place that changes the state calls SetDataLayerState(true|false); never `set DataLayerState = ...` directly
#   (a direct set skips the signal and spawners miss the change).
# - Signal only on a real change, so a re-activation of an active zone does not respawn anything.
# - The spawner reads DataLayerState once at start (a zone may already be loaded) and then awaits the event.

datalayer<public> := class<unique><concrete>:
    # ... existing fields (name, tag, mutator zones, props, NPCs) ...

    var DataLayerState<public> : logic = false

    # Signalled with the new state whenever DataLayerState changes. Await it; change the state only via
    # SetDataLayerState.
    StateChangedEvent<public> : event(logic) = event(logic){}

    SetDataLayerState<private>(Value:logic):void =
        if (Value <> DataLayerState):
            set DataLayerState = Value
            StateChangedEvent.Signal(Value)

    # Replace each existing `set DataLayerState = true` / `false` in activate / deactivate / sequence checks:
    #     SetDataLayerState(true)     # zone loaded
    #     SetDataLayerState(false)    # zone unloaded

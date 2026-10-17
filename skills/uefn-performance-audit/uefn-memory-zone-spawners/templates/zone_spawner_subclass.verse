# zone_spawner_subclass.verse (template)
# UNCHECKED: not passed through compile_check and not compiled in an editor. Placeholder names only.
# A placed SG entity whose Verse component builds its own content at runtime (a store kit, a station) has no master
# prefab to spawn. Subclass sg_zone_spawner, move the per-spot settings onto the device as @editables, and build the
# entity in MakeSpawn. sg_bake.py convert_to_subclass_spawner copies the component fields onto the new device
# (copy_fields = {"store_station_component": {"StoreId": "storeId"}}) and removes the placed entity.
# Keep the @editables plain values (string, int, logic, enum). An @editable whose default constructs a project asset
# is instanced onto every placed device and charges the Verse Assets package (lazy_editable_assets.verse).
using { /Verse.org/Simulation }
using { /Verse.org/SceneGraph }
# using { <module of sg_zone_spawner> }
# using { <module of store_station_component> }

store_zone_spawner<public> := class(sg_zone_spawner):
    # The store this station runs (store_station_component.StoreId).
    @editable
    StoreId<public> : string = ""

    MakeSpawn<override>():?entity =
        Station := entity{}
        Station.AddComponents(array{
            transform_component{Entity := Station},
            # PrebuiltShell := false: the component builds its own meshes, so nothing placed is needed.
            store_station_component{Entity := Station, StoreId := StoreId, PrebuiltShell := false}})
        option{Station}

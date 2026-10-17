# zone_lookup.verse (template)
# UNCHECKED: not passed through compile_check and not compiled in an editor. Placeholder names only.
# Session registry of zones by name. The zone controller calls RegisterZone for each data layer in its OnBegin (most
# specific zones first); spawners ask ZoneLayerByName and never need a reference to the placed controller.
using { /Verse.org/Simulation }

zone_entry<public> := class:
    Name<public> : string
    Layer<public> : datalayer

zone_registry<public> := class:
    var Zones<public> : []zone_entry = array{}

var ZoneRegistryMap : weak_map(session, zone_registry) = map{}

GetZoneRegistry<public>()<transacts>:zone_registry =
    if (Known := ZoneRegistryMap[GetSession()]):
        return Known
    Fresh := zone_registry{}
    if (set ZoneRegistryMap[GetSession()] = Fresh) {}
    Fresh

# Controller side: once per zone, in OnBegin.
RegisterZone<public>(Name:string, Layer:datalayer):void =
    Registry := GetZoneRegistry()
    for (Entry : Registry.Zones):
        if (Entry.Name = Name):
            return
    set Registry.Zones += array{zone_entry{Name := Name, Layer := Layer}}

# Spawner side. Fails until the controller has registered the zone (the spawner retries).
ZoneLayerByName<public>(Name:string)<transacts><decides>:datalayer =
    Registry := ZoneRegistryMap[GetSession()]
    var Found : ?datalayer = false
    for (Entry : Registry.Zones, not Found?, Entry.Name = Name):
        set Found = option{Entry.Layer}
    Found?

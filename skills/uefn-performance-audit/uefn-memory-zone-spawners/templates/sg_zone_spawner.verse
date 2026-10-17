# sg_zone_spawner.verse (template)
# UNCHECKED: not passed through compile_check and not compiled in an editor. Placeholder names only.
# A placed sg_zone_spawner replaces one placed Scene Graph prefab. It spawns the unchanged master prefab at its own
# transform while its zone is loaded and removes it when the zone unloads. Placed SG cannot sit on a data layer and is
# charged by the memory calculation (with the project _Verse / Assets closure); a spawned prefab is not.
# The zone tells it: each zone object signals StateChangedEvent (datalayer_state_event.verse) and the spawner finds its
# zone by name (zone_lookup.verse), so nothing is wired into the zone controller.
# In the editor the spot is shown by an editor-only HISM marker attached to the device (sg_bake.py add_marker).
# Spawned state is lost on despawn; keep state that must survive in a session registry (building_interiors.verse).
#
# Adapt before use:
# - Replace the example prefab modules / classes with yours. Each prefab folder needs a `<public>` module line in
#   Content/permissions.verse (e.g. `Shops<public> := module:` / `Bakery<public> := module {}`), and a new prefab must
#   appear in the Assets digest (Assets.digest.verse) before Verse can reference it: save it, then compile.
# - Enum members must not collide with any other module or class name in scope (error 3532: Town/City/Central clashed
#   with modules of the same name, hence the Zone* prefix).
# - Add enum members at the END only: placed devices store the member.
# - `datalayer` is the zone class from datalayer_state_event.verse; rename if yours differs.
using { /Fortnite.com/Devices }
using { /Verse.org/Simulation }
using { /Verse.org/SceneGraph }
using { /Verse.org/SpatialMath }
using { /UnrealEngine.com/Temporary/Diagnostics }
using { /UnrealEngine.com/Temporary/SpatialMath }
# using { /<you>@fortnite.com/<Project>/Shops/Bakery }       # PF_Shop_Bakery
# using { /<you>@fortnite.com/<Project>/Kits/HouseKit/Prefabs } # PF_House_Family
# using { /<you>@fortnite.com/<Project>/Kits/StreetKit/Prefabs } # PF_StreetLight

log_sg_zone_spawner<public> := class(log_channel){}

# Master prefabs a spawner can place. Prefab classes cannot be @editable, so a spawner picks its kind here.
# Add members at the end only.
sg_spawn_kind<public> := enum:
    None
    ShopBakery
    HouseFamily
    StreetLight

MakeSgSpawn<public>(Kind:sg_spawn_kind)<transacts>:?entity =
    case (Kind):
        sg_spawn_kind.ShopBakery => option{PF_Shop_Bakery{}}
        sg_spawn_kind.HouseFamily => option{PF_House_Family{}}
        sg_spawn_kind.StreetLight => option{PF_StreetLight{}}
        _ => false

# Which zone loads the spawn. Always = spawned at game start and kept.
sg_spawn_zone<public> := enum:
    Always
    ZoneTown
    ZoneCity

# Zone member -> the name the zone controller registers (zone_lookup.verse RegisterZone).
SgSpawnZoneName<public>(Zone:sg_spawn_zone)<transacts>:string =
    case (Zone):
        sg_spawn_zone.ZoneTown => "Town"
        sg_spawn_zone.ZoneCity => "City"
        _ => ""

# Subclass and override MakeSpawn for spawns that need per-spot settings (zone_spawner_subclass.verse).
sg_zone_spawner<public> := class(creative_device):
    Logger<private> : log = log{Channel := log_sg_zone_spawner}

    @editable
    Kind<public> : sg_spawn_kind = sg_spawn_kind.None

    @editable
    Zone<public> : sg_spawn_zone = sg_spawn_zone.Always

    # false = keep the spawn after its zone unloads (it was loaded once).
    @editable
    DespawnWithZone<public> : logic = true

    var Live<private> : ?entity = false

    OnBegin<override>()<suspends>:void =
        if (Zone = sg_spawn_zone.Always):
            Spawn()
            return
        Name := SgSpawnZoneName(Zone)
        # The controller registers its zones in its own OnBegin: wait for it (up to 30 s).
        var Found : ?datalayer = false
        var Tries : int = 0
        loop:
            if (Layer := ZoneLayerByName[Name]):
                set Found = option{Layer}
                break
            set Tries += 1
            if (Tries > 60):
                break
            Sleep(0.5)
        if (Layer := Found?):
            if (Layer.DataLayerState?):
                Spawn()
            loop:
                Layer.StateChangedEvent.Await()
                if (Layer.DataLayerState?):
                    Spawn()
                else if (DespawnWithZone?):
                    Despawn()
        else:
            Logger.Print("spawner: zone {Name} not registered; spawning now", ?Level := log_level.Warning)
            Spawn()

    OnEnd<override>():void =
        Despawn()

    IsSpawned<public>()<transacts><decides>:void =
        Live?

    # The entity spawned at this device. Default: the master prefab for Kind.
    MakeSpawn<public>():?entity =
        MakeSgSpawn(Kind)

    Spawn<public>():void =
        if (Live?):
            return
        if (Sim := GetSimulationEntity[]):
            MaybeSpawn := MakeSpawn()
            if (Spawned := MaybeSpawn?):
                # Prefab roots ignore SetGlobalTransform after AddEntities: place a holder at this device first, then
                # parent the prefab under it.
                Holder := entity{}
                Holder.AddComponents(array{transform_component{Entity := Holder}})
                Sim.AddEntities(array{Holder})
                Holder.SetGlobalTransform(FromTransform(GetTransform()))
                Holder.AddEntities(array{Spawned})
                set Live = option{Holder}
            else:
                Logger.Print("spawner has nothing to spawn (Kind None?)", ?Level := log_level.Warning)

    Despawn<public>():void =
        if (Holder := Live?):
            Holder.RemoveFromParent()
            set Live = false

# building_interiors.verse (template)
# UNCHECKED: not passed through compile_check and not compiled in an editor. Placeholder names only.
# A building's exterior is an always-loaded HISM shell plus Creative Prop doors (sg_bake.py convert_house); its
# interior is a Scene Graph prefab spawned only while a player is inside the building volume. Placed SG cannot sit on a
# data layer and is charged by the memory calculation; spawned prefabs are not.
# One building_interior_device per building, placed at the master prefab root (its transform is the spawn origin).
# The interior prefab (PF_<Kit>_<Type>_Interior) is a duplicate of the unchanged SG master with the shell and yard
# groups deleted in the prefab editor (see references/SCRIPT_USAGE.md).
# State that must survive a despawn lives in the session registry, keyed by InteriorId.
# Adapt: replace the example kind and prefab, add enum members at the end only, add the prefab folder's module line to
# Content/permissions.verse.
using { /Fortnite.com/Devices }
using { /Verse.org/Simulation }
using { /Verse.org/SceneGraph }
using { /Verse.org/SpatialMath }
using { /UnrealEngine.com/Temporary/Diagnostics }
using { /UnrealEngine.com/Temporary/SpatialMath }
# using { /<you>@fortnite.com/<Project>/Kits/HouseKit/Prefabs }

log_building_interiors<public> := class(log_channel){}

# Interior prefab kinds. Prefab classes cannot be @editable, so a device picks its kind here.
building_interior_kind<public> := enum:
    None
    HouseFamily

BuildingInteriorKindName<public>(Kind:building_interior_kind)<transacts>:string =
    case (Kind):
        building_interior_kind.HouseFamily => "house_family"
        _ => "none"

MakeBuildingInterior<public>(Kind:building_interior_kind)<transacts>:?entity =
    case (Kind):
        building_interior_kind.HouseFamily => option{PF_House_Family_Interior{}}
        _ => false

# Session state that survives the interior being despawned and spawned again.
building_interior_state<public> := class:
    InteriorId<public> : string
    var Visits<public> : int = 0
    # Interactable / loot state by key (e.g. "drawer_3_looted").
    var Flags<public> : [string]logic = map{}

    SetFlag<public>(Key:string, Value:logic):void =
        if (set Flags[Key] = Value) {}

    GetFlag<public>(Key:string)<transacts>:logic =
        if (Value := Flags[Key]) then Value else false

building_interior_registry<public> := class:
    var States<public> : [string]building_interior_state = map{}

var BuildingInteriorRegistries : weak_map(session, building_interior_registry) = map{}

GetBuildingInteriorRegistry<public>()<transacts>:building_interior_registry =
    if (Known := BuildingInteriorRegistries[GetSession()]):
        return Known
    Fresh := building_interior_registry{}
    if (set BuildingInteriorRegistries[GetSession()] = Fresh) {}
    Fresh

GetBuildingInteriorState<public>(InteriorId:string)<transacts>:building_interior_state =
    Registry := GetBuildingInteriorRegistry()
    if (Known := Registry.States[InteriorId]):
        return Known
    Fresh := building_interior_state{InteriorId := InteriorId}
    if (set Registry.States[InteriorId] = Fresh) {}
    Fresh

# One building. A placed Verse device costs nothing in the memory calculation; the interior it spawns is not placed.
building_interior_device<public> := class(creative_device):
    Logger<private> : log = log{Channel := log_building_interiors}

    @editable
    Kind<public> : building_interior_kind = building_interior_kind.None

    # Covers the whole building (and its porch), so the interior is in before a player reaches the door.
    @editable
    Volume<public> : volume_device = volume_device{}

    # Spawn pads inside this building: a player spawning on one gets the interior at once.
    @editable
    SpawnPads<public> : []player_spawner_device = array{}

    # Key of the saved interior state. Empty = "<kind>@<X>,<Y>" from the device position.
    @editable
    InteriorId<public> : string = ""

    @editable
    DespawnDelay<public> : float = 15.0

    var Live<private> : ?entity = false
    var CheckGeneration<private> : int = 0

    OnBegin<override>()<suspends>:void =
        Volume.AgentEntersEvent.Subscribe(OnEnter)
        Volume.AgentExitsEvent.Subscribe(OnExit)
        for (Pad : SpawnPads):
            Pad.SpawnedEvent.Subscribe(OnPadSpawned)
        Present := Volume.GetAgentsInVolume()
        if (Present.Length > 0):
            EnsureSpawned()

    OnEnd<override>():void =
        set CheckGeneration += 1
        Despawn()

    StateKey<public>()<transacts>:string =
        if (InteriorId <> ""):
            return InteriorId
        Where := GetTransform().Translation
        "{BuildingInteriorKindName(Kind)}@{Where.X},{Where.Y}"

    # Spawning inside a volume does not always raise AgentEntersEvent: load the interior for a pad spawn directly.
    OnPadSpawned<private>(Agent:agent):void =
        EnsureSpawned()

    OnEnter<private>(Agent:agent):void =
        EnsureSpawned()

    OnExit<private>(Agent:agent):void =
        set CheckGeneration += 1
        spawn{ DespawnWhenEmpty(CheckGeneration) }

    DespawnWhenEmpty<private>(Generation:int)<suspends>:void =
        Sleep(DespawnDelay)
        Remaining := Volume.GetAgentsInVolume()
        if (Generation = CheckGeneration, Remaining.Length = 0):
            Despawn()

    EnsureSpawned<public>():void =
        # Cancels a pending despawn.
        set CheckGeneration += 1
        if (Live?):
            return
        if (Sim := GetSimulationEntity[]):
            MaybeInterior := MakeBuildingInterior(Kind)
            if (Interior := MaybeInterior?):
                # Prefab roots ignore SetGlobalTransform after AddEntities: holder first, then parent the prefab.
                Holder := entity{}
                Holder.AddComponents(array{transform_component{Entity := Holder}})
                Sim.AddEntities(array{Holder})
                Holder.SetGlobalTransform(FromTransform(GetTransform()))
                Holder.AddEntities(array{Interior})
                set Live = option{Holder}
                State := GetBuildingInteriorState(StateKey())
                set State.Visits += 1
            else:
                Logger.Print("interior {StateKey()}: no interior for this kind", ?Level := log_level.Warning)

    Despawn<public>():void =
        if (Holder := Live?):
            Holder.RemoveFromParent()
            set Live = false

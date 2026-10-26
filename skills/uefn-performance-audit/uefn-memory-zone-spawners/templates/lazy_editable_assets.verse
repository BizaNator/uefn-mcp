# lazy_editable_assets.verse (pattern template)
# UNCHECKED: not passed through compile_check and not compiled in an editor. Placeholder names only.
# Why: the Verse `Assets` package is charged whole by PLACED data that references one of its objects. An @editable
# whose DEFAULT constructs a project asset is instanced onto every placed device and saved with it, so one device
# can charge the package. Verse code that builds `UW_X{}`, `MI_X{}` or
# `PF_X{}` at runtime does not charge it by itself. An unset optional (`?texture = false`) or an empty array saves
# nothing and is free.
#
# BAD (charges Assets as soon as the device is placed):
#     @editable var InspectUI : UW_Inspect = UW_Inspect{}
#     @editable FlashSet : flash_set = police_flash_set{}   # when a Flash field default is array{MI_A{}, MI_B{}},
#                                                           # the nested object and its MIs are saved on the device
#
# After changing the class: compile, re-save each placed device. If an old nested object still reports
# "Uninitialized array entry" in AssetCheck, replace it with a fresh object (references/SCRIPT_USAGE.md).
# Do not name a method after an asset module (a method `Materials` clashed with module Materials: error 3532).
# UW_Inspect / MI_FlashA / MI_FlashB are placeholders for your digest names.
using { /Fortnite.com/Devices }
using { /Verse.org/Simulation }
using { /UnrealEngine.com/Temporary/UI }
# using { <your asset modules> }

# 1. Widget built on first use, never serialized.
inspect_controller<public> := class(creative_device):
    # Optional editor override: unset = saves nothing.
    @editable
    DefaultInspectTexture<public> : ?texture = false

    var MaybeInspectUI<private> : ?UW_Inspect = false

    InspectUI<private>()<transacts>:UW_Inspect =
        if (Known := MaybeInspectUI?):
            return Known
        Fresh := UW_Inspect{}
        set MaybeInspectUI = option{Fresh}
        Fresh

# 2. Material set: the field stays an optional override (empty by default); code supplies the default materials.
flash_set<public> := class<concrete>:
    Flash<public> : []material = array{}

    GetFlashMaterials<public>():[]material =
        Flash

police_flash_set<public> := class(flash_set):
    GetFlashMaterials<override>():[]material =
        if (Flash.Length > 0) then Flash else array{MI_FlashA{}, MI_FlashB{}}

# The device may keep a nested editable object as long as its own defaults hold no asset instances.
flasher_device<public> := class(creative_device):
    @editable
    FlashSet<public> : flash_set = police_flash_set{}

    OnBegin<override>()<suspends>:void =
        FlashMaterials := FlashSet.GetFlashMaterials()
        Print("flash materials: {FlashMaterials.Length}")

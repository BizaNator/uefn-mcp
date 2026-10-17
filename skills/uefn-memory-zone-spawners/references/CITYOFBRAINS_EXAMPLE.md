# Worked example: CityOfBrains (2026-10-17)

A large UEFN city island (World Partition map, many shops, houses, street props and Verse systems). Measured on one
workstation with Project > Launch Memory Calculation (PC limit 100,000).

## Measurements
| Run | Highest memory | Assets (actor refs) | _Verse (actor refs) |
|---|---|---|---|
| Before conversion | 239,868 | 111,356 | 75,529 |
| Every placed SG entity with project Verse components -> zone spawner | 179,088 | 76,451 (2) | 41,472 (691) |
| After removing the last 2 Assets refs | <pending> | | |

The 179,088 run is the parser fixture (`scripts/fixtures/memcalc_log_excerpt.txt`, `memcalc_full_summary.txt`):
FAILED, 44 s, highest at X=8,000 Y=14,400 Z=11,200, 92,160 locations sampled.

The 2 remaining Assets actor refs, found with the asset registry referencer query (`memcalc_charge_audit.py`):
1. The interaction controller device: `@editable var InspectUI : UW_Inspect = UW_Inspect{}` saved a widget instance on
   the placed device. Fix: `var MaybeInspectUI : ?UW_Inspect = false` and an `InspectUI()` that creates on first use.
2. The interstate traffic device: `PoliceFlashSet : veh_ring_flash_set = veh_ring_police_flash_set{}` whose `Flash`
   field defaulted to two material instances, so both MI instances were saved on the placed device. Fix: `Flash`
   defaults to `array{}` and `GetFlashMaterials()` returns the two MIs when it is empty. Re-save the device after the
   recompile; an old nested object that keeps "Uninitialized array entry" AssetCheck errors is replaced with a fresh
   object (WORKFLOW_DETAILS.md).

`/CityOfBrains/_Verse` had no package dependency on `/CityOfBrains/_Verse/Assets`; Verse code building `PF_X{}`,
`MI_X{}`, `UW_X{}` at runtime did not charge Assets.

## What was converted
- 63 master prefabs as spawn kinds: 12 shops, 2 house types, 2 security gates, street furniture (trash cans,
  dumpster, grills), interactables (washer, terminals, TVs, ATM), a van corridor, street lights, signs and flag sets,
  15 display items, 5 bus stops.
- Gas stations (a component that builds its own meshes) through a spawner subclass with a `StoreId` editable.
- Houses on one street as HISM shell + Creative Prop front door + interior volume + `building_interior_device`
  (interior prefabs: Compact 157, Family 217, Large 286, ApartmentOneBed 152 components).
- Zones (most specific first): Town, Central, NorthSide, WestSide, SouthSide, EastSide, City; else Always.
  Enum members are prefixed `Zone*` because `Town`, `City` and `Central` clashed with module names (error 3532).

## Configuration
[cityofbrains_sg_bake_config.json](cityofbrains_sg_bake_config.json) is the full `sg_bake.py` config used there
(mount `/CityOfBrains`, map `/CityOfBrains/CityOfBrains`, spawner class
`/CityOfBrains/_Verse.Verse-Scripts-DatalayerSystem-sg_zone_spawner`, the 63 spawn kinds, zone order, house types,
door Blueprint and the interior device field names).

## History
Perforce changelists 14348 (first `sg_zone_spawner`, shops) through 14391 (last conversions and fixes); CL 14387 is
the map state measured at 179,088. Building interiors: CL 14291 onward.

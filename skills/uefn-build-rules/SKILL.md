---
name: uefn-build-rules
description: Build and place UEFN architecture on the Fortnite grid with uefn-mcp - first hard rule: buildings, towers, walls, shells and roads are modular kits of one-grid-cell pieces assembled by a generator, prefab or placement JSON (never one mesh per facade, tower, storey shell or wall run); Epic's 512 cm tile / 384 cm storey piece sizes and LOD0 vertex budgets, placement snapped from world origin with a transform readback receipt, finding and placing Fortnite prefab and gallery props (CP_*_C) for decoration, spawning them at runtime for dynamic environments and procedural interiors (SpawnProp, 200-prop island cap), Scene Graph prefabs, scene events and LUF transforms. Use before authoring or placing buildings, kits, roads, interiors or prop sets, or when auditing placed actors for off-grid transforms.
---

# UEFN build rules (grid, pieces, galleries, Scene Graph)

Local skill: everything here runs through this client's tools against a live editor. How-to beyond these rules:
hosted `get_skill('uefn-scene-building')` and `get_skill('uefn-level-scripting')`; Scene Graph authoring from a
spec: [scene-graph-author](../scene-graph-author/SKILL.md). Sources are Epic pages linked per section; numbers come
from them, not from memory.

## 0. First hard rule: kits of grid pieces, never one giant mesh

**Buildings, towers, walls, shells and roads are built as modular KITS of grid pieces (each piece inside one grid
cell: 512 bay, 384 storey, 24 cm walls; Epic architectural guidelines + LOD0 vertex budgets) and ASSEMBLED by a
generator / prefab / placement JSON for any size. Never author one mesh for a whole facade, tower, storey shell or
wall run. Reject single-mesh deliverables.**

Why:
- **Snapping:** grid pieces snap to each other, to the world grid and to Fortnite gallery pieces; a giant mesh
  snaps to nothing.
- **Any size:** the same kit assembles a 4 x 4, a 6 x 4 or a 10 x 17 building by changing the assembly data, not
  the art. A one-piece mesh is one size forever.
- **Per-piece control:** each piece carries its own collision (a door bay is open, a wall bay is solid) and its own
  window/light state; a giant mesh needs one complex collision and one window table for everything.
- **Download:** "Placing multiple instances of one object means that the project takes on the data size for the
  first asset placed" (Epic architectural guidelines). A kit of ~10 pieces repeated 500 times costs ~10 meshes;
  every unique giant mesh costs its full size again.

Counter-examples (reject them in review):
- A **one-piece tower exterior**: every storey, window and trim of a tower in one StaticMesh.
- A **one-piece storey shell**: all walls of a floor in one mesh.
- A wall run or facade longer than one bay exported as one mesh.

What a deliverable looks like instead: wall bay, window bay, door/entry bay, corner pier, floor tile, trim, roof and
crown pieces, each inside one cell and under its LOD0 budget, plus the assembly data (generator script, placement
JSON or Scene Graph prefab) that lays them out on the grid for a given footprint and storey count. Review rule: a
building change that adds one mesh spanning more than one grid cell (outside trims and Epic's allowed overhangs) is
rejected.

## 1. The grid

Author and place architecture on the Fortnite building grid, measured **from world origin**, so pieces snap
together and mix safely with Fortnite gallery props.

| Axis | Rule |
|---|---|
| X / Y | footprint corners on **512 cm** multiples (a centre pivot lands on a 512 multiple for an even tile count, on a 256 offset for an odd one) |
| Z | on the ground datum or the **384 cm** storey grid above it |
| Yaw | **90 degree** steps; pitch and roll 0 |
| Scale | 1 |

Third-party kits are not a grid reference: many marketplace building packs use other tile sizes and pivots. Measure
against Epic's **Graybox** set (Content Browser > Fortnite > Graybox; prop set `/Game/Creative/Sets/GrayBox`).
Never copy a replaced asset's pivot; snap the replacement to the grid.

## 2. Piece sizes and budgets

Source: [Architectural modeling guidelines in UEFN](https://dev.epicgames.com/documentation/fortnite/architectural-modeling-guidelines-in-unreal-editor-for-fortnite).

| Piece | Size (cm) | Thickness |
|---|---|---|
| Wall | 512 wide x 384 tall | 24 (12 each side) |
| Half wall / quarter wall | 512 x 192 / 512 x 96 | 24 |
| Floor / ceiling | 512 x 512 | 24 (12 each side of Z) |
| Stairs, roof | 512 x 512 x 384 | 24 |
| Trim | at most 512 x 964 x 70 | - |

LOD0 maximum vertices (simple / medium / complex): wall 700 / 1,400 / 2,000; floor or ceiling 300 / 600 / 1,300;
stairs 1,700 / 3,900 / 7,000; roof 400 / 2,253 / 4,300; balcony 1,200 / 1,500 / 1,800; door 400 / 900 / 1,500.

- Pieces stay in their cell (stair railings and roof overhangs may extend). Pivots fit the building system.
- Tiling textures and world-aligned materials, no seams. Traps attach to plain walls, floors and ceilings only.
- "Placing multiple instances of one object means that the project takes on the data size for the first asset
  placed": reuse is free in download, every unique mesh costs. Build from a few repeated pieces.

## 3. Place, snap-check, read back (tools)

`place_device`, `place_prop`, `select_actors` and `get_selected_actors` are in core. Everything else here needs
`enable_toolset('scene')`; the Python relay needs `enable_toolset('verse')`.

| Step | Tool |
|---|---|
| Find a placeable prop | `list_assets(path="/Game/Creative/Sets", keyword=...)` (returns `CP_*_C` load paths); `search_assets` for wider library searches; `get_asset_info` / `does_asset_exist` to confirm a path |
| Place a prop on the grid | `place_prop(assetPath, location=[x,y,z], rotation=[0,yaw,0])` with x/y/z/yaw already snapped (section 1). Never a raw StaticMesh path: a bare mesh fails validation |
| Move onto the grid | `set_actor_transform(identifier, location, rotation)` |
| Repeat a piece | `duplicate_actor(identifier, offset=[512*n, 512*m, 384*k])` keeps the copy on the grid |
| Read back | `get_actor_details(identifier)` (transform, class, components) per actor; `list_level_actors(filter)` to inventory |
| Bulk audit | the relay script below via `run_editor_python` |
| Validate | `check_validation(filter)`: `passed` and `invalid_count == 0` |
| Look | `look_at` / `set_viewport_camera`, then `take_screenshot` |
| Persist | `save_editor` (whoever drives the editor saves the level) |

Read-only off-grid audit (`run_editor_python`; set `FILTER` and the ground datum):

```python
import unreal
FILTER, GROUND_Z, G, STOREY, TOL = "Tower", 0.0, 512.0, 384.0, 0.5
def off(v, g):
    m = v % g
    return round(min(m, g - m), 2)
bad, n = [], 0
for a in unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors():
    lab = a.get_actor_label()
    if FILTER not in lab:
        continue
    n += 1
    l, r = a.get_actor_location(), a.get_actor_rotation()
    row = {"label": lab, "loc": [l.x, l.y, l.z], "yaw": r.yaw,
           "dx": off(l.x, G), "dy": off(l.y, G), "dz": off(l.z - GROUND_Z, STOREY), "dyaw": off(r.yaw, 90.0),
           "tilt": [round(r.pitch, 2), round(r.roll, 2)]}
    if row["dx"] > TOL or row["dy"] > TOL or row["dz"] > TOL or row["dyaw"] > 0.01 or max(map(abs, row["tilt"])) > 0.01:
        bad.append(row)
RESULT = {"checked": n, "off_grid": bad}
```

Keep the result (label, location, yaw, per-axis offset) as the placement receipt. An odd footprint with a centre
pivot reports `dx`/`dy` = 256 by design; say so in the receipt.

## 4. Fortnite prefabs and galleries

Source: [Using prefabs and galleries](https://dev.epicgames.com/documentation/fortnite/using-prefabs-and-galleries-in-fortnite-creative).

- **Prefab:** an assembled structure, from one furniture piece to a furnished building. Themes: Cabin, Castle,
  Farm, Industrial, Military, Residential, Prehistoric, Retail, Seaside, Sports, Terrain, Western.
- **Gallery:** themed loose parts (walls, windows, doors, props). Themes: Audio and Visual Effects, Cabin, Castle,
  Decoration, Farm, Industrial, Military, Nature and Terrain, Prehistoric, Residential, Retail, Futuristic, Seaside,
  Seasonal, Sports, Vehicle, Western. **Decoration** holds non-themed props for filling empty space.
- **Where:** Content Browser > **All > Fortnite > Galleries**. Place the `CP_*_C` class.

| Use | How |
|---|---|
| Static decoration | `place_prop` on the grid. Duplicates of one prop cost its data once. |
| Dynamic environment | Verse `SpawnProp(Asset:creative_prop_asset, Transform)` (or `Position`, `Rotation`) with SpatialMath types; returns `tuple(?creative_prop, spawn_prop_result)`. Check the result; `Dispose()` props you no longer need. |
| Procedural interior fill | spawn gallery props into decor slots when the room or floor loads; despawn them when it unloads. |

**Spawn cap:** `spawn_prop_result.TooManyProps`: "currently 100 per script device and 200 total per island"
(Fortnite digest 42.30; confirm with `get_symbol('spawn_prop_result')` on your build). Procedural fill must recycle.

Gallery props are destructible, but they carry no gameplay tags and are not Scene Graph entities. Use your own tagged
props (or Scene Graph entities) for gameplay slots, and gallery props for fill.

## 5. Scene Graph: prefabs, scene events, transforms

Sources:
[prefabs](https://dev.epicgames.com/documentation/fortnite/prefabs-and-prefab-instances-in-unreal-editor-for-fortnite),
[scene events](https://dev.epicgames.com/documentation/fortnite/scene-events-in-unreal-editor-for-fortnite),
[transforms](https://dev.epicgames.com/documentation/fortnite/transforms-in-scene-graph-in-unreal-editor-for-fortnite),
[best practices](https://dev.epicgames.com/documentation/fortnite/scene-graph-best-practices-in-fortnite). Beta.

- "Scale assets to 512 Unreal Units and match the UEFN grid setting." Keep prefabs lean; one component type per
  entity.
- **Scene events** drive doors, lights and children inside a prefab without tag lookups:
  `my_event := class(scene_event)`; `Entity.SendDown(E)` reaches the entity and its descendants (depth-first),
  `SendUp` its ancestors; `OnReceive<override>(E):logic` casts `my_event[E]`, returns true to consume and ends with
  `(super:)OnReceive(E)`. Keep events local to the prefab; cache child references at begin simulation.
- **Spawning a prefab:** `AddEntities` on the Simulation Entity, then set its transform. Verse-created entities
  have no `transform_component` until one is set. Prefabs appear as classes in `Assets.digest.verse`.
- **Transforms:** SpatialMath is LUF (Left, Up, Forward), right-handed; `SetLocalTransform` / `SetGlobalTransform`.
  Creative devices use the legacy XYZ transform, so convert explicitly. The storey grid applies to Up.
- **Movers:** `keyframed_movement_component` (client-side, cheapest).
- **Edit Mode:** Scene Graph components run in Edit Mode; gate round logic on `fort_round_manager` RoundStarted.
- Tools: `author_scene_graph_entities` (spec -> entities + prefab, readback receipt); `get_scene_graph` to inspect.

## 6. Before you land a placement or kit change

0. It is a kit (section 0): every new mesh fits one grid cell; the building is assembly data, not a mesh.
1. Piece sizes per section 2, LOD0 under budget, pivot on the building system.
2. Every placed transform passes the section 3 audit; the receipt goes with the change.
3. `check_validation` passes.
4. Reuse before new: an existing mesh, material instance or parent. New masters and static-switch permutations add
   shaders and download; state the estimated cooked delta when a change adds a lot.
5. Spawned props stay under the cap and are disposed when their room unloads.

## 7. How to extend this skill

Keep this skill growing as you learn: an Epic page, a digest signature, a measured readback or a tool recipe that
worked. Generic UEFN facts only; project names, hosts and studio paths stay in your own project's skills (the
plugin tests reject them in shared skills).

1. Never edit the installed checkout (`%LOCALAPPDATA%\uefn-mcp`). Make a worktree from `origin/main`:
   `git worktree add <dir> -b skill/<topic> origin/main`.
2. Edit `skills/uefn-build-rules/SKILL.md`; cite the source for every number. If the frontmatter description
   changes, update this skill's rows in `AGENTS.md`, `CLAUDE.md` and `README.md`.
3. `npm install` once, then `npm run test:unit`.
4. Push the branch and open a pull request on `BizaNator/uefn-mcp` (`gh pr create`, not a draft).

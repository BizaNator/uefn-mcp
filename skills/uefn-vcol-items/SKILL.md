---
name: uefn-vcol-items
description: Convert UEFN props to MASK vertex-color items in the live editor. UV+normal split, bake, split-by-color, family MI of MM_COB_VcolCPD, CreativeProp wrap, stamp original atlas colors onto Details pickers and CP_* CPD A=1. Use convert_mesh_to_vcol (enable_toolset materials).
---

# Vcol items (CLIENT)

**Tool:** `convert_mesh_to_vcol` after `enable_toolset("materials")`.  
**Python:** `client/vcol_convert.py` (injected by the tool; no Blender).

This is a **CLIENT** editor pipeline. Do not reimplement it as hosted Python.

## Material recipe (required)

Never assign the `M_` graph to a mesh.

```
M_COB_VcolCPD_vNN     versioned Material (graph)
  → MM_COB_VcolCPD    unversioned defaults instance
    → one family MI   e.g. MI_COB_Vcol_FarmTools
```

| Switch / slot | Value |
|---|---|
| `UseAlbedoTexture` | false |
| `UseChannelMasks` | true for MASK, false for BAKE |
| vcol MASK | R=Primary, G=Secondary, B=Accent, A=wind 0–1 on foliage (`windOnLeaves`), `(0,0,0,0)`=Base |
| CPD 0–3 | `CP_BaseColor` (unmasked / body) A=1 |
| CPD 4–7 | `CP_PrimaryColor` (vcol.R) |
| CPD 20–23 | `CP_AccentColor` (vcol.B) |
| CPD 32–35 | `CP_SecondaryColor` (vcol.G) |

Do not call `recompile_material()`. Do not version `MM_` / `MI_` names. Do not mint `MI_SM_<mesh>_Vcol` when a family MI exists.

## Convert

Always from the **original** pack mesh, never from a previous `*_Vcol`.

1. Split UV seams + split-normal seams (`select_mesh_uv_seam_edges`, `select_mesh_split_normal_edges`).
2. Bake atlas at UV0, then split by quantized color (latch vs body).
3. Face k-means, `quantize=32` (8 merges similar greys). Largest = BASE, then P/S/A. Cap 4.
4. Write hard MASK. Assign family MI.
5. **CreativeProp (1–2 copies):** `makeCreativeProp=true` + `templateProp` (a BuildingProp). Duplicates the template, assigns the vcol StaticMesh + family MI, stamps **sampled original atlas colors** onto:
   - Details pickers: `BaseColor` / `PrimaryColor` / `SecondaryColor` / `AccentColor`
   - `CP_*` Custom Primitive Data with **A=1**
   Never write those colors onto the shared family MI.
6. `replacePlaced=true` with a CP: destroy source static-mesh actors (skip `handle` / `utility`) and spawn the prop. Without a CP: remap the StaticMesh + stamp CPD on the component (HISM / many copies).

## Call

```
enable_toolset({ id: "materials" })
convert_mesh_to_vcol({
  meshPath: "/MyIsland/Pack/Meshes/SM_Prop_ToolBox_01",
  destDir: "/MyIsland/CustomProps/Vcol",
  familyMi: "/MyIsland/MaterialLibrary/MI_COB_Vcol_FarmTools",
  master: "/MyIsland/MaterialLibrary/MM_COB_VcolCPD",
  mode: "MASK",
  makeCreativeProp: true,
  templateProp: "/MyIsland/CustomProps/Prop_WateringCan01",
  creativePropDir: "/MyIsland/CustomProps/Decorations",
  decorationsMeshDir: "/MyIsland/CustomProps/Decorations/Meshes",
  replacePlaced: true,
  stampColors: true
})
```

Dry-run first (`dryRun=true`) to see clusters + recipe without writing.

Hayforks / many copies: omit `makeCreativeProp`, set `replacePlaced=true` so CPD lands on the mesh component.

Foliage (`familyMi` = FarmFoliage, `windOnLeaves=true`): `MF_COB_VcolWind_v02` feeds `VertexColor.A * Wind_Weight` into SimpleGrassWind `WindWeight` (A=0 rigid, A=1 full sway). Trees: trunk/stem A=0, canopy A=1. Reeds: blades A=0, stalk ramps 0→1 by height, cattail (high compact cluster) A=1. Do not key wind off MASK BASE.

Foliage: always set the family MI on the **vcol StaticMesh asset**. Families: `MI_COB_Vcol_FarmFoliage` (living), `TreesPine`, `TreesDead`, `TreesFall`. Vertex A = wind (0 rigid, 1 sway). CPD A=1 = color override. Automatic variety is `M_COB_VcolFoliage_v03` `UseInstanceVary`. Island: `Docs/Architecture/materials/FOLIAGE.md`. Skill: `uefn-foliage`.

### Paint / erase vertex A in Modeling Mode

MASK lives in RGB; wind is **A**. The brush writes every checked channel.

1. Select the **Static Mesh asset** (this tool writes the asset, not a placed instance).
2. **Modeling Mode → Deform → Paint Vertex Colors**.
3. **Channel Filters: uncheck R, G, B — leave only A.**
4. Paint Color A=1 (wind). Erase Color A=0 (rigid). **Shift+Click** = Erase Color.
5. Default Erase Color is `(1,1,1,1)` — set A=0 or you “erase” to full wind.
6. Do not Fill black/white without A-only filter (that zeros MASK RGB).
7. Accept in Tool Confirmation. Prefer convert `windOnLeaves` over hand-painting.

## Verse tags

GameplayTags inherit from the BuildingProp template (`Building.Type.Prop`, `PhysicsObject`).  
Verse `class(tag)` (`tool_tag`, `toolbox_tag`, …) must be added in Details after a Verse compile — Python cannot attach Verse tag instances.

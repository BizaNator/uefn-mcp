---
name: uefn-vcol-items
description: Convert UEFN props to MASK vertex-color items in the live editor. MASK channels, CreativeProp wrap, wind on vertex A. CLIENT playbook — enable_toolset("materials") then convert_mesh_to_vcol. No hosted converter.
---

# Vcol items (CLIENT)

**When to use:** before converting a prop to MASK vertex color, wrapping a CreativeProp, painting wind into vertex A, or stamping original atlas colors onto Details pickers / CP_* CPD.

This playbook ships with the client. `convert_mesh_to_vcol` (after `enable_toolset("materials")`) injects `client/vcol_convert.py` and drives Geometry Script in the live editor. There is no hosted or worker copy of the converter. Do not reimplement it as hosted Python.

## Material stack

Never assign the Material graph (`M_`) to a mesh. Pass this island's own assets. Names are arguments, not a fixed library.

```
M_<Name>        versioned Material (graph) — not on a mesh
  → MM_<Name>   unversioned defaults instance (pass as master)
    → one family MI (pass as familyMi)
```

| Slot | Value |
|---|---|
| MASK vcol | R = Primary, G = Secondary, B = Accent, A = wind 0–1 when `windOnLeaves` is true. `(0,0,0,0)` = Base |
| `UseAlbedoTexture` | false |
| `UseChannelMasks` | true for MASK, false for BAKE |
| CPD 0–3 | `CP_BaseColor` (unmasked / body) A=1 |
| CPD 4–7 | `CP_PrimaryColor` (vcol.R) |
| CPD 20–23 | `CP_AccentColor` (vcol.B) |
| CPD 32–35 | `CP_SecondaryColor` (vcol.G) |

Do not call `recompile_material()`. Do not version `MM_` / `MI_` names. Do not mint a per-mesh MI when a family MI exists. Do not write sampled colors onto the shared family MI.

## Convert

Always start from the original pack mesh, never from a previous `*_Vcol`.

1. Split UV seams and split-normal seams.
2. Bake the albedo at UV0, then split by quantized color.
3. Largest cluster = BASE, then Primary / Secondary / Accent. Cap at 4.
4. Write a hard MASK. Assign the family MI, or mint one from `master`.
5. **CreativeProp (one or two copies):** `makeCreativeProp=true` plus `templateProp` (a BuildingProp). Duplicates the template, assigns the vcol StaticMesh and family MI, and stamps sampled original atlas colors onto the Details pickers (`BaseColor` / `PrimaryColor` / `SecondaryColor` / `AccentColor`) and onto `CP_*` with A=1.
6. `replacePlaced=true` with a CreativeProp destroys the source static-mesh actors (default skip labels `handle` and `utility`) and spawns the prop. Without a CreativeProp, it remaps the StaticMesh and stamps CPD on the component.

`windOnLeaves=true` paints vertex A as a 0–1 wind weight and leaves RGB MASK unchanged. The flag runs the plant painter: connected vertex islands, atlas-aware, A=0 rigid and A=1 full sway. A reed-by-height painter (blades rigid, stalk ramps, high compact cluster at full sway) lives in `client/vcol_convert.py` and is not selected by this flag. Vertex A is not CPD A (CPD A=1 means color override). Pass your island's foliage family MI. These wind weights are the converter's existing defaults and were not retested against a mesh.

## Call

```
enable_toolset({ id: "materials" })
convert_mesh_to_vcol({
  meshPath: "/YourIsland/Pack/Meshes/SM_Prop",
  destDir: "/YourIsland/CustomProps/Vcol",
  familyMi: "/YourIsland/Materials/MI_Vcol_Family",
  master: "/YourIsland/Materials/MM_Vcol",
  mode: "MASK",
  makeCreativeProp: true,
  templateProp: "/YourIsland/CustomProps/Prop_Template",
  replacePlaced: true,
  stampColors: true,
  windOnLeaves: false
})
```

Dry-run first (`dryRun=true`) to see clusters and the recipe without writing.

Many copies of one mesh: omit `makeCreativeProp` and set `replacePlaced=true` so CPD lands on the mesh component.

## Paint / erase vertex A in Modeling Mode

MASK lives in RGB. Wind is A. The brush writes every checked channel.

1. Select the Static Mesh asset. This tool writes the asset, not a placed instance.
2. Modeling Mode → Deform → Paint Vertex Colors.
3. Channel Filters: uncheck R, G, and B. Leave only A.
4. Paint Color A=1 (wind). Erase Color A=0 (rigid). Shift+Click uses Erase Color.
5. The default Erase Color is `(1,1,1,1)`. Set A=0 or an erase paints full wind.
6. Do not Fill black or white unless only A is checked. A full fill zeros MASK RGB.
7. Accept in Tool Confirmation. Prefer `windOnLeaves` over hand-painting.

## Verse tags

GameplayTags inherit from the BuildingProp template. Verse `class(tag)` instances are added in Details after a Verse compile. Python cannot attach them.

## One island's assets (City of Brains)

Not the default recipe. On that island the graph, defaults instance, and family instances use names such as `M_COB_VcolCPD`, `MM_COB_VcolCPD`, `MI_COB_Vcol_FarmTools`, and `MI_COB_Vcol_FarmFoliage`. Pass those paths only when the mesh is on that island. That island's foliage notes stay in its own docs.

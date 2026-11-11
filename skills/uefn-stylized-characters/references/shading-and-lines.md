# Shading and lines: detail

Part of `uefn-stylized-characters`. Names such as `MF_<Project>_FacetShading` and `UseFacetNormal` are examples.

## A. Derived facet normal, step by step

Graph (stock material nodes; no Custom node):

```
P      = WorldPosition (camera-relative option)          # verify the option name in your editor
Nraw   = Normalize( Cross( DDY(P), DDX(P) ) )
s      = Dot(Nraw, CameraVector) >= 0 ? 1 : -1          # If node or a Sign of the dot
FacetN = Nraw * s
Normal = StaticSwitch(UseFacetNormal, FacetN, VertexNormalWS)
```

- The cross order and the sign step decide whether facets face the camera; test on a sphere and a two-sided plane.
- Feed the material's Normal output and every lighting term that used `VertexNormalWS` (fake lights, rim, toon ramp,
  detail terms) from the same switched normal. A leftover direct consumer makes half the lighting smooth.
- Check that the material's Normal input is set to the expected space for a world-space normal (verify: the
  "Tangent Space Normal" material property must match what you feed).
- Put the switch body in one shared `MF_` and call it from every master (skin, face, cloth, hair, eye). One change,
  every role.
- A Material Function **Instance** fails UEFN validation (see `get_skill('uefn-materials')`); use a plain `MF_`.

Partial faceting (the HARD/SOFT/MIXED finish). Example `MF_` inputs:
`SoftNormal, FacetAmount (0 soft .. 1 hard), ZoneWeights (vertex colour R, G, B), BaseWeight (1 - saturate(R+G+B)),
ZoneAmounts (per-zone hardness)`. Output: `lerp(SoftNormal, FacetN, FacetAmount * dot(weights, amounts))`.
- Default all zone amounts to 1 (hard).
- Bake a piece's soft zones as constants in its own `MI_` or option, not as player sliders.
- A fully soft piece exports with the static switch OFF (fewer instructions, same pixels).

Measured in the example (live editor, default SM6 permutation):

| master | switch | VS instr | PS instr | PS texture samples |
|---|---|---|---|---|
| face | off / on | 337 / 337 | 943 / 959 | 24 / 24 |
| cloth | off / on | 336 / 336 | 1183 / 1207 | 6 / 6 |

Instruction stats read 0 until the permutation has compiled; render once, wait, read again.

Proof that a new switch is safe: render the OFF permutation against the previous master version. It must be
bit-identical (the example measured this for three masters; ON at amount 0 matched OFF within 1/255).

## B. Mesh rules for a material-faceted look

- Export WELD: one smooth normal per vertex, 0 sharp edges, triangulated.
- Do not add planar-group custom normals while the material facet is ON: the two fight, and custom normals rarely
  survive freeze, join and FBX export anyway.
- Eyes can stay smooth meshes and still look faceted through the eye material's switch.
- A readback test that demands flat or custom normals contradicts this rule; remove the test, do not flatten the mesh.

## C. Barycentric edge lines (geometry-baked)

Idea: store, per triangle corner, distances that the material interpolates; where the interpolated minimum reaches 0 the
pixel is on a chosen edge.

Example encoding (two extra UV channels, UV2 = "EdgeMask_A", UV3 = "EdgeMask_B"):
- In the DCC: `d = min(A.x, A.y, B.x)`; 0 = line, 1 = no line. `B.y` is free for another mask.
- In UE after FBX import the V axis is flipped: `d = min(UV2.r, 1 - UV2.g, UV3.r)`.
- Line width and softness: `line = 1 - smoothstep(width, width + feather, d)`, optionally scaled by screen-space
  derivatives (`fwidth`-style DDX/DDY) for constant pixel width (verify the look at distance).
- A channel that is 0 on all three corners of a triangle fills the whole triangle with line colour. That is the classic
  "face filled with line colour" bug.

Choosing which edges get lines (a written rule, applied by a script, never by hand-editing values):
- Mark edges above a crease angle (example defaults: 12 deg simple rule; or 35 deg line angle with 13 deg plane merge and
  a 4 cm² minimum plane for a planar-region rule).
- Include large planes (skull back, top and sides; arms, legs, torso).
- Exclude the inner face (eyes, lips, nose, brows), ears, neck, hands, feet, eye zones and caps, unless the style wants
  them.
- Disable every polygon you did not include; included and excluded lists must not overlap.

Pipeline order: final topology and stable triangle IDs → UV projection → bake lines → apply include / exclude masks →
export. Any topology change after the bake (welding lids, joining a neck, re-triangulating) invalidates the data.

Gate before import (script on the exported FBX): UV layer names and order exact; all triangles; at least one lined
triangle; 0 fully filled triangles; every non-lined part (body, neck) reads (1, 1, 1).

Exporters that break it: a plain join that drops or zero-fills the channels, helpers that fill missing UVs with (0, 0)
(lines everywhere) or (0.99, 0.99) (no lines). Refuse an export that has a lined part without the channels.

## D. Line-art SDF texture

- Source: clean line art at 1024 (white lines on black). Clear regions where lines must not appear (in the example the
  inner face hull from landmarks, scaled x1.12, plus the forehead) **before** the SDF step.
- Convert to an SDF (example settings: spread limit 24 px, threshold 128) and store single-channel (G8, sRGB off).
- Material: `line = 1 - smoothstep(t - w, t + w, sdf)`, tint, and an intensity scalar on the master.
- Cap at 512 for memory: edges soften by 1-2 px; the largest error is on long highlight lines.
- If the texture is single-channel and every consumer reads only R, BC4 (TC_Alpha) can replace G8 with proof (see the
  budget reference).
- When an art owner says "edge lines", ask whether they mean the texture line art or the geometry edge lines.

## E. Outline shells (general option, not used in the example)

An inverted-hull outline (a duplicate shell pushed out along normals, front faces culled, unlit black) is the common
stock-Unreal outline. In UEFN, check before committing: it doubles the piece's vertices and draws, needs a two-sided or
reversed-winding setup, and skeletal clothing layers can poke through it (verify on your rig). Post-process outlines
depend on what post-process access your island has (verify). For a faceted cast, barycentric lines plus the facet
shading usually read as "outlined" without a shell.

## F. Review checklist for a new look

- Facets visible on face, skin, eyes and HARD pieces; SOFT pieces smooth; MIXED zones correct.
- Edge lines present where the rule says (skull planes, head sides, jaw sides), absent from the inner face, ears, neck.
- Line-art absent from eyes, brows, nose, lips.
- No black back faces on open two-sided garments.
- Renders made with full mips, front, 3/4 and close-up, in the game's lighting.

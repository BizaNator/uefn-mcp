---
name: uefn-vcol-items
description: Convert UEFN props to MASK vertex-color items in the live editor. Use before inventing MASK/vcol CreativeProp convert. Tool is CLIENT-only — enable_toolset("materials") then convert_mesh_to_vcol.
---

# Vcol items

**When to use:** before converting a prop to MASK vertex color, wrapping a CreativeProp, or stamping original atlas colors onto Details pickers / CP_* CPD.

Call hosted MCP tools `list_skills` / `get_skill('uefn-vcol-items')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT tool:** `enable_toolset("materials")` then `convert_mesh_to_vcol`. Convert is local (live editor). Do not reimplement it as hosted Python.

## Optional flat-face texel boundaries (pilot)

`convert_mesh_to_vcol` accepts `flatRegionPlan` for BAKE/MASK. The default
converter is unchanged. This prepass inserts interior edges at sampled atlas
color boundaries, gives each output face three equal RGB values, then uses the
existing BAKE/MASK helpers. MASK still caps at four zones and restores their
sampled means; it cannot reproduce every source color exactly.

Generate the plan off-editor with `python scripts/vcol-flat-regions.py input.json
plan.json` (Pillow required only for this planning command), then pass the parsed
plan as `flatRegionPlan`. Input schema: `uv_origin: "ue_top_left"`, one `slots`
entry with `png`, `address_u: "wrap"`, `address_v: "wrap"`; each `lods` entry has
`uv0`, `tris: [[cornerIndices, slot, worldArea], ...]` and corresponding
`source_triangle_ids`. The plan stores UV pins and barycentric corners. Pin the
source package and exported texture separately in the receipt.

Current safety scope: exactly one source LOD, all and only slot-zero faces,
wrapping RGB atlas, 1–4 UV channels. Rejects nonconstant zero-area UV triangles.
Do not infer support for clamp/mirror textures, shader UV transforms, layered
albedo, Nanite, skinning, or other LODs. It samples exact texel regions rather
than bilinear gradients; it does not bake dirt/normal/shader effects. Tangents
are recomputed from preserved original UV0; normals and existing UVs are
interpolated on subdivisions. Existing non-target material IDs are retained.

The converter checks source UV pins, winding and area conservation before any
save. Flat colors cost topology: the COB road pilot grew from 14 to 3668
triangles. Always measure native compiled vertices, package bytes and matched
renders; source package savings are not cooked/GPU/runtime memory savings.
Native COB evidence does not prove UEFN/client/runtime acceptance. Use dryRun
first, preserve source assets, and submit the intended option to review before
batch adoption.

Planner notes: nonconstant UV lines are split in barycentric space so color boundaries still produce flat faces. Uniform tiny UV boxes are proved exhaustively before skipping cuts. The default face budget stays250000; an explicitly reviewed source job may set `max_output_triangles` up to1000000 in its planner input/plan. This is a build guard, not production performance acceptance; report actual topology cost before receiving.

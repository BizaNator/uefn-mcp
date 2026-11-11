# What ships, and what it costs: detail

CBP assembly, followers, the skeleton and NPC devices are in `get_skill('uefn-character-import')`. Measuring island
totals is in `get_skill('uefn-performance-audit')`. This page covers the modular-part side only.

## Mutable as an authoring tool

Use Mutable (Customizable Objects) for:
- the creator UI: pickers, presets and saved looks;
- Remove Mesh wiring for body hiding;
- Morph Mesh Section modifiers for per-head hair fits;
- colour parameters per slot zone.

Do not ship it. A UEFN export closure must contain **0** CO, COI or Mutable packages. Each look becomes plain assets.

Observed Mutable traps (UE 5.8 era; verify on your version):
- **Baked mesh class.** `BakeCustomizableObjectInstance` writes `UCustomizableObjectSkeletalMesh`, which UEFN cannot
  load.
  - Fix: load in a fresh process with a runtime CoreRedirect `CustomizableObjectSkeletalMesh -> SkeletalMesh`, then
    resave.
  - Use a partial export: a full export duplicated masters, textures and the skeleton.
- **Clip crash.** Mesh-with-mesh clipping crashed the runtime on an open garment shell. Use Remove Mesh or UV masks.
- **Table nodes** silently drop the sections that the default row mesh lacks. Generated switch graphs avoided this.
- **Python limits.** Python could not wire graph pins (a C++ helper was needed). Creating a CO in a commandlet crashed;
  creating it through AssetTools with the factory worked.
- **Compile.** Compile the root object in a fresh process after child changes.
- **Imported parts discarded.** A part whose skeleton is missing bones the mesh needs is discarded. FBX naming
  accidents (`root.001`, a mesh named like a bone) cause exactly this.

## Forms that ship (one project's layout)

| form | use | note |
|---|---|---|
| body type skeletal mesh | the same SK on the hidden driver and on the visible body | one per body type actually used |
| head / part skeletal meshes | sources the followers are built from | kept out of the closure when the followers reference a body type or a tiny reference-skeleton stub instead |
| reference-skeleton stub | a 1-triangle skeletal mesh per skeleton signature, with no material | stops a follower from soft-referencing and shipping its source SK |
| render-only cloth follower | garments, hair, head | simulate only where motion is wanted. Per-frame cost measured: about 2.4 us per follower, against 18.7 us for a rig-mapped SK part |
| static mesh on a socket | shoes, caps, glasses, belts | turn off any per-triangle collision a generated SM gets |
| colour MIs | one per slot per look, holding only the changed parameters | `get_skill('uefn-materials')` |

Follower build traps (observed):
- **Empty follower.** Merging cloth collections silently dropped the render mesh when reference skeletons differed by
  more than about 1e-4 cm on a common bone. The follower then came out at a few KB with no materials. Assert size and
  material slots after every build.
- **Superset skeleton.** The merge keeps the superset skeleton's mesh path, so a part on more bones than the body made
  the follower reference and ship its own source SK. A stub per skeleton signature fixes this.
- **Authoring graph in the closure.** Detach the authoring graph (Dataflow) from the follower, so it never ships.
- **Stale followers.** A follower built from a superseded mesh ships the old geometry. Gate every mesh-changing landing
  on a staleness check. Keep exactly one staleness definition.
- **Rebuild lands elsewhere.** A rebuild whose computed name differs from the existing package lands at a new path
  and leaves the referenced asset stale. Assert that the rebuilt path equals the old one.

## Budget: one project's measurements

Measured for a cast of about 80 characters. Use them to rank levers, not as limits.

| lever | effect measured |
|---|---|
| zombie or variant = material-only on the same meshes (no second body mesh) | the largest upload saving (about 1.4 GB across the cast) |
| strip morph targets | morphs were 57-59 % of compressed mesh bytes, and UEFN has no morph driver |
| welded normals, faceting in the material | split normals multiplied render vertices 3.7-5x. Welding saved about 55 % cooked size and 1.39 MB GPU per NPC. The material switch cost about 2 % in pixel instructions |
| share body types | about 15.8 MB of per-character bodies became 7 shared types of about 1.2 MB |
| render-only garment followers (no morphs, welded, no sim mesh) | a median of 96 KB, against 295 KB for the older form |
| 16-bit UVs | -23 % cooked, -0.20 MB GPU per NPC |
| no engine LODs | an LOD chain added 58-84 % of bytes. It is only a draw-cost lever |

Draw calls and components per NPC, same project:

| approach | mesh components | draw calls per NPC | cost of one extra look |
|---|---|---|---|
| kit of parts | about 8 | about 11 | about 0.35 MB upload (CBP + 2 tint MIs), 0 new GPU memory |
| one merged SK per outfit | about 1.5 | about 10 | about 4 MB upload, a new mesh |
| Mutable bake shipped per look | about 1 | about 12 | about 7.7 MB upload |

A merged character only reaches about 5 draws per NPC with a single outfit material. Every material section on every
visible component is at least one draw. To keep a kit affordable:
- one cloth slot per garment;
- 4 role zones in vertex colour instead of extra sections or textures;
- one shared material stack per slot;
- no per-character unique textures where vertex colour or a parameter does the job.

The heads were 51-60 % of a body's cost. In that project, a face of 1,000-2,000 triangles was the target.

Limits to check with `uefn-performance-audit`:
- The upload gate the source used: the Launch Session staging log line `Loose files total <N> bytes`, under 2 GiB.
  This counts uncooked source bytes; the Project Size "Upload Size" is a cooked number. Verify against current Epic
  documentation.
- The download cap and the Memory Calculation bar are owned by that skill. Do not restate them from this page.

Budget practice:
- Measure before a change to shipped character assets lands, and record each number with its data file and a label:
  measured, computed or inferred.
- When the numbers have headroom, report them and stop. Do not open trim work on owner-sensitive assets (such as
  heads) that nobody asked for.

## Look export checklist

1. Pick the look (preset or creator state) and export it with the project's exporter, which always runs the UEFN gate.
2. Check the report. Accept only `passed` verdicts. Read the failure count yourself; do not rely on a summary tool
   that reads only some fields.
3. Check for stale followers: the report must list what was rebuilt.
4. Keep package paths short. One gate refused paths over 150 characters, so cap the generated look names.
5. Run the motion test in a playtest level: walk, jog, jump and crouch the spawned character.
6. Submit only the looks that are wanted. Every helper asset the build created goes in the same change. A new
   reference-skeleton stub is the usual missing one: check each follower's dependencies against the depot before
   you submit.

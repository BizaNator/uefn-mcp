# Which lever moves which number, and how to measure it

How to take each measurement is `get_skill('uefn-performance-audit')`. This page says which number a
lever should move and how to avoid comparing the wrong runs.

## Router

| Lever | Download (Project Size) | Memory Calculation / runtime memory | Revision control / editor weight |
|---|---|---|---|
| Delete a proven-unused package | only if it was cooked | open per case: A/B it | removed bytes |
| Dedup / repoint / vertex-colour a referenced asset | yes, once its last user leaves | yes | after the dropped asset is deleted |
| HISM / ISM fold of placed meshes | ~0 | per-actor overhead only | fewer external-actor files |
| Bake placed Scene Graph to HISM / spawn it from a zone | small | yes (placed entities are always loaded) | fewer entity subobjects |
| Data layers | 0 | per-cell residency; devices stay loaded everywhere | 0 |
| Is Spatially Loaded on (off = resident in every cell) | 0 | yes, in every cell but its own | 0 |
| Fewer distinct device types (Epic: extra instances of one type cost less than new types) | small | yes, in every cell | small |
| Long level sequence -> short clip | small | large (one project: single sequences cost 2,894 and 5,041 units) | small |
| Texture caps / compression | measured -8.46 MiB for 50 textures in one project | needs a session sample | 0 |
| Mesh LODs + Min LOD for low/medium quality | slightly up | down on low/mid platforms | 0 |
| One material per mesh / fewer unique materials | small | shaders loaded + draw calls | small |
| HLOD exclusions (interiors, underground, small props) | HLOD assets out | HLOD proxies out | HLOD packages |
| Fewer staged `.verse` files | 0 | 0 | unblocks the session cook (`get_skill('uefn-scene-building')`) |
| Server tick at zone load | - | Memory Calculation does not see runtime spawns | convert static Scene Graph to HISM/props; stagger the attach |

## Measurement discipline

- **Same method, same machine, same session type.** A publish-path calculation and a private-module
  calculation of the same island on the same day read 74-76k vs 57-60k units. Keep one series per
  method and compare inside it.
- **Same session for frame rate.** Replay the old build right before or after the new one in one client
  session. Cross-session drift of several fps came from client uptime, server instance and lighting.
- **Peak cell, not target cell.** A layer move can lower the cell you changed and raise another one.
  A/B lights separately from meshes.
- **Push before you measure.** Live edits do not refresh the cooked data the calculation reads.
- **Incomplete is not a result.** A run that sampled almost no locations, or walked far fewer actor
  packages than the previous full run, is a short cook. Re-upload and compare package counts.
- **Read the breakdown before guessing.** On one jump (621.6 vs 180 MiB) the breakdown showed ~398 MiB
  of untyped compiled-Verse data. Two plausible single-change suspects were tested and were both wrong.
  Removing the whole added set restored the old figure byte-for-byte; the cause was one placed,
  always-loaded prop whose **class** carried a hard dependency on the project `_Verse` package.
  Bisect with throwaway private versions, whole set first, then narrow.
- **Know what the calculation reads on your build.** On one 43.00 build the calculation read the
  cooked module (all actor packages), so loading or unloading layers in the editor before a run did not
  change it (a run with 35 start-Unloaded layers loaded in the editor passed at 61.5% of budget).
  The log then printed only a single peak line; the per-type view was UI only **(verify on yours)**.
- **In-session memory readings** (where a build shows one) are not the publish calculation: they also
  count what Verse holds at module load and what spawns during play. Compare only same-spot readings
  after a settle time (that project used 40 s in place; readings right after a teleport were far lower).
- **Uncompressed UI textures:** in one project, a few Verse-held and device-held map textures imported
  as an uncompressed editor-icon format added ~80 MB at startup. Import UI textures compressed (UI
  group, no mips) and check any large texture that Verse or a start-loaded device references.

## Checks worth automating before a push

- A start-loaded actor gate: every actor with no layer, or no layer that starts Unloaded, whose tags,
  Blueprint-default tags or hard-import closure reach the project `_Verse` package -> fail. Include a
  self-test that treats every layer as active and must flag every tagged actor.
- A history of Memory Calculation results parsed from the editor logs, failing when the newest run
  failed, was incomplete, or jumped against the previous run of the same method.
- A filter that matches the level package exactly. A prefix filter meant to skip the level
  (`startswith('/<Project>/<Project>')`) also dropped every package under a content root whose name
  started the same way, and under-walked the closure.
- The hidden-device-collision census (`--check` exits non-zero while any hidden visual collides).
- The `.verse` file count against your budget.

## Data-layer facts that look like memory bugs

- A new layer that starts Unloaded never shows in game without a loader (a sequence data-layer track or
  a controller entry). Editors load layers, so every editor check passes anyway. A layer name appearing
  in a registry or list actor does not prove it is in the loader: read the loader's sections.
- Ground owned by a neighbouring layer can be missing at runtime. Put ground on the content's own
  layer (or always loaded) and do one runtime step-out test.
- Placed Verse devices and placed Scene Graph could not take data layers in that project; keep them
  cheap by count and type, and put their visible parts on layers instead.
- A sequence played by an always-loaded device that possesses level actors was suspected of pulling the
  level into the calculation; the controlled bisect showed that sequence was not the cause in that case.
  Still check a new sequence's dependency closure before binding it to an always-loaded device.

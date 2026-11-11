# Safe prune gate: detail

A delete is the only optimization that cannot be undone by an editor reload. Every step below cost
one project a rollback or a wrong verdict at least once.

## What a prune buys (rank batches by this)

- Download moves only if the package was cooked. Many content files never cook (in one export 2,758 of
  16,558 files of one content root did). A package absent from the cooked by-package export moves
  download by 0.
- Unreached packages still cost P4 sync and editor load by their full size, and may cost runtime
  memory through what Verse names. Whether a given package affects generated code is a separate A/B.
- A referenced asset moves download only when its **last** user leaves (dedup / repoint first).
- Rank by rows in the official cooked by-package export (Project Size / Publishing Report), not by an
  offline "reachable = 0" estimate.

## The gate (every batch, in order)

| # | Step | Pass condition |
|---|---|---|
| 1 | Offline unreached-package scan at known have-revisions | package not reachable from any map you ship |
| 2 | Batch manifest | not on the keep-list; file present; hash recorded (the restore pointer) |
| 3 | Verse grep | no `.verse` file names the asset, by short name or qualified path |
| 4 | Native Asset Registry referencers, run in the editor | PASS; BLOCK lists outside referencers; REFUSED is inconclusive |
| 5 | Baseline measure | Project Size + the memory number you will compare against, same method |
| 6 | Delete in one reviewed change | change scope equals the manifest exactly |
| 7 | After | full Verse compile 0 errors; session launch with no missing-package errors; re-measure |

Step 4 design (generate a small read-only script per batch):
- **World gate:** refuse unless the editor is on the expected map (not the project browser, not PIE).
- **Registry ready:** refuse while the registry is still loading.
- **Positive control:** include one known pair (asset X is referenced by Y) and refuse if the control
  does not show the reference.
- **Every target present** in the registry, else refuse.
- The script contains no save or delete call.

## Keep-list

A pattern list on long package names (glob, `*` crosses `/`), each rule with its reason and who ruled
it. Never remove a rule without that source. Typical entries:
- assets used only by animation or gameplay code paths a scan cannot see (an emote/sit clip, staging
  masters other materials parent to);
- the referencer positive-control pair;
- every map's external actor/object packages, and the maps themselves (level edits are a separate
  decision);
- the protected family: sky domes, skylines, backdrops / cut-out backings, horizon light planes,
  HLOD layers.

Placed actors in external-actor packages have hashed file names, so the keep-list cannot see them.
Match actors by label and by the mesh/material paths they use (sky, skyline, backing, background,
boundary, loader barrier) and drop every hit from a delete set. One project's bulk cleanup removed two
sky domes, the cut-out backings and a skyline ring that carried play-boundary collision; all had to be
restored.

## Traps

- **Byte or string scans miss references.** A 249-file delete passed a scan but the registry knew a
  widget referenced one texture: full rollback. The native referencer step is mandatory.
- **Prefix collisions.** `UW_X` is not `UW_X_Item`; `SM_Tree_02` is inside `SM_Tree_02_Framed`. Match
  exact tokens: in the binary name table the full path is NUL- or dot-terminated. Import paths have no
  trailing dot.
- **Verse names generated classes by qualified path.** A batch deleted four billboard meshes that a
  Verse file built as `<Pack>.Meshes.Props.SM_<Name>{...}`; compile error 3506; restored. The grep had
  matched, but a truncated output (`| head`) showed only a comment line. Search substring (no
  whole-word: `_entity` suffixes exist), read every hit untruncated, compile before submit.
- **Soft and editor-only references cook.** A physics asset's preview mesh cooked a 2.5 MiB body.
- **Demo or test maps hold content alive** even when they are not shipped. Remove or exclude them first.
- **A timed-out delete batch leaves zombies:** files deleted in revision control but objects still in
  memory as dirty empty packages; the next compile's force-save then aborts. Answer Save Content with
  Save Selected (an empty package writes nothing).
- **A parentless MI usually means a missing master,** not a dead MI. Do not batch MIs whose master is
  in doubt.
- **Two trees with the same names** (a source asset project and the island) are different packages.
  Delete only the island copies you scanned.
- **Absent from the depot is not unused elsewhere:** other workstations can hold unsubmitted users.

## Data-layer purge (retiring a whole venue layer)

1. Offline inventory of every actor whose data-layer list names the layer. Actors on several layers
   keep their other layers; remove only that entry.
2. Find the layer asset's hard referencers outside the actors, or the asset delete fails validation:
   Blueprint defaults listing the layer (edit the entry, not the Blueprint; an instance with an
   explicit empty override will not inherit), loader sequences' data-layer sections (check the layer is
   not the loader's only child). A sequence named like a layer may be a LevelSequence, not a layer.
3. Load before deleting. An actor on two layers loads only when both are loaded. One build's
   `load_actors(guids)` returned None and loaded nothing **(verify)**.
4. Check attachments in the editor (`get_attach_parent_actor`, `get_attached_actors`): an offline name
   scan misses parents and children outside the target set (it found a start-loaded audio player and a
   camera rail hanging off targets). Check group membership too. If a parent is already gone, rebuild
   the child's world transform from the parent's last revision; never keep-world detach blindly.
5. Save by explicit package list only. Never Save All or save-dirty: someone else's unsaved deletes
   may be in the same editor. Snapshot the dirty set before and after. A Blueprint recompile dirties
   placed instances; deleting layer assets dirties the world data-layers actor; a project compile
   force-saves every dirty package, so compile only with an empty dirty set.
6. The editor opens its deletes in the shared default changelist: move only your list into your change
   and check every target reads `delete`.
7. The editor Python namespace can be shared between scripts: give globals unique names or keep state
   inside a function, and confirm deletes on disk / in revision control, not from a returned dict.
8. Validate the touched actors and assets individually; a whole-level validation can time out on the
   game thread. Add an offline byte scan of all content for every deleted actor name and asset path.
9. Set every layer you loaded for the purge back to its initial runtime state when done (hygiene).

## Deleting while an editor stays open

A running editor keeps a file handle on every package it ever loaded in the session; unloading the
layer and garbage collection do not release it. A plain revision-control delete then fails to unlink
each file (~10 s per file; a 298-file call ran 10 minutes and committed nothing). Probe one file first.
Route that worked:
1. Gate the list (no spaces or CR in paths; nobody has them open; live at head).
2. Depot-only delete (`p4 delete -k`) in a numbered change, submit it as its own command.
3. Keep the list. At the next natural editor restart, with the editor closed, **move** the local files
   to a quarantine folder after checking each is deleted at head, opened by nobody, and byte-identical
   to the last revision before the delete (on an all-writable client, the hash is the "not edited
   locally" proof).
4. Until that move runs, do not upload or push from that workstation: stale local files would cook.

Recommendation from that project: move files to quarantine rather than removing them, and never run a
broad workspace clean on a shared workstation.

## When something placed "disappeared"

Check the actor package's history first. If a broad purge deleted it, restore that same package from
its last good revision: the actor GUID survives, so sequence and device bindings reconnect. Recreating
the actor gives a new GUID and leaves the bindings dangling.

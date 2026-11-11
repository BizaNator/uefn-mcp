# Delivery, re-delivery and proof (detail)

Part of `uefn-character-import`. Applies when you author in stock Unreal (or another UEFN project) and move the
character into the island, and whenever you replace a delivered character.

## 1. Replace vs migrate vs side copy

| Route | Use | Notes |
|---|---|---|
| Re-import in place (same package path) | mesh changed, everything else stays | referencers keep resolving; derived assets (cloth assets built from that mesh) must be rebuilt |
| Native migrate (`AssetTools` migrate) | moving a CBP and its owned closure from stock UE into the island | shared packages already in the island are SKIP boundaries that still get remapped, never overwrite targets |
| Side copy (new name / folder) | avoid for re-delivery | duplicates, alternate-path collisions, half the referencers on the old copy |

Native migrate facts (UE 5.8 source, observed): omitted dependencies are skipped before mapping; included packages
skipped on a destination collision still receive a package mapping; the entry point calls `SaveDirtyPackages` for all
maps and content. So: require the source editor fully clean, close the destination editor, migrate the owned list plus
explicit shared boundaries, then verify in a freshly opened destination.

## 2. Order for one character (one option)

1. Pin inputs: selected source files and hashes, not "newest filename".
2. Stock side: facing applied, graphs stripped, CBP compiled and saved, dependency closure collected (game-only refs).
3. Destination read-only: confirm every shared boundary package exists and matches; missing shared assets are delivered
   first in their own pass, never silently added or substituted.
4. Migrate with the destination closed; keep backups of every owned file it replaces.
5. Fresh destination process: read back components, transforms, materials, MI parents (null parent = fail), skeleton.
6. UEFN-side pass: driver tick option, facing, retargeter, `DisablePostProcessBlueprint`, definition fields, PRIVATE.
7. Closure walk from the NPC definition (hard + soft refs): 0 missing, no references back to stock-only mounts.
8. Launch Session; read validation errors from the log.
9. Session proof (section 4). Submit only the exact files you changed.

## 3. Re-delivery traps (symptom -> cause -> fix)

- **Old cloth/hair shape still shows after a mesh re-import** -> the Chaos cloth asset was reused by name although its
  source mesh changed -> rebuild derived cloth assets whenever the source SK changes (compare source revision/hash, not
  mtime).
- **Re-fit mesh comes back with different triangles** -> the FBX importer picks each quad's diagonal from vertex
  positions (inside the FBX SDK, no UE option) -> export all-triangle FBX with the triangulation taken from the landed
  asset; gate on engine read-back (vertex count, 0 differing triangles, UVs, colours, positions).
- **Hundreds of unrelated files changed** -> `save_directory(..., only_if_is_dirty=False)` re-saved every package in the
  folder -> save only packages you changed; never Save All on a shared editor.
- **Rename broke references after submit** -> `AssetTools.rename_assets` saves every referencer it fixes up in the same
  call (including other people's files), and the submit list was built from the renamed pairs only -> capture the
  referencer list before renaming and include all of them; a byte scan can find references the asset registry misses.
- **Rename leaves a redirector with a Level / Level Sequence referencer** -> the headless fixup cannot resave those;
  `fixup_referencers` was not exposed to Python (observed) -> use Fix Up Redirectors in the Content Browser, or revert
  the rename.
- **Dependency scan still shows stale entries right after a save** -> the in-process asset registry does not
  re-index on save -> verify dependencies in a new process.
- **Editor crash on close holds files for hours** -> `unreal.SystemLibrary.quit_editor()` through Python crashed in
  UEFN's exit path and left handles/ports held (observed) -> close the main window like a user.
- **A relaunched editor opens the wrong project** -> the project argument was lost -> check the log line
  "Opening project" before trusting it.
- **Delete broke the Verse compile** -> Verse code referenced the asset by path -> grep `.verse` sources for the path
  before deleting any delivered asset.
- **Skeletal mesh edited while loaded** -> live reloads of skeletal meshes crashed the editor (observed) -> never
  live-reload; replace with the editor closed or re-import through the importer.
- **Same-process bake/readback changed the export** -> setting parameters on a loaded instance mutates it in memory and
  a later step in the same process reads that state -> run readbacks and exports in separate processes.
- **Fix lost on the next delivery** -> applied only in UEFN, source still wrong -> fix at the source and keep the
  UEFN-side pass as a mandatory step of every delivery.

## 4. What counts as proof

| Claim | Proof |
|---|---|
| Asset valid | Launch Session validation log, 0 errors for your packages |
| Bound correctly | fresh-process read-back of each field + closure walk with 0 missing |
| Faces correctly | in-session: faces the player at spawn and during look-at/talk |
| Animates | in-session: idle at once, legs and arms move when walking, no glide |
| Visible to players | a client frame (server log "spawned OK" is not visibility) |
| Attachments fit | editor/in-session screenshot of the character in place (seat, vehicle, furniture), front and side |
| Look accepted | a person reviewed it; a script returning 0 is not appearance acceptance |

Keep receipts (inputs, outputs, checks, unresolved items) beside the character. Label each stage separately:
exported, saved, migrated, bound, validated, witnessed in session.

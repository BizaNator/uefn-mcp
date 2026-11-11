# Headless and batch automation

The pattern below is generic. The commands are examples. Use your own paths, and use the lock or
queue tooling your team already has.

## Shape of a batch

```
manifest (JSON per asset: name, builder, palette/textures, contract)
  -> build    : Blender headless, one process per asset or chunk -> FBX + OBJ/.blend + build.json
  -> preview  : offline renders / contact sheet -> a human looks
  -> import   : one editor process, chunked -> status.json
  -> readback : a NEW editor process -> receipt.json (gate)
  -> land     : version control with the receipts and the preview sheet
```

Every step reads the previous step's receipt and refuses stale input: the input sha256 must equal
what the receipt recorded. A re-run skips anything already done (`done.txt` or a status field).

## Blender

```
blender -b --factory-startup --python build_<asset>.py -- <ABS_OUT_DIR> <palette.json> [...]
```

- Use `--factory-startup` so user prefs/add-ons don't change the result. Use `--python-exit-code 1`
  if you want script exceptions to fail the process.
- Pass ABSOLUTE output paths. On one Windows host Blender's cwd was `C:\`, and relative outputs
  landed there.
- The receipt contains: verts, faces, tris, slot names, bounds (authored and exported), non-manifold
  edge count, Blender version, and the sha256 of each output.
- End with a sentinel line: `BUILD_OK {json}` or `BUILD_FAIL <reason>`. Wrappers grep for it.
- Reset the scene before each import of an existing FBX
  (`bpy.ops.wm.read_factory_settings(use_empty=True)`); otherwise names collide (`root.001`).
- Limit parallel Blender processes to what the host's RAM allows (one pipeline used at most 3).
- Unit-test the pure-Python parts (UV mapping, palette lookup, gates) offline, without Blender.

## Unreal / UEFN editor

- **Full editor for mesh work**: `UnrealEditor-Cmd <project> -ExecutePythonScript=<runner.py>`. The
  runner sets its inputs (env vars), execs the job, then calls `unreal.SystemLibrary.quit_editor()`.
- `-run=pythonscript` (commandlet) has no `StaticMeshEditorSubsystem` (it is `None`). Pages/texture
  imports worked there; mesh imports failed at the collision step. Fall back to
  `unreal.EditorStaticMeshLibrary` or use the full editor.
- A null-RHI editor was the stable choice for read/write jobs. A GPU (offscreen) editor was needed
  for renders. One offscreen GPU run crashed on a Vulkan bindless-descriptor assert while saving ~48
  new MIs.
- Under `-unattended -ExecutePythonScript` the editor quits when the script returns. Do captures
  synchronously, or keep the script alive until delayed captures finish.
- A segfault after `LogExit: Exiting.` was shutdown noise. Judge the run by its sentinel and by a
  separate readback, never by the exit code alone.
- UEFN interactive editor: about 45 asset saves in a long session (with profilers/playtests open)
  exhausted the D3D12 descriptor heap and crashed, losing unsaved imports. Use a fresh editor and
  chunks of ~35-45 saves, and restart between chunks.
- Run one editor process per project copy. Guard shared projects with a lock, and never drive
  someone else's open editor.
- Wrap everything after the first mutation in try/finally. Journal every target before writing, and
  on failure delete what this run created and record any cleanup error. Report `clean` only when no
  actors, dirty packages or errors are left.

## Readback in a separate process

- Reload from disk: open a new process and load the asset. The registry does not refresh dependencies
  in the process that saved, so rescan before you check them.
- Compare against the build receipt: tris, verts, bounds, slots and their MI paths, collision elements,
  trace flag, profile, collision LOD, Nanite, LOD count, UV channel count, vertex colour presence.
- For merges/bakes, a stronger check is a triangle-by-triangle match, order-independent: positions,
  UV0-2, colour per corner, and material per triangle.
- Run the validator on the new assets AND their dependencies.

## Hashing and paths across platforms

- Version-control "text" files are stored with LF and checked out as CRLF on Windows clients, so
  their sha256 differs per machine. Hash LF-normalised bytes in receipts.
- `sha256sum` output spacing differs between Windows tools and Linux. Normalise before diffing.
- Git Bash/MSYS rewrites arguments that start with `/` into Windows paths. Set `MSYS_NO_PATHCONV=1`
  or avoid leading slashes in arguments.
- Hardlinked "lab" copies: an editor save replaces the file (the link count drops), so it never writes
  through to the source. Still, prefer one project to clones.

## Source control interaction (brief)

The editor's source-control integration may open every imported/saved package in the DEFAULT
changelist, and `reconcile` into a numbered change skips files that are already open. Reopen them
into your change first, then reconcile, then check the change contains every package the receipt
lists. Depot workflow: `get_skill('uefn-p4')`.

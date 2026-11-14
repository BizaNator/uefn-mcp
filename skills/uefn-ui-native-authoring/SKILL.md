---
name: uefn-ui-native-authoring
description: Author and diagnose UEFN native WBP UI through the existing uefn-mcp client, using scoped saved asset readback and offline MVVM receipt inspection. Use for Verse field conversions, material brushes, native action glyphs, retained async operations, and differences between screen and Scene Graph UI. Contains a standalone receipt audit script; does not replace the hosted UI playbook. Widget Blueprints and Verse fields: get_skill('uefn-umg-ui').
---

# Native UEFN UI authoring and receipts

Use this CLIENT-local skill to inspect native widget contracts and avoid the
failure modes recorded in [native field notes](references/native-field-notes.md).
It is self-contained for receipt analysis and the authoring checks below. For
broader UI design or Verse API guidance, use the existing hosted `UI` skill
through the same stdio uefn-mcp client. The hosted Widget Blueprint and
Verse-field playbook is `get_skill('uefn-umg-ui')` (Widget Blueprint first; Verse fields carry data).

## Establish the current contract

1. Read the project's instructions, retained task state, active editor/build
   identifiers, and asset ownership. Reuse its existing bridge and ACP identity.
2. Discover the currently exposed local tools with `list_toolsets` and
   `enable_toolset`; prefer a purpose-built tool over editor Python. Read the
   active digest's generated build header before copying version-sensitive API.
3. Inspect the actual Epic example, destination WBP hierarchy, native Verse
   fields, binding exports, and conversion **saved pins**. Keep field names,
   types, native button events, and action assets exact. A name guessed from an
   old screenshot is not an API contract.
4. Record the proposed owned files, preimage hashes, and current peer opens.
   Work within existing owner authorization; this skill adds no approval gates.

## Make one bounded change

- Preserve shared dirty work, existing asset paths and referencers. Duplicate an
  appropriate native template into an owned destination when that is the chosen
  design. Keep the original native event/MVVM binding unless changing it is the
  actual task.
- Save only the changed, owned asset packages. Avoid blanket save-all or map
  reloads as incidental parts of widget authoring. Use the project's scoped
  recipe runner and its existing in-flight operation ownership.
- Read reflected binding IDs with
  `binding.get_editor_property('binding_id').export_text()`; direct
  `.binding_id` was not exposed in the retained native read. Compare native
  Guid identities with `export_text()`, never `str(Guid)`.
  Persist the pre-mutation contract and stage/progress receipt before changing
  fields or bindings; a later assertion can fail after those changes exist.
- For Slate brush `image_size`, mutate the struct returned by the property,
  assign it back, then assign the brush back. Do not assume `unreal.Vector2D`
  matches the returned native struct type. See the exact pattern in the notes.
- Inspect the actual slot type and editor properties before using convenience
  setters. R34's StackBoxSlot exposed padding/alignment properties but no
  `set_padding` method; resume retained partial edits rather than replaying.
- Keep player-specific subscriptions, widget instances, material instances,
  camera leases and presentation state separate. Cancel owned listeners and
  release owned state on hide, replacement and player departure. Use a
  generation guard where a suspended task may outlive its target/menu.

## Read the saved result

After a scoped save, read the asset back through the current native tools.
Check the destination property, field type, binding direction, enabled/compile
flags, conversion object and each saved pin's source/default/status. An empty
outer `SourcePath` is normal for a conversion whose inputs are bound in pins.
Confirm the expected semantic field, not merely `Status=Valid`.

Inspect existing JSON receipts without connecting to an editor:

```text
python scripts/audit_ui_receipts.py path/to/saved-binding-receipt.json
python scripts/audit_ui_receipts.py path/to/binding.json path/to/native-build.json
```

The script writes JSON to stdout only. It supports structured `bindings` rows,
legacy `rows[].pins` exports, native action-property readbacks, native build
results and recipe error receipts. Exit 1 means explicit error evidence; exit 2
means malformed/unsupported input. Warnings identify missing evidence, not a
proven broken widget. It never imports Unreal, runs a recipe or starts a build.

## Preserve native input and retained operations

Use native action widgets to display the player's current binding. Preserve the
exact shipped action and native semantics; do not fake glyphs or promise a
physical key from a semantic mapping. Persona's observed native action is
`/CRD_AIPrompt/Orator/IA_PersonaPushToTalk.IA_PersonaPushToTalk`.

Choose focus/input mode for the intended behavior and verify it live. Native
modal navigation and gameplay Persona recording can conflict. A successful
screen action glyph does not establish a Scene Graph widget's local-player
context, glyph rendering or material animation.

A request timeout is **not cancellation**. Check its named receipt, error
receipt and retained operation handle before retrying. Poll the existing build
or upload; never dispatch a second one just because the socket returned early.
Release transient Python UObject references after an inspection while keeping
only the runner's explicit unfinished async handles. Do not clear peer state.

For Scene Graph prefab editor work, read
[native prefab limitations](references/native-prefab-limitations.md) before
applying entity component APIs. Generic Blueprint ObjectTools resolves a CDO;
a saved empty prefab or valid handle does not prove preview-root authoring.
Inspect the fresh runtime entity/component tree separately: a compiled prefab
constructor can return a hierarchy without its expected meshes or behavior.
The bundled metadata inspector requires an actual editor object returned by an
existing verified tool; it does not resolve numeric editor IDs or edit entities.

## Report evidence separately

State which levels were observed: source authored, native saved/read back,
compiled, cooked, visible, action behavior, and owner acceptance. Test screen
and world UI separately, including approach/leave, camera angle/distance,
selection/confirmation, remapped keyboard/controller input, and actual Persona
record/reply or FaceUI animation when relevant. Native pin validity, a build
with zero errors, and a preview screenshot do not prove those runtime outcomes.

**Known issue (FORT-1175586, Ready for QA):** renaming a Verse field in a UMG widget always fails with "name is already in use", even when the name is free. Pick final field names at creation. Details and an untested delete-and-re-add workaround: `get_skill('uefn-ui')`.

**Known issue (FORT-1178047, Unconfirmed):** awaiting `PlayerInput.GetInputEvents(WeaponPrimary)` activation events can remove the mobile place-build button. Test building on a touch device. Details: `get_skill('uefn-ui')`.

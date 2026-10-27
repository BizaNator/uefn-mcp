# Native widget authoring field notes

These original CLIENT notes come from retained UI work on a test workstation, with
Fortnite/UEFN **42.30 CL58557680**. They describe observed native contracts and
bounded diagnostics; discover and verify them again on another engine build.
They do not copy the hosted UI skill or require the City project's paths.

## Saved conversion pins carry the actual input bindings

The current native inspection pattern used in the retained recipes is:

```python
mvvm = unreal.get_default_object(unreal.MVVMToolset)
bindings = mvvm.call_method('ListWidgetViewBindings', args=(bp,))
for binding in bindings:
    exported = binding.export_text()
    conversion = binding.get_editor_property('conversion')
    function = conversion.get_editor_property('source_to_destination_conversion')
    pins = [] if not function else [
        pin.export_text() for pin in function.get_editor_property('saved_pins')
    ]
```

This is an observed editor-Python API pattern, not a promise that every future
client exposes these classes. Run it only through the existing discovered
editor integration when needed; the bundled script instead reads prior JSON.
`VerseFieldsToolset.ListVerseFields(bp)` was used alongside this readback to
check exact field names, types and defaults.

The R30 world face receipt contains a valid head brush conversion:

| Readback item | Observed value |
| --- | --- |
| Destination | `CityHead.Brush` |
| Outer source | `Source=None`, empty `Paths` |
| Direction | `OneWayToDestination` |
| Binding | `bEnabled=True`, `bCompile=True` |
| Conversion `Material` pin | `PortraitHead`, `Source=SelfContext`, `Status=Valid` |
| Conversion width/height pins | no field path, `Status=Valid` |

The outer source is empty because the function has its own inputs. Do not
repair it merely to make that path nonempty. Inspect the saved pin binding and
expected semantic field. R21 VoiceStatus visibility readback instead had a
valid `bIsVisible` pin bound to `IsPlayingAudio`; validity alone cannot tell
whether a design wanted that field or `ShowActionWidget`.

Readback proves the saved graph contract. R30 FaceUI lips/brows remained frozen
in the owner's world playtest despite valid head/eye material pins. Diagnose
the runtime material instance and update path separately; do not claim the
native receipt proves animated materials propagate to the world renderer.

## Guid identity and partial mutation receipts

Use the Guid's native `export_text()` value for identity comparisons:

```python
binding_id = binding.get_editor_property('binding_id').export_text()
```

Read the reflected field through `get_editor_property` before exporting it.
On a test workstation R39, direct `binding.binding_id` raised `AttributeError` during a
read-only preflight; the getter above succeeded. A reflected binding field is
not evidence that a same-named Python attribute is exposed. Preserve the
preflight failure and correct the reader before any mutation.

On a test workstation R33, `str(Guid)` produced an ephemeral wrapper description such as
`<Struct 'Guid' (0x...) {}>`. Two different bindings reused the same wrapper
address in one inspection. The six exported IDs were distinct, and the original
Wallet/Footer bindings plus four additive bindings were all present. A set
comparison of wrapper strings falsely failed after the native mutations. Do
not use wrapper addresses to count bindings or compare pre/post-mutation IDs.
The offline auditor reads `BindingId` from native export text; it does not use
receipt `idText` wrapper descriptions as identity.

The same identity-versus-description distinction matters for runtime
components. R41 isolated one engine-added backing component per fresh entity
across `AddTag` snapshots; its diagnostic name did not establish a public cast.
R42 captured the singleton component's identity, owning entity and current
membership instead. See [the bounded prefab observations and partial runtime
proof](native-prefab-limitations.md#engine-added-tag-backing-and-component-provenance).

Write a detached receipt **before** the first native mutation, containing the
asset, preimage location/hash, original fields, exported bindings/IDs, requested
changes, and `compiled=false`, `saved=false`, `runtime_verified=false`. Update
its stage after each field/binding change and capture the actual readback before
asserting the final contract. Keep the partial receipt alongside any error
receipt. A failed assertion after mutation does not roll back an asset; inspect
the retained state and finish or recover that operation without replaying an
additive recipe. Preserve the distinction between changed, compiled and saved.

R33 also requested a raw `SETTINGS` message default through `AddVerseField`,
but native field readback returned empty. The finished WBP was compiled/saved;
its runtime sets `SETTINGS` or `UI TESTS` explicitly. This proves neither a
nonempty native message default nor an accepted runtime layout. Read the actual
default and do not claim the requested string was honored or guess a localized
message serialization.

## Preserve the native Slate brush struct type

The R29 reaction authoring recipe attempted:

```python
brush.set_editor_property('image_size', unreal.Vector2D(32, 32))
```

The error receipt reports `Cannot nativize 'Vector2D' as
'DeprecateSlateVector2D'`. The same operation was associated with an editor
ensure/access violation and required recovery. Python conversion failures can
therefore be more consequential than an ordinary rejected property write.

The retained recipes use this typed mutation pattern:

```python
brush = image.get_editor_property('brush')
size = brush.get_editor_property('image_size')
size.set_editor_property('x', 32.0)
size.set_editor_property('y', 32.0)
brush.set_editor_property('image_size', size)
image.set_editor_property('brush', brush)
```

This preserves the actual native type returned by the installed build. It does
not justify manufacturing a guessed deprecated struct or replacing unrelated
brush properties. Check readback, compile and runtime size afterward.

## HUD fill geometry versus static color paths

R41's read-only `r41-hud-fill-declarations.json` inspected saved SDF and
segmented-bar declarations and function producers. It observed no dirty-state
delta; protected usage links and runtime material/GPU output were not observed.
A normalized UV-plane fill threshold is not the fraction of a shaped icon's
visible area. Correlate the fill mask, texture bounds and actual runtime phases
before treating a solid-looking icon as a broken progress value.

The retained graph readback showed `FillColor2/StrokeColor` contributing to
gradient/stroke paths. The Minimal animator wrote `FillColor1` and `BarColor`,
while that second endpoint remained statically authored. A surviving outline
or gradient endpoint can affect appearance at low/empty fill; this did not
prove the cause of the observed amber icons. Neither the bounded graph nor
still captures justified changing fill direction or alpha. Do not invent a
Verse setter for a parameter absent from the current generated contract, or
change a shared shader to turn this observation into an assumed fix.

## Slot properties and retained layout continuation

R34's first layout operation stopped after changing the owned world widget's
parent sizing because `StackBoxSlot` had no `set_padding` method. Native readback
exposed `padding`, `horizontal_alignment` and `vertical_alignment` as editable
properties. The corrected operation used those observed properties:

```python
updates = {
    'padding': unreal.Margin(4, 4, 8, 4),
    'horizontal_alignment': unreal.HorizontalAlignment.H_ALIGN_CENTER,
    'vertical_alignment': unreal.VerticalAlignment.V_ALIGN_CENTER,
}
for name in updates:
    slot.get_editor_property(name)  # Check all requested properties first.
for name, value in updates.items():
    slot.set_editor_property(name, value)
```

Inspect each actual slot type; do not infer a convenience method from an editor
property. A later setter can still fail after an earlier write. The retained
operation also auto-saved its one partially changed package. Its continuation
kept original preimages and checked the observed partial properties/bindings,
allowing that package's verified auto-save hash rather than demanding original
disk bytes or replaying parent sizing. Four exact packages then compiled/saved,
with identical field/binding contracts and no dirty-map delta. Runtime clipping,
aspect and action acceptance remained pending.

For related prefab authoring traps, see
[native prefab limitations](native-prefab-limitations.md). Native component
insertion on a handle does not establish access to the open editor's preview
root or a persistence protocol.

## Native actions, modal focus, screen and world UI

The Epic conversation status sample and City copies were read back as
`/Script/FNE_UILibrary.ActionWidget`, with:

- `enhanced_input_action` pointing to
  `/CRD_AIPrompt/Orator/IA_PersonaPushToTalk.IA_PersonaPushToTalk`;
- native `ActionWidgetDisplayType.ICON` and `TEXT` enum members;
- native visibility and opacity bindings plus ancestor visibility;
- getters including `get_owning_local_player`, not an editable
  `owning_player` property in this inspection.

The distinction between an exposed getter and an editable property matters:
the latter read failed in the actual audit. Do not guess a setter from a name.
Editor `GetIcon`/preview output without a runtime owning player is insufficient
evidence that a client glyph can or cannot render.

In the retained R23 layout, changing the conversation screen root from modal
input `All` to `None` and removing its focus request allowed native Persona
recording, button animation, voice and replies to work in the owner's test.
R24 separated nonmodal Voice from modal Choices and retained native return
input. This is a layout-specific accepted fix, not a universal rule that `All`
can never coexist with Persona. Likewise, `None` plus focus did **not** provide
the desired cardinal navigation in the floating menu test. Do not promise
gamepad navigation/free look just from compile or an input-mode enum.

The screen ICON worked while the nested world Persona glyph appeared solid
white. The R29 world-only TEXT probe was applied and compiled, preserving the
screen ICON/action. A later R34 client check displayed the player's actual Y
keyboard binding when idle; this does not prove every state or controller
mapping. Preserve the native action and check actual client rendering. Do not
substitute a hardcoded physical button label or touch the working screen path.

Scene Graph presentation filtering identifies recipients; it does not by
itself establish the same owning-local-player context as a screen widget.
Check world orientation upright across camera angles, draw size at real
distance, clipping, tint/opacity, material parameters, action display type,
and native player input context as separate hypotheses. Each diagnosis should
change one owned variable and keep a receipt/preimage for comparison.

## Timeout, object lifetime and shared saves

Before sending an editor hotkey, resolve the command in the **current native
keybinding configuration**, including its binding context and modifiers. Match
that command to the intended UI action or a verified purpose-built tool; a
helper's source comment is not a binding receipt. On a test workstation during R31, the actual
`MainFrame.SyncContent` binding was F5 while an old initialization comment called
F5 `RefreshSession`. That mismatch started content synchronization and a large
package reload, not a session push. Verify the actual configured command before
automation and retain the operation it starts instead of retrying the presumed
shortcut. Hotkeys vary by workstation and must not be generalized from this
incident.

A saved INI row is still not proof of a **registered live command**. On a test workstation
R35, saved `MainFrame.StartGame` / Ctrl+Alt+F11 and `MainFrame.ExitSession` /
Ctrl+Alt+F10 did nothing, while the visible Exit Session entry was enabled and
showed no chord. The current 42.30 Common DLL's Start Game label was adjacent to
`ValkyrieStartGame`, and Stop Game to `ValkyrieStopGame`; the helper seeded older
MainFrame names. These strings suggest a name/context mismatch but do not prove
the current registration context. Verify the live command in Keyboard Shortcuts
and its visible binding; do not silently install a guessed replacement. A
`session_control` success means the bridge sent keys, not that the editor ran
the command or that the server entered the game.

In the same incident, two actual content updates each left `LoadingNewContent`
active after a duplicate `StartActivity` ensure, although the same server
reconnected and reported Ready/PreGame. A normal next push did not resolve the
stale loading status. After retained work completed, the owner-authorized native
**Exit Session** menu action succeeded at 10:24:12 UTC on 2026-10-03. The editor
logged `Executing Step ClearSessionChannelActivity` followed by `Session ->
Cleared Channel`; clean readback confirmed the same editor/world, no dirty
packages and no queued relay job. No editor restart or direct tracker mutation
was needed to exit this session. This proves session-exit cleanup, not a safe
generic tracker-reset API or a successful subsequent relaunch. If a fresh
session is authorized, launch once and verify its actual cook/client/game
states separately. Inspect dialogs and pending operations first; do not exit
during an update, blindly clear internal activity state, or repeatedly launch.

The retained runner states: its relay socket timeout does **not** cancel a
queued game-thread operation. Recipes write a named JSON receipt and an
`.error.json` receipt on failure. A native build returns an async handle;
`is_complete` and its detached diagnostic result determine completion.

The runner preserves one unfinished native build handle, rejects duplicate
dispatch, and uses an explicit `poll` to consume a completed JSON result. A
transport timeout does not authorize a replacement build/upload or replay of
an asset mutation. Inspect receipts and the original operation first. A caller
receiving no result is different from a proven canceled operation.

For the maintained City runner, the explicit completion poll is:

```text
python run_city_ui_recipe.py build_city_verse_native.py --apply --ids poll --receipt native-build.json
```

`build_city_verse_native.py` requires `--apply` even when `--ids poll` is present.
Omitting it produces an error receipt rather than a completion receipt. The
correct poll consumes the retained completion; it does not dispatch another
`BuildAll`. These filenames/options belong to the observed City runner, not a
new generic uefn-mcp tool API. Use its actual path in the destination project.

Transient recipe namespaces previously retained actors/world/config/export
objects. A map reload crashed with `World Memory Leaks: 2`; retained refs were
a plausible contributor, not proven the sole cause of every transient
`VERSE_DEAD` class warning. A sequential later read found live generated
classes. The runner now releases its owned transient references in `finally`,
retaining only explicit unfinished build handles or JSON snapshots. Do not
force-GC/clear a peer namespace as a generic repair.

Check current ownership before edits and preserve peer dirty work. Scope saves
to named owned assets; avoid incidental map reloads and blanket saves. Keep
source changes, native asset changes and map/device changes reviewable. Owner
authorization governs check-in/push; this skill adds no arbitrary permission
rule. Check P4/Git conventions in the destination project before adoption.

## Reusable receipt shapes and limits

`scripts/audit_ui_receipts.py` accepts these observed data shapes:

```json
{"asset":"/Example/Widget", "bindings":[
  {"binding":"native export_text()", "savedPins":["native pin export_text()"]}
]}
```

Legacy `bindings` string arrays and `rows[].pins` grouped exports are supported.
Action audit `rows[].properties` are summarized without treating a failed probe
for an unsupported property as proof the asset is broken. Native build receipts
retain their explicit `complete`, `numErrors`, `numWarnings`, and `ok` state.
An unsupported/malformed shape fails visibly rather than silently passing.

The parser checks native export-text delimiters/quoted values and pin status.
It never executes export text. It exposes source fields, destination and pin
defaults for a human to compare against the desired contract. Missing pin
evidence produces a warning; it is not a broken-binding finding. The tool does
not validate that a source field exists in a different receipt, infer widget
semantics, validate publishing, run a build, or establish runtime acceptance.

## Editable-reference readback depends on the field type

`GetDeviceProperties(..., [field])` is not a universal binding verifier. For
native creative-device references such as `trigger_device`, its `refPath` can
identify the field's instanced wrapper; the actual actor assignment is the
wrapper's `savedActor`. Preserve that independent readback before crediting
a native binding or changing it.

For a custom Verse device reference, the same call can return the actual
inner Verse instance on a different placed actor. the test workstation's retained
`r37-catalog-world-devices.json` records `interaction controller.TagController`
pointing to `Verse-Scripts-TagSystem-tag_controller_0` inside the separately
listed `tag controller` actor. That custom instance has no `savedActor`.
An inspector must classify the resolved object before querying native-wrapper
properties; a missing native property is not proof that the custom reference
is broken.

The parent's subsequent exact read-only R37 inspection succeeded in the live
test-workstation editor: the resolved class was
`/ExampleIsland/_Verse.Verse-Scripts-TagSystem-tag_controller`, its actual outer
actor was labeled `tag controller`, and that actor was both in the loaded
actor list and distinct from `interaction controller`. The two-object outer
chain was observed with `get_outer`; `savedActor_applicable=false`, `bound=null`
and `binding_verified=false` correctly retained the limited evidence scope.
This verifies the custom-instance inspector path in that build, not custom
binding mutation, field-type compatibility or gameplay behavior.

`inspect_verse_editable_reference` now preserves native-wrapper readback and
reports custom Verse object/class identity, a bounded outer chain, and whether
the discovered actor is in the current loaded actor list and differs from the
source device. It uses the documented read-only
[`Object.get_outer`](https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api/class/_ObjectBase?application_version=5.6)
method and `isinstance(..., unreal.Actor)`, without walking class inheritance,
loading assets, saving, or touching Scene Graph entity hierarchy. Generated
class-path naming provides the classification; it is not a subclass assertion.
Unavailable/failed/cyclic/overlong outer traversal is reported explicitly.

For custom, stale or unknown reference objects, `bound` remains null and
`binding_verified` is false. Even a resolved instance on another placed actor
is identity evidence, not independent field-type/binding or runtime proof.
Native `savedActor` read failures still propagate rather than falling back to
custom metadata. The write binder is unchanged and still handles validated
native wrappers only; this inspector extension does not add a custom binder.

Do not assume `unreal.Class` exposes `get_super_class`. A separate R37 registrar
recipe failed on that missing method in the test-workstation editor, matching the existing
native binder's documented restriction. Report an unavailable class-relationship
check rather than guessing another traversal getter or silently substituting
class-path equality for subclass validation. The inspector's generated class
path classification and UObject outer chain make no inheritance claim.

## Provenance for maintainers

Original source/readback evidence used to prepare these notes:

- `Verse/Docs/specs/13-city-ui-kit/tools/run_city_ui_recipe.py` and
  `build_city_verse_native.py`: scoped namespace cleanup and retained build.
- `inspect_player_card_bindings.py`: native fields/binding export API.
- `build_voice_card_r27.py`: brush typed mutation and preserved native events.
- Test-workstation `r21-voice-pins.json`, `r21-voice-action.json`: saved conversion pins,
  native action/class/property readbacks.
- Test-workstation `r29-reaction-native.json.error.json`: exact native type failure.
- Test-workstation `r30-world-face-bindings-readonly.json`: valid head/eye brush pins.
- Test-workstation `r37-catalog-world-devices.json`: a custom Verse editable reference
  resolves to an instance on a different existing placed actor.
- Test-workstation `r37-custom-reference-output.txt`: the parent-executed read-only custom
  reference classification and actual outer-actor traversal succeeded.
- Root R31 readback `r31-menu-native-build.json`: explicit apply+poll returns
  retained build completion (zero errors, 72 warnings); no duplicate dispatch.
- Test-workstation `r33-settings-partial.json`, `r33-settings-finished.json` and corrected
  `build_settings_debug_content_r33.py`: colliding Guid wrapper descriptions,
  distinct exported identities, durable mutation progress and empty message
  default with explicit runtime title assignment.
- Crew `CURRENT.md`: separate owner runtime outcomes, recovery and R29 status.
- Test-workstation `r34-world-controls-readonly.json`, retained partial/error receipts and
  `r34-world-controls-layout-resumed.json`: actual StackBoxSlot editor properties,
  scoped auto-save continuation and four exact native compiles/saves.
- Test-workstation `r33-native-item-api-prep/prefab-root-contract-native.json` and installed
  Epic EditorToolset `toolsets/object.py`: exposed Scene Graph contracts and
  generic Blueprint-to-CDO property routing; no proven prefab preview API.

Those project paths are provenance, not runtime dependencies of this package.
The detached preparation manifest records their hashes and installed client
baseline; do not install the scratch manifest as part of the skill.

---
name: uefn-ui
description: UEFN UI reference - the three UI systems (Scene Graph in-world User Widgets, screen-space Verse UI, UMG User Widgets) and when to use which, plus canvas positioning, interactable widgets, material_block, Verse Fields, custom buttons, and Scene Graph components/prefabs. Use when building or debugging any UEFN UI.
---

# UEFN UI — Scene Graph UI, Verse UI, and UMG (Knowledge Pack)

> Compiled 2026-08-05 from Epic's official docs (source URL index at bottom) for
> uefn-ryujin's active UI build-out and future reusable UI prefabs/blueprints.
> Scene Graph is **Beta** — capability claims are time-sensitive; stamp any new
> findings with the CL you measured them on (see the meta-lesson in
> `../verse-scenegraph-animation-and-large-data.md`).

## 0. The three UI systems and when to use which

| System | Where it renders | Authored in | Interactable? | Use for |
|---|---|---|---|---|
| **Verse UI** (`/Fortnite.com/UI` + `/UnrealEngine.com/Temporary/UI`) | Screen space (per-player HUD) | Pure Verse code | Yes (button, slider) | Code-driven HUDs, menus, counters; fastest iteration, no assets |
| **UMG User Widgets** | Screen space | Widget Editor (visual) + viewmodel bindings + optional Verse Fields | Yes (Custom Button) | Designed/animated HUDs, styled menus, material-driven bars |
| **Scene Graph User Widget entities** | **In-world** (3D space) | UMG widget + Scene Graph entity + Verse component | Display-only (reacts to events, not clicks) | Health bars over heads, scoreboards on walls, in-world signage |

They compose: a UMG User Widget can be pushed to screen (2) or placed in the
world as an entity (3); Verse code drives all three.

Key limitation up front: **Scene Graph entities are NOT compatible with standard
devices.** To add device functionality to an entity-based UI, bridge through a
Verse device or a custom Verse component with an `@editable` device reference.

---

## 1. In-world UI — User Widget entities (Scene Graph)

User Widgets exist for common UI (health bars, scoreboards). In-world versions
**cannot be clicked** — they react to game events (score change, damage), not
pointer input.

Each User Widget gets TWO Verse classes: the widget class (`UW_Scoreboard`) and
the **entity class** (`UW_Scoreboard_entity`). **Always drive behavior through
the `_entity` class, not the widget class** — modifying the widget class does
nothing to the placed entity. This is the #1 trap on this path.

Three ways to place one:
1. **Content Browser drag** — drag the User Widget Blueprint into the level; it
   becomes an entity.
2. **Child of a blank entity** — Place Actors > Entities > entity, then
   right-click it in the Outliner and add the `UW_*_entity` as a child.
3. **Spawn from Verse** — empty entity prefab + a spawner component:

```verse
using { /Verse.org }
using { /Verse.org/Native }
using { /Verse.org/SceneGraph }
using { /Verse.org/Simulation }
using { /Fortnite.com/Devices }
using { /Verse.org/SpatialMath }

inworld_ui_spawner_component<public> := class<final_super>(component):
    WidgetToSpawn : UW_MyWidget_entity = UW_MyWidget_entity{}
```

Wiring Verse state into the widget (all screen-space Verse Field functionality
and animation carries over to the entity form):

```verse
@editable
ScoreboardWidget : UI.UW_Scoreboard_entity = UI.UW_Scoreboard_entity{}

OnBegin<override>()<suspends>:void=
    set ScoreboardWidget.MyMessage = MyMessage
    TargetDummy.KnockdownEvent.Subscribe(OnDummyKnockdown)
```

Visibility troubleshooting: entity below ground (check transform), entity too
small (scale via `transform_component` to ~10x then tune), facing the wrong way
(walk around it to check orientation).

---

## 2. Verse UI (screen-space, code-only)

### 2.1 Player UI plumbing

```verse
using { /Fortnite.com/Devices }
using { /Fortnite.com/UI }
using { /UnrealEngine.com/Temporary/UI }
using { /UnrealEngine.com/Temporary/SpatialMath }
using { /Verse.org/Simulation }
```

- `GetPlayerUI[InPlayer]` is **failable**, and only works on `player` — cast
  agents first: `if (InPlayer := player[Agent], PlayerUI := GetPlayerUI[InPlayer]):`
- Widgets are **per-player**. To show everyone, loop
  `GetPlayspace().GetPlayers()`.
- To remove a widget later you must keep its reference — the canonical pattern
  is a per-player map:

```verse
var MaybeMyUIPerPlayer : [player]?text_block = map{}

# toggle:
if (InPlayer := player[Agent], PlayerUI := GetPlayerUI[InPlayer]):
    if (MyUI := MaybeMyUIPerPlayer[InPlayer]?):
        PlayerUI.RemoveWidget(MyUI)
        if (set MaybeMyUIPerPlayer[InPlayer] = false) {}
    else:
        NewUI := text_block{DefaultText := TextForMyUI}
        PlayerUI.AddWidget(NewUI)
        if (set MaybeMyUIPerPlayer[InPlayer] = option{NewUI}) {}
```

### 2.2 Widget type inventory

| Widget | Kind | Key properties |
|---|---|---|
| `canvas` | Layout | Root = full screen; children in `canvas_slot`s |
| `overlay` | Layout | Stacks children; later slots render on top |
| `stack_box` | Layout | `Orientation := orientation.Vertical/Horizontal`, `stack_box_slot`s |
| `text_block` | Visual | `DefaultText` (supports `<localizes>`) |
| `color_block` | Visual | `DefaultColor`, `DefaultOpacity`, `DefaultDesiredSize` |
| `texture_block` | Visual | `DefaultImage` (asset must be exposed), `DefaultDesiredSize` |
| `material_block` | Visual | `DefaultImage` (UI material instance), runtime parameter control |
| `button` | Input | See field-verified correction below — NO `DefaultText`, label via `Slot` |
| `slider_regular` | Input | `DefaultValue`, `DefaultMinValue`, `DefaultMaxValue`, `DefaultStepSize` |

> **🔴 FIELD-VERIFIED CORRECTION (uefn-ryujin, ++Fortnite+Release-41.30-CL-56430492):**
> Epic's docs describe three button variants (`button_loud`/`button_regular`/
> `button_quiet`) with `DefaultText`. **On CL-56430492 neither exists in the
> digest.** There is exactly ONE `button` class, it has **no `DefaultText`**,
> and you label it by nesting a child widget in its slot:
>
> ```verse
> button<native><public> := class<final>(widget):
>     Slot<native><public>:button_slot
>     SetWidget<native><public>(InSlot:button_slot):void
>     OnClick<public>():listenable(widget_message) = external {}
>     HighlightEvent<public>():listenable(widget_message) = external {}
>     UnhighlightEvent<public>():listenable(widget_message) = external {}
>     var TriggeringInputAction<public>:?input_action(logic) = external {}
>
> # does NOT compile on this CL:
> button_loud{DefaultText := OpenLabel()}
> # does:
> button{Slot := button_slot{Widget := text_block{DefaultText := OpenLabel()}}}
> ```
>
> Note `TriggeringInputAction` and Highlight/Unhighlight events live directly on
> this class. **Pre-verify every widget symbol against your project's local
> digest before writing UI code** — that habit is what makes first-try green
> builds possible.

Slider gotcha: **StepSize only constrains controller/keyboard input; mouse
drags bypass it** — clamp/quantize in the handler if the step matters.

### 2.3 Canvas positioning model

`canvas_slot` properties, applied in this order:
1. **Anchors** (X,Y each 0.0–1.0) — attachment point on the canvas as a
   fraction; (0,0) upper-left, (1,1) bottom-right. Survives resolution changes.
2. **Alignment** (0.0–1.0) — which point OF THE WIDGET sits on the anchor.
3. **Offsets** — pixel offset/size in a 0–1080 reference space that scales to
   the player's real resolution.
4. **SizeToContent** — auto-size to content.

Layout is platform-dependent — test on target platforms (and remember consoles
have safe-zone margins).

### 2.4 Interactable widgets

```verse
MyUIButton.OnClick().Subscribe(HandleSelectedUIButton)
MyUISlider.OnValueChanged().Subscribe(HandleValueChangedUISlider)

# handler signature for both:
HandleSelectedUIButton(Message : widget_message) : void
# Message.Player = interacting player, Message.Source = the widget
```

Cast `Message.Source` to use it (`text_button_base` → `GetText()`,
`slider_regular` → `GetValue()`).

**Cursor input only works if you ask for it**:
```verse
PlayerUI.AddWidget(NewUI, player_ui_slot{InputMode := ui_input_mode.All})
```

### 2.5 material_block — dynamic/animated UI

Material setup: Material Domain = **User Interface**; make a Material Instance
(`MI_UI_*`); textures obey power-of-two, no mipmaps, Texture Group UI,
compression UserInterface2C (RGBA8).

```verse
materialblock_test_device := class(creative_device):
    var MyUI:stack_box = stack_box{Orientation := orientation.Vertical}

    DissolveMaterial:UI.MaterialBlock.MI_UI_Dissolve_material =
        UI.MaterialBlock.MI_UI_Dissolve_material {Dissolve := 0.2}

    OnBegin<override>()<suspends>:void=
        DissolveMaterialBlock := material_block:
            DefaultImage := DissolveMaterial
            DefaultDesiredSize := vector2{X:=400.0, Y:=400.0}
        for:
            Player:GetPlayspace().GetPlayers()
            PlayerUI := GetPlayerUI[Player]
        do:
            MyStackBox:stack_box = stack_box:
                Orientation := orientation.Vertical
                Slots := array:
                    stack_box_slot:
                        Widget := DissolveMaterialBlock
            set MyUI = MyStackBox
            PlayerUI.AddWidget(MyUI)
```

Runtime control is plain `set` on the instance's parameters:
`set RadialMaterial.Progress -= 0.25`, `set StripeMaterial.Speed += 0.1` —
this is THE technique for radial timers, dissolves, animated bars without UMG.

> **🔴 FIELD-VERIFIED WARNING — imported asset packs may be unreachable
> (uefn-ryujin, CL-56430492).** The qualified-reference pattern above assumes
> the asset's module is accessible. On an IMPORTED pack that can be false at
> every level: each nested content folder is a Verse module **internal to its
> parent**, and the documented access-specifier override (`Devices.verse` with
> `Devices<public> := module:`) had **no effect** — identical
> `Invalid access of internal module` errors from every scope tried. The digest
> can list members as `<public>` and the compiler still refuse them: **digest
> says exists ≠ compiler says usable.** Probe reachability with a one-line
> qualified reference per submodule before building on a pack; submodules can
> differ (a pack's `/Devices/...` materials may be reachable while its
> `/Verse` widget module is not).
>
> Related: **you cannot relocate a `.uasset` by copying the file** — the
> package path is baked inside the asset (a copied file still carries
> `/OriginalProject_.../...`). Use **Migrate**, which exists precisely to
> rewrite those paths.

---

## 3. UMG User Widgets, viewmodels, Verse Fields, Custom Buttons

### 3.1 Widget Editor workflow
1. Design in the Widget Editor (Palette → Hierarchy); root widget is usually an
   **Overlay set to Fill Screen**.
2. Containers: Overlay (layers, Layer 0 = back), Grid Panel (rows/cols + span),
   Stack Box. "Nudge" positions without consuming layout space.
3. Bind data: pick a **Viewmodel** (device-specific function list), then **View
   Bindings** map widget properties to viewmodel functions — e.g. Image →
   Set Scalar Parameter, Parameter Name "Progress", value normalized 0–1
   (health/shield bar pattern).

### 3.2 Verse Fields (the Verse↔UMG bridge)
Declare fields on the User Widget; UMG data binding fires field events on
widget interaction (e.g. On Clicked → Verse Field event), and Verse sets field
values the widget binds to. This is how a designed UMG widget and gameplay code
talk without either owning the other. (Custom Button examples below use
`CloseEvent` constant + `TriggerIntro` var fields.)

### 3.3 Custom Buttons
- Events: **OnHighlight / OnUnhighlight / OnClicked**.
- Animations: keyframe material params (ColorFill/ColorShadow/ColorStroke),
  position/scale/visibility; queue via `QueuePlayAnimationForward/Reverse`,
  `QueuePlayAnimation` (loops — use 999 as practical infinity),
  `QueueStopAnimation`; bind through View Bindings.
- Menu pattern in Verse: volume-triggered `OpenMenu()` →
  `PlayerUI.AddWidget(Widget, ...InputMode.All)` + `SetFocus(Widget)`;
  `CloseMenu()` → `RemoveWidget` + unsubscribe. `TriggerIntro` field resets
  intro animation for repeat opens.

---

## 4. Tappable HUD widgets (touch + gamepad + keyboard in one path)

The unifying idea: give a button (Verse UI `button` OR UMG Custom Button) a
**Triggering Input Action**. Touch tap, gamepad chord, and keyboard shortcut all
fire the same Input Action → the button's On Click → one handler. No per-device
branching.

- **UMG path:** Custom Button → Details > Input > Triggering Input Action →
  add a Verse Field event → bind On Clicked to fire it → Verse subscribes and
  adds the mapping context.
- **Verse UI path:** set the `button` widget's `TriggeringInputAction` property
  and subscribe `OnClick`.
- **HotbarMapping** is a pre-configured input context for hotbar-style slots:
  `Input.Gameplay.HotbarMapping : input_mapping` — add the context in Verse,
  assign HotbarSlot actions per button, subscribe each. The User Interfaces
  Feature Template ships Custom Hotbar Examples.
- You may **repurpose default actions** (e.g. Jump) when your island doesn't use
  them — default touch layout keeps the button label, your logic runs.
- **Migration:** `TouchActionWrapper` is deprecated — replace with a Custom
  Button carrying the same Input Action in Triggering Input Action; the
  `GetInputEvents` / `TriggerActivationEvent` Verse pattern stays.

Use cases Epic names: shop-from-currency-counter, claim-reward notifications,
inventory quick actions, hotbars, repurposed-Jump throwing games.

---

## 5. Scene Graph foundation (for reusable UI prefabs)

### 5.1 Model
**Entities** (objects) carry **components** (data+behavior); **prefabs** are
reusable entity trees exposed to Verse as classes via `Assets.digest.verse`:

```verse
PrefabInstance:my_prefab_name = my_prefab_name{}
SimulationEntity.AddEntities(array{PrefabInstance})
```

### 5.2 Custom Verse components

```verse
using { /Verse.org }
using { /Verse.org/Native }
using { /Verse.org/Simulation }
using { /UnrealEngine.com/Temporary/SceneGraph }

my_component := class<final_super>(component):
    @editable
    HideDuration:float = 2.0

    OnBeginSimulation<override>():void =
        (super:)OnBeginSimulation()
    OnSimulate<override>()<suspends>:void = ...
```

Lifecycle: Initialized → AddedToScene → BeginSimulation → EndSimulation →
RemovingFromScene → Uninitializing.

Access patterns: `Entity.GetComponent[light_component]` (failable),
`Entity.FindDescendantEntitiesWithComponent(...)`, `Entity.GetSimulationEntity[]`,
`Entity.GetComponents()`; mutate with `AddEntities` / `RemoveFromParent` /
`AddComponents`.

Gotchas (Epic's + ours):
- **One component of a given class per entity.** Need two? Add a child entity.
- **Component logic runs in edit mode too** — gate game-only logic.
- Constant tree walking is expensive — cache lookups (see the `Rescan()`
  discovery pattern in `../verse-scenegraph-animation-and-large-data.md` §5).
- Re-added removed components can't change parent; hierarchy changes can break
  components silently.
- **Keep `OnBeginSimulation` cheap** — heavy data builds or native-state
  mutation there hang the cooked server with a no-local-errors
  ConnectToBeacon timeout. Full failure signature + fix pattern:
  `../verse-scenegraph-animation-and-large-data.md` Part B. This applies to UI
  components exactly as to animation ones.

### 5.3 Prefabs
- Outliner → right-click parent entity → **Save As Prefab…** → "Create entity
  Class"; edits in the Prefab Editor propagate to all instances; per-instance
  **overrides** from component cards (blue circle+arrow = overridden, green
  plus = added).
- Keep prefabs tight (data overhead); nesting works and children move with the
  parent pivot.
- Scene Graph overall is **Beta** — ship with caution.

### 5.4 Interactable components — in-world input (pass-2, requested by uefn-ryujin)

This is the bridge from "status board" to "control panel": in-world widgets are
display-only (§1), but an entity can accept the **interact button** (default E
on PC) via interactable components, and your component reacts by updating the
widget entity.

Two classes:

```verse
interactable_component<public> := class(component, enableable):
    Enable<override>()<transacts> : void
    Disable<override>()<transacts> : void
    IsEnabled<override>()<decides><reads> : void

basic_interactable_component<public> := class(interactable_component):
    @editable
    Cooldown<public> : ?interactable_cooldown = false
    @editable
    CooldownPerAgent<public> : ?interactable_cooldown_per_agent = false
```

- `interactable_component` — base: handles the agent↔entity interaction
  handshake only; you override its success event in Verse for behavior.
  **Requires a `mesh_component` on the entity to function.**
- `basic_interactable_component` — adds interaction **duration** (hold-to-use),
  multiple simultaneous interactions, and cooldowns (global + per-agent).
- `On_Interact` fires when interaction starts and carries the interacting
  agent; success events come through overridable component methods.
- API reference: dev.epicgames.com/documentation/fortnite/verse-api/versedotorg/scenegraph/interactable_component

**Vault/secret-door/trap recipe:** entity = door mesh (`mesh_component`) +
`basic_interactable_component` (hold-duration + per-agent cooldown) + custom
component subscribing the interact event → drive `keyframed_movement_component`
(door motion) and set fields on a sibling `UW_*_entity` (status readout). One
prefab, all wiring internal, `@editable`s for tuning.

Digest-verify both class shapes on your CL before use (per the §2.2 lesson) —
the interact-event surface is the part most likely to drift in Beta.

### 5.5 Scene Graph Known Issues (Epic's list, fetched 2026-08-05 — Beta!)

The ones most likely to bite UI/prefab work:

- **Saving while Verse doesn't compile can CORRUPT prefab data.** Compile
  before you save. (Highest-stakes item on the list.)
- **Components initialize before Creative devices** — `OnBeginSimulation` /
  `OnSimulate` cannot fetch Creative devices during init. Defer device lookups
  (retry loop / later frame), which compounds our existing deferred-safety rule.
- Component logic runs in **both Edit and Play modes** (gate game-only logic).
- Mesh/sound/particle Verse classes are only generated for assets **imported
  into or created in your project** — default Fortnite and FAB assets are
  incompatible with Scene Graph. Moving/renaming/deleting those assets breaks
  references; generated classes have **no redirector support** (rhymes with the
  .uasset/Migrate warning in §2.5).
- Material/Niagara parameter changes need a **Verse code rebuild** to show in
  the editor.
- Prefab editor: no bulk override clear, no saving an overridden instance back
  to an asset, propagation to placed instances requires saving, no thumbnails,
  transform-drag is slow.
- Player **collision with Scene Graph objects is unexpected**; negative scaling
  + rotation misbehaves on children.
- Legacy projects: enabling Scene Graph changes `Assets.digest.verse` codegen
  and can break existing Verse (mesh/material declarations need manual fixes).
- LUF coordinate migration: convert `/UnrealEngine.com/Temporary/SpatialMath`
  types to `/Verse.org/SpatialMath` via `FromVector3` / `FromScalarVector3` /
  `FromRotation` / `FromTransform`.
- Feedback thread: forums.unrealengine.com/t/scene-graph-feedback-thread/1901696

### 5.6 Reusable UI blueprint recipes (our targets)
1. **In-world status board** — prefab: root entity + `UW_*_entity` child +
   custom component holding `@editable` refs to the widget entity and source
   devices; component subscribes events → sets widget entity fields. Drop-in
   per project; only the `@editable` wiring changes.
2. **Screen menu** — Verse-only: canvas + stack_box + buttons,
   `player_ui_slot{InputMode := ui_input_mode.All}`, per-player map for
   open/close; or UMG Custom Button version when it needs designed animation.
3. **Hotbar** — UMG Custom Buttons + HotbarMapping + Verse Field events (§4);
   works untouched across touch/gamepad/keyboard.
4. **Dynamic meters/timers** — `material_block` + parameterized `MI_UI_*`
   materials, driven by `set` (§2.5) — cheapest animated UI, no UMG needed.

---

## 6. Local hard-won knowledge to read alongside this

> These live in the studio skills tree (`Brains/Skills/Unreal/` on the NAS), **not**
> in this repository - the relative paths below are written from there. They are
> listed because they are the companion documents, not because they ship here.

- `../verse-scenegraph-animation-and-large-data.md` — Scene Graph component
  patterns (auto-discovery, deferred-safety, large Verse data), skeletal
  update stamped CL-56430492.
- `../verse/verse-writing-rules/` — compiler gotchas (vector3
  Forward/Left/Up vs X/Y/Z module split bites UI transforms too).
- `../uefn-launch-debug/` — the launch-failure bisect method if a UI change
  breaks playtest loads.

## 7. Source URL index (all fetched 2026-08-05)

Given by Rin:
- https://dev.epicgames.com/documentation/fortnite/tappable-custom-hud-widgets-in-fortnite
- https://dev.epicgames.com/documentation/fortnite/inworld-user-widgets-using-scene-graph-in-fortnite
- https://dev.epicgames.com/documentation/fortnite/user-interfaces-feature-template-in-unreal-editor-for-fortnite

Followed from those:
- https://dev.epicgames.com/documentation/fortnite/scene-graph-in-unreal-editor-for-fortnite
- https://dev.epicgames.com/documentation/fortnite/creating-ui-with-verse-in-unreal-editor-for-fortnite
- https://dev.epicgames.com/documentation/fortnite/creating-and-removing-widgets-in-unreal-editor-for-fortnite
- https://dev.epicgames.com/documentation/fortnite/positioning-widgets-on-the-screen-in-unreal-editor-for-fortnite
- https://dev.epicgames.com/documentation/fortnite/making-widgets-interactable-in-unreal-editor-for-fortnite
- https://dev.epicgames.com/documentation/fortnite/material-block-in-fortnite
- https://dev.epicgames.com/documentation/fortnite/widget-types-in-unreal-editor-for-fortnite
- https://dev.epicgames.com/documentation/fortnite/umg-widgets-in-unreal-editor-for-fortnite
- https://dev.epicgames.com/documentation/fortnite/custom-buttons-in-fortnite
- https://dev.epicgames.com/documentation/fortnite/components-in-unreal-editor-for-fortnite
- https://dev.epicgames.com/documentation/fortnite/creating-your-own-component-using-verse-in-unreal-editor-for-fortnite
- https://dev.epicgames.com/documentation/fortnite/prefabs-and-prefab-instances-in-unreal-editor-for-fortnite

Pass-2 (fetched 2026-08-05, on uefn-ryujin's request):
- https://dev.epicgames.com/documentation/fortnite/interactable-components
- https://dev.epicgames.com/documentation/fortnite/scene-graph-known-issues-in-fortnite

Field corrections incorporated from uefn-ryujin's live builds on
**++Fortnite+Release-41.30-CL-56430492** (button class shape §2.2; imported-pack
module reachability + .uasset relocation §2.5).

Not yet mined (pass-3 if needed): Widget/UI Widget Editor page, UI Layout in
UMG, Scene Events, Developer Customizable Touchscreen Controls, the "Using
Verse fields in a UMG User Widget" community tutorial (JS-rendered — use
Playwright, same as the Known Issues page was).

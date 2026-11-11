# Native Widget Blueprint authoring in UEFN

## Tools
- Epic's MCP (Valkyrie toolsets) on the editor PC, default http://127.0.0.1:8010/mcp:
  - UMGToolSet: CreateWidgetBlueprint, AddWidget, GetWidgets, MoveWidget, WrapWidgets, RemoveWidget,
    CompileWidgetBlueprint.
  - VerseFieldsToolset: AddVerseField, ListVerseFields, BindWidgetPropertyToVerseField (OneWayToDestination),
    EditVerseField.
  - MVVMToolset: ListWidgetViewBindings, AddViewCondition, ListViewConditions, SetConversionFunctionArgument.
  - WidgetAnimationToolset: animations (pulse, rise, intro / outro).
- uefn-mcp `run_editor_python` for Python on the game thread (readback, property sets the toolsets don't expose).
- Hold the build host's heavy lock for any compile / save; post the package list first.

## Build pattern
1. Search for an existing asset with the same purpose. Repair in place if one exists.
2. CreateWidgetBlueprint at the system's UIWidgets folder; set PRIVATE immediately; `p4 reopen` into the numbered CL
   (the editor auto-adds new assets to the default CL).
3. Tree with exact names (the Verse and docs reference them). Root usually an Overlay or CanvasPanel;
   HitTestInvisible for display-only HUD.
4. Verse fields (Public). Message fields take no default in this toolset. Material fields default to a real MI.
5. Bindings:
   - message -> Text.Text, float -> RenderOpacity: no conversion;
   - material -> Image.Brush: `MVVMK2Node_MakeBrushFromSoftMaterial` (donor: WBP_COB_ChoiceButton Background ->
     button_image.Brush);
   - logic -> play an animation: a view condition (donor: WBP_COB_RelationshipCue TriggerRise / CueRise).
6. Glyphs: `/Script/FNE_UILibrary.ActionWidget` (`enhanced_input_action`, DisplayType ICON) inside a SizeBox (28 px works).
   Buttons that must fire an action: native ChoiceAction (UIFrameworkCustomButtonWidget) with `triggering_input_action`.

## Validate and save
- CompileWidgetBlueprint -> BS_UP_TO_DATE; open Compiler Results if it says warnings.
- `FortEditorValidatorSubsystem.is_object_valid(bp, DataValidationUsecase.MANUAL)` -> VALID, 0 / 0.
- Readback: widgets, Verse fields, view bindings, conditions, animations - counts match the contract.
- Designer screenshot before save when layout matters.
- Save ONLY the package(s) you changed; 0 dirty after. Cold check: `EditorLoadingAndSavingUtils.reload_packages`, then
  read back again.
- Ship the `.md` contract beside the WBP in the same CL.

## Gotchas
- A stale DesiredFocus reference breaks validation: clear it with
  `cdo.set_editor_property("desired_focus_widget", unreal.WidgetChild())`.
- A RoundedBox outline needs `use_brush_transparency` set, or the plate renders solid.
- Measure SizeBoxes against the real canvas (e.g. 760 for the toast plate) instead of guessing.
- Verse-side material instances: one per player, created in Verse (e.g. `MI_COBUI_MenuTimer{}`), parameters written each
  update; never recolor a shared material instance.
- Editor dialogs (Custom Material, Save Content, Verse Build Errors) block the game thread; check after every write
  batch and never "Continue" past Verse build or validation errors.
- Editor autosave is not a stop; a dirty package you didn't create is someone else's - leave it.

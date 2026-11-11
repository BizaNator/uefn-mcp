# Verse UI input that publishes

## Actions and mappings
- Publishable UI actions (`/Verse.org/Input/UI`, MenuNavigationMapping): NextTab, PreviousTab, NextPage, PreviousPage,
  Back. InventoryMenuMapping adds Use / Inspect / Drop / Sort. `/Fortnite.com/Input/Character` Reload
  (RangedWeaponMapping) is the City "accept" key; Character.Interact / Move are @experimental (don't ship).
- Keyboard defaults the City uses: Q / E tabs, Z / C pages (LT / RT), R accept, F use, Esc back.
- Mappings are shared: hold them with KEYED holds (`HoldMenuNavMapping(Player, Key)` / `HoldInventoryMenuMapping`), so
  one panel releasing its key never strips a mapping another panel still needs. Never raw AddInputMapping /
  RemoveInputMapping from a panel.
- Native glyph asset paths: `/Game/Input/EnhancedInput/UI/MenuNavigation/IA_UI_*`,
  `/Game/Input/EnhancedInput/UI/InventoryMenu/IA_UI_Use|Inspect|Drop`,
  `/Game/Input/EnhancedInput/FortPlayerController/RangedWeapon/IA_Reload`. Match the glyph to the action Verse
  actually listens to (Reload, not a combined UseOrReload) or a rebind shows the wrong key.

## Menu row steps (shared Utils)
- `menu_step_target` (StepHighlight(Delta), ActivateHighlight), `menu_step_keys{Prev, Next, Activate}`,
  `WatchMenuSteps(Player, Target, Keys, Closed)`: spawn once per screen after the first draw, ended by the screen's stop
  event. It owns no widgets and no mappings.
- The screen keeps the row list and its own focused index; skip disabled rows; wrap.
- Activate must do exactly what the row's click does (one dispatch function used by both).
- DRAW the highlight: on a step, un-draw the row you leave and draw the row you land on, with the same styling the native
  Focus / Blur handlers use (SetHighlighted + focused material; restore disabled / active-tab / normal). Verse SetFocus
  alone shows nothing.

## Repeat guards
- One physical press can arrive 2-3 times (two active mappings carrying the action). Guard each handler:
  `if (Payload(0) = Player, Now - LastAt > MENU_STEP_REPEAT_SECONDS): set LastAt = Now; ...` with one timestamp per
  action (0.12 s; a real second press is never that fast).
- If skips persist after the guard, don't widen it blindly: witness which event moved the page and when (event code +
  centiseconds) and whether a redraw changed the page without a key.

## Touch
- ActionWidget shows the platform's own icon; don't add touch-hide fields unless a playtest shows a wrong glyph.
- Touch players need on-screen buttons for every key action (the virtual pointer / TouchMapping is opt-in per screen;
  add it once and remove only your own add).

## Focus and modes
- A menu root uses `ui_input_mode.All`; HUD overlays use `ui_input_mode.None` (no input, no focus) and a low ZOrder.
- Restore focus deliberately after a redraw (last focused code), else the first enabled row.
- Idle close: one authority (the screen's run loop); timers only display the deadline.

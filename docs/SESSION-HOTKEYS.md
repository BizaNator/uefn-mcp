# Session hotkeys — drive playtests without toolbar clicks

`session_control` (MCP tool) sends editor hotkeys through the CU bridge to run the
session/playtest lifecycle. Hotkeys beat toolbar clicks because the session toolbar
buttons **move and change labels with session state** (Launch Session ↔ Push Changes ↔
Refresh Session; the stop/pause cluster appears only in-game), which made click
coordinates unreliable in practice (2026-07-24 CCA session).

## One-time editor setup

UEFN ships keybinds for only two session commands. Bind the rest once:
**UEFN → Edit → Editor Preferences → Keyboard Shortcuts**, search the command name,
assign the chord:

| Command (search for)            | Chord to assign  | session_control action / tool        |
|---------------------------------|------------------|--------------------------------------|
| Refresh Session                 | F5 *(shipped)*   | `refresh_session`                    |
| Push Verse Only                 | F6 *(shipped)*   | `push_verse_only`                    |
| Push Changes                    | Ctrl+Alt+F7      | `push_changes`                       |
| Teleport Player To Viewport     | Ctrl+Alt+F8      | `teleport_player_to_viewport`        |
| Launch Session                  | Ctrl+Alt+F9      | `launch_session`                     |
| Exit Session                    | Ctrl+Alt+F10     | `exit_session`                       |
| Start Game                      | Ctrl+Alt+F11     | `start_game`                         |
| Stop Game / End Game            | Ctrl+Alt+F12     | `stop_game`                          |

`init_unreal.py` (editor Python startup) and the MCP tool `ensure_editor_keybinds` write these into `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Config\WindowsEditor\EditorKeyBindings.ini`. Idempotent — existing CommandName+BindingContext rows are never overwritten. **The ini is read at editor start**, so bounce UEFN after a first-time write.

`teleport_player_to_viewport` is also its own MCP tool. Frame the camera first (`look_at` / `set_viewport_camera`), then call it to drop the playtest pawn on the viewport. Command id in the editor is `ValkyrieTeleportPlayerViewport` (verified against the 42.10 Common DLL display string `"Teleport Player To Viewport"`). Bound under `ValkyrieFortniteEditorToolbar` plus a `MainFrame` fallback.

Command display names vary slightly by UEFN version — search "session", "game", and
"teleport" in the shortcuts list. Override any chord without code changes via env:

```
UEFN_SESSION_HOTKEYS={"start_game":["ctrl","alt","f11"],"stop_game":["ctrl","alt","f12"]}
```

## Rules of engagement (learned the hard way)

- **The editor must have keyboard focus.** `cu_click` the editor title bar or viewport
  first if focus is uncertain — chords land wherever Windows focus is.
- **Avoid bare Alt combos** — the GeForce overlay ate an Alt+P on CCA (2026-07-22).
  Ctrl+Alt+F* chords pass through cleanly.
- **`full_recook` is intentionally not exposed**: it pops a confirmation dialog (blind
  automation hazard) and the better cycle is simply stop_game → push_changes →
  start_game, or exit_session → launch_session for a full fresh cook.
- **Prefab `@editable` DEFAULT changes need a full fresh cook** (exit_session →
  launch_session). Pushing to a connected session updates Verse code + assets but NOT
  component defaults already baked into placed instances (2026-07-24 finding).
- Session-cycle recipe for structural Verse changes (new/removed components, rig
  shape): stop_game → push_changes → start_game. Do NOT push Verse mid-game — the
  live hot-reload wedged the session updater once (EnsureFailed
  ValkyrieRequestManagerEditor.cpp:597) and needed an editor restart.

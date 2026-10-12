# Session hotkeys — drive playtests without toolbar clicks

`session_control` (MCP tool) sends editor hotkeys through the CU bridge to run the
session/playtest lifecycle. Hotkeys beat toolbar clicks because the session toolbar
buttons **move and change labels with session state** (Launch Session ↔ Push Changes ↔
Refresh Session; the stop/pause cluster appears only in-game), which made click
coordinates unreliable in practice (a 2026-07-24 session).

## One-time editor setup

Verify every chord in the running editor. Refresh Session has no assumed default:
F5 was observed as `MainFrame.SyncContent` in 42.30, triggering Perforce sync and
a reload of 30,170 packages. The client therefore sends no default refresh chord.
Explicit overrides matching a configured Sync Content chord are also rejected.
This file check is a conflict guard; it cannot prove the editor has loaded a new
binding or that a session action completed. Bind commands once:
**UEFN → Edit → Editor Preferences → Keyboard Shortcuts**, search the command name,
assign the chord:

| Command (search for)            | Chord to assign  | session_control action / tool        |
|---------------------------------|------------------|--------------------------------------|
| Refresh Session                 | Verify; no default | `refresh_session`                 |
| Push Verse Only                 | F6 (verify)     | `push_verse_only`                    |
| Push Changes                    | Ctrl+Alt+F7      | `push_changes`                       |
| Teleport Player To Viewport     | Ctrl+Alt+F8      | `teleport_player_to_viewport`        |
| Launch Session                  | Ctrl+Alt+F9      | `launch_session`                     |
| Exit Session                    | Ctrl+Alt+F10     | `exit_session`                       |
| Start Game                      | Ctrl+Alt+F11     | `start_game`                         |
| Stop Game / End Game            | Ctrl+Alt+F12     | `stop_game`                          |

`init_unreal.py` (editor Python startup) and the MCP tool `ensure_editor_keybinds` write these into `%LOCALAPPDATA%\UnrealEngine\<Major.Minor>\Saved\Config\WindowsEditor\EditorKeyBindings.ini` (`UnrealEngine\6.0\` for the 42.10 editor) - the **engine** user dir, which is where the editor's Keyboard Shortcuts UI saves and where it reads at start. It is NOT the project dir `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Config\`; a file written there is never read (that was the bug until 2026-09-12). The version folder is taken from the installed editor's `Engine\Build\Build.version`; override the whole path with `UEFN_KEYBINDINGS_INI` if needed. Idempotent — existing CommandName+BindingContext rows are never overwritten. **The ini is read at editor start**, so bounce UEFN after a first-time write.

**Saved rows are not live-command validation.** In a 42.30 test run (R35), the helper's
saved MainFrame StartGame/ExitSession chords were ineffective and the native
Exit Session menu showed no chord. Current DLL labels refer to
`ValkyrieStartGame` / `ValkyrieStopGame`; their exact binding context was not
established by that disk-only audit. Do not treat the installer table as proof
of current command names or write guessed bindings. Check the actual command
in the running editor. `session_control` success only means key transport.
When a completed update left a stale SessionLoading status, the enabled native
Exit Session menu cleared Session activity without restarting the editor.
That observed exit is a bounded recovery option after pending work is settled
and session exit is authorized; subsequent relaunch/game readiness needs its
own evidence. See the native UI skill's
[field notes](../skills/uefn-ui-native-authoring/references/native-field-notes.md).

`teleport_player_to_viewport` is also its own MCP tool. Frame the camera first, then call it to drop the playtest pawn on the viewport. Command id in the editor is `ValkyrieTeleportPlayerViewport`. The Keyboard Shortcuts UI writes it under BindingContext `ValkyrieFortniteEditor` (not `ValkyrieFortniteEditorToolbar` or `MainFrame`). Other session chords stay on `MainFrame`.

**Camera placement (measured 2026-09-10, waitress TEST):** do **not** park on the NPC/device origin. Character spawners have a large collision box; a camera at standing height 1–2 m in front still sits *inside* that mesh and the teleport is a silent no-op. Pull the viewport several meters **back** and a bit **above** the floor, look at the NPC, then teleport. `look_at` / `focus_selected` can also clip — prefer an explicit stand-off (`set_viewport_camera` or Python `find_look_at_rotation` with pitch 0, Z ≈ 150–200, XY offset ≈ 400–600).

Command display names vary slightly by UEFN version — search "session", "game", and
"teleport" in the shortcuts list. Override any chord without code changes via env:

```
UEFN_SESSION_HOTKEYS={"start_game":["ctrl","alt","f11"],"stop_game":["ctrl","alt","f12"]}
```

## Rules of engagement (learned the hard way)

- **The editor must have keyboard focus.** `cu_click` the editor title bar or viewport
  first if focus is uncertain — chords land wherever Windows focus is.
- **Avoid bare Alt combos** — the GeForce overlay ate an Alt+P on CCA (2026-07-22).
  Ctrl+Alt+F* chords pass through GeForce, but **Ctrl+Alt+F9 (Launch Session) can fire
  screen-recording software**. Prefer the toolbar Launch Session button when a recorder
  is bound to that chord; teleport is Ctrl+Alt+F8.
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

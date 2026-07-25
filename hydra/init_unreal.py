# Auto-arm the UEFN-MCP automation stack whenever the editor initializes Python.
# (UEFN runs Content/Python/init_unreal.py on Python startup.) This arms BOTH:
#   1. the in-editor relay (uefn_pyrelay.py on :8765) — runs the `unreal` API on
#      the game thread; sees only the game viewport.
#   2. the standalone Computer-Use desktop bridge (uefn_cu_bridge.py on :8766) —
#      a SEPARATE, NON-UEFN process spawned detached, running in the interactive
#      desktop session, that captures the full screen and injects OS mouse/
#      keyboard via pyautogui (the only way to see/drive the Slate editor chrome:
#      Details panel, menus, dropdowns).
#
# Defensive throughout: a failure here must NEVER break editor startup.
# Manual fallback (relay only) if Python isn't enabled at startup:
#   import runpy; runpy.run_path(r'A:\BrainDeadPipeline\uefn_pyrelay.py')
import os
import runpy

_HERE = os.path.dirname(os.path.abspath(__file__))

# --- 1. Arm the in-editor relay (game-thread `unreal` API) -------------------
_relay = os.environ.get("UEFN_PYRELAY", r"A:\BrainDeadPipeline\uefn_pyrelay.py")
if not os.path.exists(_relay):
    _relay = os.path.join(_HERE, "uefn_pyrelay.py")
try:
    if os.path.exists(_relay):
        runpy.run_path(_relay)
except Exception as exc:  # never break editor startup
    print("init_unreal: relay arm failed: %r" % (exc,))


# --- 2. Auto-launch the standalone Computer-Use desktop bridge ----------------
def _bridge_already_running(host="127.0.0.1", port=8766):
    # The bridge is single-instance via its own bind(); we pre-check here so we
    # don't spawn a throwaway process every editor start. If :8766 accepts a
    # connection, a bridge is already up.
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(0.4)
    try:
        s.connect((host, port))
        return True
    except OSError:
        return False
    finally:
        try:
            s.close()
        except OSError:
            pass


def _find_pythonw():
    # Prefer a windowless interpreter so the bridge has no console window. UEFN's
    # embedded Python (sys.executable) is UnrealEditor.exe — NOT usable to spawn
    # a standalone process, and pyautogui isn't installed there anyway. Use a
    # real system/conda Python; pythonw.exe runs detached without a console.
    import shutil
    candidates = [
        os.environ.get("UEFN_CU_PYTHONW"),
        r"C:\Users\Home\miniconda3\pythonw.exe",
        shutil.which("pythonw"),
        shutil.which("python"),
    ]
    for c in candidates:
        if c and os.path.exists(c):
            return c
    return None


def _launch_cu_bridge():
    try:
        bridge = os.environ.get("UEFN_CU_BRIDGE", r"A:\BrainDeadPipeline\uefn_cu_bridge.py")
        if not os.path.exists(bridge):
            alt = os.path.join(_HERE, "uefn_cu_bridge.py")
            if os.path.exists(alt):
                bridge = alt
        if not os.path.exists(bridge):
            print("init_unreal: CU bridge script not found (%s); skipping." % (bridge,))
            return
        if _bridge_already_running():
            print("init_unreal: CU bridge already running on :8766; skipping spawn.")
            return
        py = _find_pythonw()
        if not py:
            print("init_unreal: no standalone pythonw/python found; CU bridge not launched. "
                  "Install one and `pip install pyautogui pillow`.")
            return
        import subprocess
        # DETACHED_PROCESS (0x8) + CREATE_NEW_PROCESS_GROUP (0x200) so the bridge
        # outlives this init and the editor, with no inherited console. cwd is the
        # bridge's own dir (safe, always exists).
        DETACHED_PROCESS = 0x00000008
        CREATE_NEW_PROCESS_GROUP = 0x00000200
        subprocess.Popen(
            [py, bridge],
            cwd=os.path.dirname(bridge) or None,
            creationflags=DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
            close_fds=True,
        )
        print("init_unreal: Computer-Use bridge launched (%s %s) -> :8766" % (py, bridge))
    except Exception as exc:  # never break editor startup
        print("init_unreal: CU bridge launch failed: %r" % (exc,))


_launch_cu_bridge()


# --- 3. Ensure the session-control editor keybinds exist ----------------------
# session_control (uefn-mcp) drives the playtest lifecycle via editor hotkeys;
# UEFN only ships F5 (Refresh Session) + F6 (Push Verse Only), so the remaining
# chords are installed into the EDITOR-WIDE default keybindings ini. Idempotent:
# existing CommandName entries are never touched, so user rebinds are respected.
# Bindings load at editor START, so entries added here take effect on the NEXT
# bounce — we only log when something was actually added.
# Chord table mirrors docs/SESSION-HOTKEYS.md and src/session-control.js.
def _ensure_session_keybinds():
    try:
        ini = os.path.join(
            os.environ.get("LOCALAPPDATA", ""),
            "UnrealEditorFortnite", "Saved", "Config", "WindowsEditor",
            "EditorKeyBindings.ini",
        )
        if not os.path.exists(ini):
            print("init_unreal: keybinds ini not found (%s); skipping." % (ini,))
            return
        Q = "~Quote~"
        # (BindingContext, CommandName, Key) — all Ctrl+Alt chords; command names
        # verified against the 41.20 editor binary (MainFrame context, like the
        # shipped SyncContent/F5 entry).
        binds = [
            ("MainFrame", "PushChanges",   "F7"),
            ("MainFrame", "LaunchSession", "F9"),
            ("MainFrame", "ExitSession",   "F10"),
            ("MainFrame", "StartGame",     "F11"),
            ("MainFrame", "EndGame",       "F12"),
        ]

        def entry(ctx, cmd, idx, ctrl, alt, key):
            def b(v):
                return "true" if v else "false"
            return ("UserDefinedChords=~OpenBracket~"
                    + Q + "BindingContext" + Q + ":" + Q + ctx + Q + ","
                    + Q + "CommandName" + Q + ":" + Q + cmd + Q + ","
                    + Q + "ChordIndex" + Q + ":" + str(idx) + ","
                    + Q + "Control" + Q + ":" + b(ctrl) + ","
                    + Q + "Alt" + Q + ":" + b(alt) + ","
                    + Q + "Shift" + Q + ":false,"
                    + Q + "Command" + Q + ":false,"
                    + Q + "Key" + Q + ":" + Q + key + Q + "~CloseBracket~")

        with open(ini, "r", encoding="utf-8") as f:
            content = f.read()
        lines = content.rstrip("\n").split("\n")
        added = 0
        for ctx, cmd, key in binds:
            if (Q + "CommandName" + Q + ":" + Q + cmd + Q) in content:
                continue  # present (ours or a user rebind) — leave alone
            lines.append(entry(ctx, cmd, 0, True, True, key))
            lines.append(entry(ctx, cmd, 1, False, False, "None"))
            added += 1
        if added:
            with open(ini, "w", encoding="utf-8", newline="\n") as f:
                f.write("\n".join(lines) + "\n")
            print("init_unreal: added %d session keybinds -> active on next editor start "
                  "(docs/SESSION-HOTKEYS.md)" % (added,))
    except Exception as exc:  # never break editor startup
        print("init_unreal: keybind ensure failed: %r" % (exc,))


_ensure_session_keybinds()

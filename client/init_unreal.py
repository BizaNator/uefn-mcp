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
#   import runpy; runpy.run_path(r'<Project>\Content\Python\uefn_pyrelay.py')
import os
import runpy

_HERE = os.path.dirname(os.path.abspath(__file__))

# Fleet-shared script root — the LAST tier of the search order, never load-bearing
# (client\setup.ps1 deploys the relay and bridge next to this file).
#
# NOT A DRIVE LETTER, deliberately. A mapped/subst letter lives in the interactive
# console-session logon token: `A:\...` resolved True from inside the editor and
# "path not found" from every agent shell on 2026-07-30, so a shipped default on a
# letter can "work by coincidence" on the box that made it and silently resolve
# nowhere on every other. A real local path (or a UNC) is reachable from both
# contexts. Overridable with UEFN_PIPELINE_ROOT.
_DEFAULT_PIPELINE_ROOT = r"C:\UEFN\Shared"


def _pipeline_root():
    return os.environ.get("UEFN_PIPELINE_ROOT") or _DEFAULT_PIPELINE_ROOT


def _resolve_script(env_var, filename):
    """Locate a runtime script: env override -> in-project -> pipeline root.

    Returns (path, description-of-where-we-looked). `path` is None when nothing
    matched, and the caller MUST say so loudly — a silent not-found is the exact
    regression this ordering was introduced to fix (see below).

    The in-project copy deliberately outranks the pipeline root. The pipeline
    root has historically been A:\\BrainDeadPipeline, which is a session-scoped
    mapping owned by the interactive desktop: os.path.exists() is True inside
    the editor and False from every agent shell. When it vanished on 2026-07-30
    the old order fell through to a fallback that had never been installed, the
    try block printed nothing on not-found, and :8765 was simply dead with no
    explanation in the log. In-project first makes a project self-sufficient;
    the env override still lets a deliberate shared install win.
    """
    candidates = [
        (os.environ.get(env_var), "env %s" % (env_var,)),
        (os.path.join(_HERE, filename), "in-project"),
        (os.path.join(_pipeline_root(), filename), "pipeline root"),
    ]
    for path, origin in candidates:
        if path and os.path.exists(path):
            return path, origin
    searched = ", ".join("%s (%s)" % (o, p) for p, o in candidates if p)
    return None, searched


def _editor_session_id():
    # Which Windows session hosts this editor. Session 0 is the non-interactive
    # service session: an editor there has NO GPU and returns compile PASS without
    # really compiling — a rubber stamp. Worth stating in the log so an implausibly
    # clean verdict can be traced to it.
    try:
        import ctypes
        sid = ctypes.c_ulong()
        if ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(sid)):
            return sid.value
    except Exception:
        pass
    return None


# --- 0. Resolve BOTH scripts up front, and log what this side resolved --------
# A path mismatch between the editor and the tooling presents as a silent hang,
# not an error (verse-cortex: their editor watched one gate dir while the worker
# wrote to another — nothing errored, the job just timed out with an empty log).
# So the editor states its resolution explicitly, in ONE machine-parseable line,
# and client\doctor.ps1 prints its own resolution beside it. The pair is what makes
# a disagreement visible; either half alone looks fine.
_relay, _relay_origin = _resolve_script("UEFN_PYRELAY", "uefn_pyrelay.py")
_bridge, _bridge_origin = _resolve_script("UEFN_CU_BRIDGE", "uefn_cu_bridge.py")
_session = _editor_session_id()

print("init_unreal: RESOLVED project_python=%s | session=%s | relay=%s [%s] | "
      "bridge=%s [%s] | pipeline_root=%s"
      % (_HERE,
         "unknown" if _session is None else _session,
         _relay or "NOT-FOUND", _relay_origin if _relay else "searched",
         _bridge or "NOT-FOUND", _bridge_origin if _bridge else "searched",
         _pipeline_root()))
if _session == 0:
    print("init_unreal: WARNING editor is in Windows SESSION 0 (non-interactive). "
          "No GPU is available there and Verse compiles can report PASS without "
          "actually compiling. Treat all green verdicts from this editor as suspect.")


# --- 1. Arm the in-editor relay (game-thread `unreal` API) -------------------
try:
    if _relay:
        runpy.run_path(_relay)
        print("init_unreal: relay armed from %s [%s] -> :8765" % (_relay, _relay_origin))
    else:
        print("init_unreal: WARNING no uefn_pyrelay.py found — searched %s. "
              ":8765 will be DEAD and the uefn-mcp python tools will not work. "
              "Run client\\setup.ps1 against this project, or set UEFN_PYRELAY."
              % (_relay_origin,))
except Exception as exc:  # never break editor startup
    print("init_unreal: relay arm FAILED (%s): %r" % (_relay, exc))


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
    # NB: the old hardcoded r"C:\Users\Home\miniconda3\pythonw.exe" was stale —
    # this box's profile is C:\Users\Biza, so that entry never matched and the
    # search fell through to the WindowsApps pythonw (which does work: it
    # resolves to the real PythonSoftwareFoundation 3.12 package, not the Store
    # alias stub). Derived from USERPROFILE now so it works on whichever box
    # this project lands on.
    import shutil
    _profile = os.environ.get("USERPROFILE", "")
    candidates = [
        os.environ.get("UEFN_CU_PYTHONW"),
        os.path.join(_profile, "miniconda3", "pythonw.exe") if _profile else None,
        os.path.join(_profile, "anaconda3", "pythonw.exe") if _profile else None,
        shutil.which("pythonw"),
        shutil.which("python"),
    ]
    for c in candidates:
        if c and os.path.exists(c):
            return c
    return None


def _launch_cu_bridge():
    try:
        bridge, origin = _bridge, _bridge_origin  # resolved and logged above
        if not bridge:
            print("init_unreal: WARNING no uefn_cu_bridge.py found — searched %s. "
                  ":8766 will be DEAD and the cu_* tools will not work. "
                  "Run client\\setup.ps1 against this project, or set UEFN_CU_BRIDGE."
                  % (origin,))
            return
        if _bridge_already_running():
            print("init_unreal: CU bridge already running on :8766; skipping spawn.")
            return
        py = _find_pythonw()
        if not py:
            print("init_unreal: WARNING no standalone pythonw/python found; CU bridge "
                  "not launched and :8766 will be DEAD. Install a real Python and "
                  "`pip install pyautogui pillow`, or set UEFN_CU_PYTHONW.")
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
        print("init_unreal: CU bridge launched from %s [%s] via %s -> :8766"
              % (bridge, origin, py))
    except Exception as exc:  # never break editor startup
        print("init_unreal: CU bridge launch FAILED: %r" % (exc,))


_launch_cu_bridge()


# --- 3. Ensure the session-control editor keybinds exist ----------------------
# session_control (uefn-mcp) drives the playtest lifecycle via editor hotkeys;
# UEFN only ships F5 (Refresh Session) + F6 (Push Verse Only), so the remaining
# chords are installed into the EDITOR-WIDE keybindings ini under the engine user
# dir (UnrealEngine/<M.m>/Saved/Config) - see _keybinds_ini_path(). Idempotent:
# existing CommandName entries are never touched, so user rebinds are respected.
# Bindings load at editor START, so entries added here take effect on the NEXT
# bounce — we only log when something was actually added.
# Chord table mirrors docs/SESSION-HOTKEYS.md and src/session-control.js.
def _keybinds_ini_path():
    """Where THIS editor reads user keybinds from.

    Editor-wide keybinds live under the ENGINE user dir
    (%LOCALAPPDATA%/UnrealEngine/<Major.Minor>/Saved/Config/WindowsEditor/), not the
    project generated-config dir (%LOCALAPPDATA%/UnrealEditorFortnite/...). Measured
    2026-09-12 on 42.10 / UE 6.0: unreal.Paths.engine_saved_dir() is
    .../UnrealEngine/6.0/Saved/ and the ini there held the chords the Keyboard
    Shortcuts UI had just saved; the UnrealEditorFortnite path did not exist. The
    previous hard-coded path created a file the editor never read.

    Order: UEFN_KEYBINDINGS_INI override -> Paths.engine_saved_dir() -> engine
    version string -> legacy path.
    """
    override = os.environ.get("UEFN_KEYBINDINGS_INI")
    if override:
        return override
    local = os.environ.get("LOCALAPPDATA", "")
    tail = ("Config", "WindowsEditor", "EditorKeyBindings.ini")
    try:
        import unreal
        saved = unreal.Paths.engine_saved_dir()          # .../UnrealEngine/<M.m>/Saved/
        if saved:
            return os.path.join(os.path.normpath(saved), *tail)
    except Exception:
        pass
    try:
        import unreal
        ver = unreal.SystemLibrary.get_engine_version()   # "6.0.0-57819926+++Fortnite+Release-42.10"
        mm = ".".join(ver.split(".")[:2])
        if mm:
            return os.path.join(local, "UnrealEngine", mm, "Saved", *tail)
    except Exception:
        pass
    return os.path.join(local, "UnrealEditorFortnite", "Saved", *tail)


def _ensure_session_keybinds():
    try:
        ini = _keybinds_ini_path()
        bak = ini + ".bak-pre-session-hotkeys"
        if not os.path.exists(ini):
            if os.path.exists(bak):
                import shutil
                shutil.copyfile(bak, ini)
                print("init_unreal: restored EditorKeyBindings.ini from bak")
            else:
                os.makedirs(os.path.dirname(ini), exist_ok=True)
                with open(ini, "w", encoding="utf-8", newline="\n") as f:
                    f.write(";METADATA=(Diff=true, UseCommands=true)\n[UserDefinedChords]\n")
                print("init_unreal: created empty EditorKeyBindings.ini")
        Q = "~Quote~"
        # (BindingContext, CommandName, Key) — all Ctrl+Alt chords.
        # Session cmds: MainFrame (verified 41.20). Teleport Player To Viewport:
        # ValkyrieTeleportPlayerViewport (verified 42.10 Common DLL) — toolbar
        # context plus MainFrame fallback. Skip on BindingContext+CommandName
        # pair (not CommandName alone) so the MainFrame fallback still installs
        # when only the toolbar row exists.
        binds = [
            ("MainFrame", "PushChanges",   "F7"),
            ("MainFrame", "LaunchSession", "F9"),
            ("MainFrame", "ExitSession",   "F10"),
            ("MainFrame", "StartGame",     "F11"),
            ("MainFrame", "EndGame",       "F12"),
            ("ValkyrieFortniteEditorToolbar", "ValkyrieTeleportPlayerViewport", "F8"),
            ("MainFrame", "ValkyrieTeleportPlayerViewport", "F8"),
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
            marker = (Q + "BindingContext" + Q + ":" + Q + ctx + Q + ","
                      + Q + "CommandName" + Q + ":" + Q + cmd + Q)
            if marker in content:
                continue  # present (ours or a user rebind) — leave alone
            lines.append(entry(ctx, cmd, 0, True, True, key))
            lines.append(entry(ctx, cmd, 1, False, False, "None"))
            content += marker
            added += 1
        if added:
            with open(ini, "w", encoding="utf-8", newline="\n") as f:
                f.write("\n".join(lines) + "\n")
            print("init_unreal: added %d session keybinds -> active on next editor start "
                  "(docs/SESSION-HOTKEYS.md)" % (added,))
    except Exception as exc:  # never break editor startup
        print("init_unreal: keybind ensure failed: %r" % (exc,))


_ensure_session_keybinds()

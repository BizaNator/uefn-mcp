# Auto-arm the UEFN-MCP automation stack whenever the editor initializes Python.
# (UEFN runs Content/Python/init_unreal.py on Python startup.) This arms BOTH:
#   1. the in-editor relay (uefn_pyrelay.py on :8765) — runs the `unreal` API on
#      the game thread; sees only the game viewport.
#   2. the standalone Computer-Use desktop bridge (uefn_cu_bridge.py on :8766) —
#      a SEPARATE, NON-UEFN process spawned detached, running in the interactive
#      desktop session, that captures the screen and injects OS mouse/keyboard
#      input (the only way to see/drive the Slate editor chrome: Details panel,
#      menus, dropdowns). Standard library only — any Python 3 can run it. A
#      running bridge older than the deployed script is replaced here.
#
# Defensive throughout: a failure here must NEVER break editor startup.
# Manual fallback if this file did not run at startup (Python off at startup, or
# Epic FORT-1143572: with UEFN MCP Toolsets on, UEFN 42.x skips the project's
# init_unreal.py; fix targeted for 43.00). Run once per launch from the Output Log
# with Cmd set to Python. This arms the relay AND the computer-use bridge:
#   import runpy; runpy.run_path(r'<Project>\Content\Python\init_unreal.py')
# Relay only:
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
    root has historically been A:\\UEFNPipeline, which is a session-scoped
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
# not an error (a sibling project: their editor watched one gate dir while the worker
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
_BRIDGE_PORT = int(os.environ.get("CU_BRIDGE_PORT") or 8766)


def _bridge_ping(port=_BRIDGE_PORT, cmd="ping", host="127.0.0.1"):
    """Ask whatever holds the bridge port who it is.

    None  -> nothing is listening.
    {}    -> something is listening but did not answer as a bridge.
    dict  -> the bridge's reply.

    A bare connect() is not enough: the v1 bridge bound the port even when it could
    not import pyautogui, so "port open" said nothing about whether cu_* works.
    """
    import json
    import socket
    try:
        s = socket.create_connection((host, port), timeout=0.6)
    except OSError:
        return None
    try:
        s.settimeout(3)
        s.sendall((json.dumps({"cmd": cmd}) + "\n").encode("utf-8"))
        line = s.makefile("rb").readline()
        return json.loads(line.decode("utf-8")) if line else {}
    except Exception:
        return {}
    finally:
        try:
            s.close()
        except OSError:
            pass


def _script_bridge_version(path):
    # BRIDGE_VERSION in the deployed script; scripts from before versioning count as 1.
    import re
    try:
        with open(path, "r", encoding="utf-8") as f:
            m = re.search(r"^BRIDGE_VERSION\s*=\s*(\d+)", f.read(), re.M)
        return int(m.group(1)) if m else 1
    except Exception:
        return 1


def _script_bridge_build(path):
    import re
    try:
        with open(path, "r", encoding="utf-8") as f:
            match = re.search(r'^BRIDGE_BUILD\s*=\s*"([a-z0-9-]+)"', f.read(), re.M)
        return match.group(1) if match else None
    except OSError:
        return None


def _port_owner_pid(port=_BRIDGE_PORT):
    import subprocess
    try:
        out = subprocess.check_output(["netstat", "-ano", "-p", "TCP"],
                                      creationflags=0x08000000).decode("ascii", "replace")
    except Exception:
        return None
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[1].endswith(":%d" % port) and parts[3] == "LISTENING":
            try:
                return int(parts[4])
            except ValueError:
                return None
    return None


def _retire_bridge(port=_BRIDGE_PORT):
    """Stop an out-of-date bridge so the deployed one can bind the port.

    The bridge outlives the editor on purpose, so without this an updated script
    would never take effect until the box rebooted. v2+ exits when asked. A v1
    bridge has no quit command, so its process is ended instead -- but only after
    confirming that the port's owner really is a python process.
    """
    import subprocess
    import time
    reply = _bridge_ping(port=port, cmd="quit")
    if not (reply and reply.get("quitting")):
        pid = _port_owner_pid(port)
        if not pid:
            return False
        try:
            row = subprocess.check_output(["tasklist", "/FI", "PID eq %d" % pid, "/FO", "CSV", "/NH"],
                                          creationflags=0x08000000).decode("ascii", "replace")
        except Exception:
            return False
        image = row.strip().split(",")[0].strip('"')
        if not image.lower().startswith("python"):
            print("init_unreal: :%d is held by %s, not a python bridge; leaving it alone."
                  % (port, image or "an unknown process"))
            return False
        subprocess.call(["taskkill", "/PID", str(pid), "/F"], creationflags=0x08000000,
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(30):
        if _bridge_ping(port=port) is None:
            return True
        time.sleep(0.1)
    return False


def _find_pythonw():
    # Prefer a windowless interpreter so the bridge has no console window. UEFN's
    # embedded Python (sys.executable) is UnrealEditor.exe — NOT usable to spawn
    # a standalone process. Any real Python 3 will do: the bridge uses only the
    # standard library (it used to need pyautogui + pillow in exactly the
    # interpreter picked here, which the installer had no way to guarantee).
    # NB: the old hardcoded r"C:\Users\<you>\miniconda3\pythonw.exe" was stale —
    # the box's real profile differed, so that entry never matched and the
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
                  ":%d will be DEAD and the cu_* tools will not work. "
                  "Run client\\setup.ps1 against this project, or set UEFN_CU_BRIDGE."
                  % (origin, _BRIDGE_PORT))
            return
        if _session == 0:
            print("init_unreal: CU bridge NOT launched — this editor is in Windows session 0, "
                  "which has no desktop to capture or drive. cu_* tools need an editor started "
                  "from the logged-on user's desktop.")
            return
        state = _bridge_ping()
        if state is not None:
            if not state.get("pong"):
                print("init_unreal: :%d is held by something that does not answer as a CU bridge; "
                      "not launching. cu_* tools will fail until it is gone." % (_BRIDGE_PORT,))
                return
            running = int(state.get("version") or 1)
            deployed = _script_bridge_version(bridge)
            build = _script_bridge_build(bridge)
            if running > deployed or (running == deployed and (not build or state.get("build") == build)):
                note = ""
                if state.get("warning") or state.get("usable") is False:
                    note = " — but it reports it CANNOT drive the desktop: %s" % (
                        state.get("warning") or state.get("problem"),)
                print("init_unreal: CU bridge v%d already running on :%d; skipping spawn%s."
                      % (running, _BRIDGE_PORT, note))
                return
            if running == deployed:
                print("init_unreal: updating the running CU bridge v%d build on :%d."
                      % (running, _BRIDGE_PORT))
            else:
                print("init_unreal: CU bridge on :%d is v%d, deployed script is v%d — replacing it."
                      % (_BRIDGE_PORT, running, deployed))
            if not _retire_bridge():
                print("init_unreal: WARNING could not stop the old CU bridge; it keeps running. "
                      "End the python process holding :%d and bounce UEFN." % (_BRIDGE_PORT,))
                return
        py = _find_pythonw()
        if not py:
            print("init_unreal: WARNING no standalone pythonw/python found; CU bridge "
                  "not launched and :%d will be DEAD. Install any Python 3 (python.org, "
                  "the Microsoft Store, or conda), or set UEFN_CU_PYTHONW." % (_BRIDGE_PORT,))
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
        print("init_unreal: CU bridge launched from %s [%s] via %s -> :%d"
              % (bridge, origin, py, _BRIDGE_PORT))
    except Exception as exc:  # never break editor startup
        print("init_unreal: CU bridge launch FAILED: %r" % (exc,))


_launch_cu_bridge()


# --- 3. Ensure the session-control editor keybinds exist ----------------------
# session_control (uefn-mcp) drives the playtest lifecycle via editor hotkeys;
# Do not assume F5 means Refresh Session: it can be MainFrame.SyncContent.
# Verify current bindings. Additional chords are installed into the EDITOR-WIDE
# engine user dir (UnrealEngine/<M.m>/Saved/Config); see _keybinds_ini_path().
# Idempotent:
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
        # Session cmds stay on MainFrame. Teleport Player To Viewport:
        # ValkyrieTeleportPlayerViewport under ValkyrieFortniteEditor — the
        # BindingContext the Keyboard Shortcuts UI writes. Skip when that
        # BindingContext+CommandName pair already exists (not chord alone, and
        # not the same command under another context).
        binds = [
            ("MainFrame", "PushChanges",   "F7"),
            ("MainFrame", "LaunchSession", "F9"),
            ("MainFrame", "ExitSession",   "F10"),
            ("MainFrame", "StartGame",     "F11"),
            ("MainFrame", "EndGame",       "F12"),
            ("ValkyrieFortniteEditor", "ValkyrieTeleportPlayerViewport", "F8"),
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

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

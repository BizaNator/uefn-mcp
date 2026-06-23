# UEFN-MCP Computer-Use desktop bridge (standalone, NON-UEFN process).
#
# WHY THIS EXISTS, separate from uefn_pyrelay.py:
#   The in-editor relay (uefn_pyrelay.py on :8765) can only screenshot the game
#   VIEWPORT via UE's AutomationLibrary — it can't see or drive the Slate editor
#   chrome (Details panel, menus, dropdowns, toolbars), and UEFN's Slate UI is
#   not Win32/UIAutomation-accessible. So OS-level Computer-Use needs a SEPARATE
#   desktop process that captures the FULL screen and injects OS-level mouse /
#   keyboard via pyautogui. HYDRA auto-logins (console session 1 = Home, always
#   active), so this in-session process sees and drives the real desktop.
#
# Run it (auto-launched by init_unreal.py alongside the relay, or manually):
#     pythonw A:\BrainDeadPipeline\uefn_cu_bridge.py
# It MUST run in Home's interactive session (session 1), not session 0, to see
# the desktop. A UEFN-spawned child inherits that session.
#
# Listens on 127.0.0.1:8766. One JSON request per connection (mirrors the relay's
# JSON-line framing). Replies with one JSON line: {"ok": bool, ...}.
# Commands (field "cmd"):
#     screenshot {region:[x,y,w,h]?}  -> {ok, format:"png", base64, width, height}
#     click      {x,y, button?, clicks?}
#     move       {x,y, duration?}
#     type       {text, interval?}
#     key        {name}
#     hotkey     {keys:[...]}
#     scroll     {amount, x?, y?}
#     drag       {x1,y1,x2,y2, button?, duration?}
#     ping       -> {ok, screen:[w,h]}
# Loopback-only, so no firewall rule and no file share needed; uefn-mcp connects
# locally on the host.

import socket
import threading
import json
import traceback
import io
import base64

HOST = "127.0.0.1"
PORT = 8766

# Import pyautogui defensively so a missing dep produces a clean error per-request
# instead of crashing the process (the auto-launcher must never break editor start).
try:
    import pyautogui
    # FAILSAFE moves the mouse to a corner to ABORT — that would raise
    # FailSafeException mid-operation and is exactly what we DON'T want for an
    # automated agent driving real coordinates. Disable it and add a tiny pause.
    pyautogui.FAILSAFE = False
    pyautogui.PAUSE = 0.0
    from PIL import ImageGrab  # noqa: F401  (used in _do_screenshot)
    _IMPORT_ERROR = None
except Exception:  # pragma: no cover - environment-dependent
    pyautogui = None
    _IMPORT_ERROR = traceback.format_exc()


def _require_gui():
    if pyautogui is None:
        raise RuntimeError(
            "pyautogui/Pillow not available in this Python: " + (_IMPORT_ERROR or "")
        )


def _do_screenshot(req):
    _require_gui()
    region = req.get("region")
    if region:
        x, y, w, h = (int(v) for v in region)
        # pyautogui.screenshot accepts region=(x, y, width, height).
        img = pyautogui.screenshot(region=(x, y, w, h))
    else:
        img = pyautogui.screenshot()  # full virtual desktop
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    data = buf.getvalue()
    return {
        "ok": True,
        "format": "png",
        "width": img.width,
        "height": img.height,
        "bytes": len(data),
        "base64": base64.b64encode(data).decode("ascii"),
    }


def _do_click(req):
    _require_gui()
    x = req.get("x")
    y = req.get("y")
    button = req.get("button", "left")
    clicks = int(req.get("clicks", 1))
    interval = float(req.get("interval", 0.0))
    if x is not None and y is not None:
        pyautogui.click(x=int(x), y=int(y), clicks=clicks, interval=interval, button=button)
    else:
        pyautogui.click(clicks=clicks, interval=interval, button=button)
    return {"ok": True, "clicked": [x, y], "button": button, "clicks": clicks}


def _do_move(req):
    _require_gui()
    x = int(req["x"])
    y = int(req["y"])
    duration = float(req.get("duration", 0.0))
    pyautogui.moveTo(x, y, duration=duration)
    return {"ok": True, "pos": [x, y]}


def _do_type(req):
    _require_gui()
    text = req.get("text", "")
    interval = float(req.get("interval", 0.0))
    pyautogui.typewrite(text, interval=interval)
    return {"ok": True, "typed": len(text)}


def _do_key(req):
    _require_gui()
    name = req["name"]
    pyautogui.press(name)
    return {"ok": True, "key": name}


def _do_hotkey(req):
    _require_gui()
    keys = req.get("keys", [])
    if not keys:
        raise ValueError("hotkey requires non-empty 'keys' list")
    pyautogui.hotkey(*keys)
    return {"ok": True, "hotkey": keys}


def _do_scroll(req):
    _require_gui()
    amount = int(req.get("amount", 0))
    x = req.get("x")
    y = req.get("y")
    if x is not None and y is not None:
        pyautogui.scroll(amount, x=int(x), y=int(y))
    else:
        pyautogui.scroll(amount)
    return {"ok": True, "scrolled": amount}


def _do_drag(req):
    _require_gui()
    x1 = int(req["x1"])
    y1 = int(req["y1"])
    x2 = int(req["x2"])
    y2 = int(req["y2"])
    button = req.get("button", "left")
    duration = float(req.get("duration", 0.25))
    pyautogui.moveTo(x1, y1)
    pyautogui.dragTo(x2, y2, duration=duration, button=button)
    return {"ok": True, "from": [x1, y1], "to": [x2, y2], "button": button}


def _do_ping(req):
    out = {"ok": True, "pong": True}
    if pyautogui is not None:
        w, h = pyautogui.size()
        out["screen"] = [w, h]
    else:
        out["screen"] = None
        out["warning"] = "pyautogui unavailable"
    return out


_DISPATCH = {
    "screenshot": _do_screenshot,
    "click": _do_click,
    "move": _do_move,
    "type": _do_type,
    "key": _do_key,
    "hotkey": _do_hotkey,
    "scroll": _do_scroll,
    "drag": _do_drag,
    "ping": _do_ping,
}


def _run_one(req):
    cmd = req.get("cmd") or req.get("command")
    fn = _DISPATCH.get(cmd)
    if fn is None:
        return {"ok": False, "error": "unknown cmd: %r (have: %s)" % (cmd, ", ".join(sorted(_DISPATCH)))}
    try:
        return fn(req)
    except Exception:
        return {"ok": False, "error": traceback.format_exc()}


def _handle(conn):
    conn.settimeout(120)
    f = conn.makefile("rwb")
    try:
        line = f.readline()
        if not line:
            return
        req = json.loads(line.decode("utf-8"))
        out = _run_one(req)
        f.write((json.dumps(out, default=str) + "\n").encode("utf-8"))
        f.flush()
    except Exception:
        try:
            f.write((json.dumps({"ok": False, "error": traceback.format_exc()}) + "\n").encode("utf-8"))
            f.flush()
        except Exception:
            pass
    finally:
        try:
            conn.close()
        except Exception:
            pass


def main():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    # NOTE: do NOT set SO_REUSEADDR here — single-instance idempotency relies on
    # bind() FAILING if another bridge already owns :8766, so a second launch
    # (e.g. a second UEFN start) exits quietly instead of racing for the socket.
    try:
        srv.bind((HOST, PORT))
    except OSError:
        print("uefn_cu_bridge: %s:%d already bound — another instance is running; exiting." % (HOST, PORT))
        return
    srv.listen(8)
    print("UEFN-MCP Computer-Use bridge LISTENING on %s:%d (pyautogui=%s)" % (
        HOST, PORT, "ok" if pyautogui is not None else "MISSING"))
    while True:
        try:
            conn, _addr = srv.accept()
        except OSError:
            break
        threading.Thread(target=_handle, args=(conn,), daemon=True).start()


if __name__ == "__main__":
    main()

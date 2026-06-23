# UEFN-MCP Python relay (localhost socket). Arm once in the UEFN Python console:
#     import runpy; runpy.run_path(r'A:\BrainDeadPipeline\uefn_pyrelay.py')
# (or drop this project's Content/Python/init_unreal.py to auto-arm on launch.)
#
# Listens on 127.0.0.1:8765. One JSON request per connection:
#     {"code": "<python>", "timeout": 60}
# Runs <code> on the editor GAME THREAD (full `unreal` API) in a persistent
# namespace, then replies with one JSON line:
#     {"ok": bool, "stdout": str, "result": <any>, "error": str|null}
# Set `RESULT = <value>` in your code to return a value. Loopback-only, so no
# firewall rule and no file-share needed; uefn-mcp connects locally.

import unreal, socket, threading, json, traceback, io, contextlib, queue, builtins

HOST = "127.0.0.1"
PORT = 8765
_run_code = exec   # bind the builtin to a plain name

# Persist namespace + queue across re-arms (runpy uses a fresh module ns each run).
if not hasattr(builtins, "_PYRELAY_NS"):
    builtins._PYRELAY_NS = {"unreal": unreal}
if not hasattr(builtins, "_PYRELAY_Q"):
    builtins._PYRELAY_Q = queue.Queue()
_NS = builtins._PYRELAY_NS
_Q = builtins._PYRELAY_Q

def _run_one(code):
    out = {"ok": True, "stdout": "", "result": None, "error": None}
    try:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            _run_code(compile(code, "<relay>", "exec"), _NS)
        out["stdout"] = buf.getvalue()
        out["result"] = _NS.pop("RESULT", None)
    except Exception:
        out["ok"] = False
        out["error"] = traceback.format_exc()
    return out

def _drain_tick(delta_seconds):
    # GAME THREAD: execute queued requests (capped per tick so we never stall long).
    for _ in range(8):
        try:
            code, box, ev = _Q.get_nowait()
        except queue.Empty:
            return
        try:
            box.append(_run_one(code))
        finally:
            ev.set()

def _handle(conn):
    conn.settimeout(300)
    f = conn.makefile("rwb")
    try:
        line = f.readline()
        if not line:
            return
        req = json.loads(line.decode("utf-8"))
        box = []
        ev = threading.Event()
        _Q.put((req.get("code", ""), box, ev))
        ev.wait(timeout=req.get("timeout", 60))
        out = box[0] if box else {"ok": False, "stdout": "", "result": None, "error": "game-thread timeout"}
        f.write((json.dumps(out, default=str) + "\n").encode("utf-8"))
        f.flush()
    except Exception:
        try:
            f.write((json.dumps({"ok": False, "error": traceback.format_exc()}) + "\n").encode("utf-8"))
            f.flush()
        except Exception:
            pass
    finally:
        try: conn.close()
        except Exception: pass

def _serve():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        srv.bind((HOST, PORT))
    except OSError:
        unreal.log_warning("pyrelay: %s:%d busy (already armed?)" % (HOST, PORT))
        return
    srv.listen(8)
    builtins._PYRELAY_SRV = srv
    while True:
        try:
            conn, _addr = srv.accept()
        except OSError:
            break
        threading.Thread(target=_handle, args=(conn,), daemon=True).start()

# Register the game-thread drain tick once.
if not getattr(builtins, "_PYRELAY_TICK", None):
    builtins._PYRELAY_TICK = unreal.register_slate_post_tick_callback(_drain_tick)

# Start the socket server once.
if not getattr(builtins, "_PYRELAY_STARTED", False):
    builtins._PYRELAY_STARTED = True
    threading.Thread(target=_serve, daemon=True).start()
    unreal.log("UEFN-MCP socket relay ARMED on %s:%d" % (HOST, PORT))
    print("UEFN-MCP socket relay ARMED on %s:%d" % (HOST, PORT))
else:
    print("UEFN-MCP relay already armed on %s:%d" % (HOST, PORT))
